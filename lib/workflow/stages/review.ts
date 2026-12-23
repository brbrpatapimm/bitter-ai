import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runSingleSubagent } from "@/lib/subagents";
import type { WorkflowReviewFinding, WorkflowStageHandoff } from "@/lib/types";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { parseReviewerFindingsFromText } from "@/lib/workflow/parsers/findings-parser";
import {
  buildIndependentReviewPrompt,
  validateStructuredReviewFindings,
} from "@/lib/workflow/review-loop-guard";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export interface ReviewStageOutcome {
  aborted: boolean;
  reviewSucceeded: boolean;
  reviewIncomplete: boolean;
  patchFingerprint: string;
  sameModelWarning: boolean;
  summary: string;
  findings: WorkflowReviewFinding[];
}

export async function runIndependentReviewStage(
  ctx: MutatingExecutionContext,
  reviewIdx: number
): Promise<ReviewStageOutcome> {
  const { run, runId, gitRoot, workCwd, models, emptyFileMap, signal } = ctx;
  const diffSnap = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) {
    return {
      aborted: true,
      reviewSucceeded: false,
      reviewIncomplete: true,
      patchFingerprint: "",
      sameModelWarning: false,
      summary: "",
      findings: [],
    };
  }

  const promptSpec = buildIndependentReviewPrompt({
    taskPrompt: run.prompt,
    changedFiles: diffSnap.fullChangedFiles ?? diffSnap.changedFiles,
    diffPreview: diffSnap.diffPreview,
    baseSha: diffSnap.baseSha,
    patchManifest: diffSnap.patchManifest,
    manifestComplete: diffSnap.manifestComplete,
    coderModel: models.effectiveSmart[0] ?? null,
    reviewerModel: models.reviewerChain[0] ?? null,
  });

  const tRev = Date.now();
  updateWorkflowRun(runId, {
    currentStage: "review",
    changedFiles: diffSnap.changedFiles,
    diffPreview: diffSnap.diffPreview,
  });
  upsertWorkflowStageRun({
    runId,
    stageIndex: reviewIdx,
    stageKey: "review",
    role: "Independent Review",
    status: "running",
    startedAt: tRev,
  });

  const revRes = await runSingleSubagent({
    spec: {
      role: "Independent Reviewer",
      preset: "reviewer",
      allowWrite: false,
      prompt: promptSpec.prompt,
    },
    modelChain: models.reviewerChain,
    canUseLocalFs: true,
    localCwd: workCwd,
    allowMutations: false,
    fileMap: emptyFileMap,
    signal,
    maxSteps: 5,
  });
  if (signal.aborted) {
    return {
      aborted: true,
      reviewSucceeded: false,
      reviewIncomplete: true,
      patchFingerprint: promptSpec.patchFingerprint,
      sameModelWarning: promptSpec.sameModelWarning,
      summary: "",
      findings: [],
    };
  }

  if (revRes.status !== "done") {
    const revErr = revRes.error || revRes.summary || "Independent Reviewer failed or timed out.";
    const failedSummary = `Review incomplete: ${revErr}`;
    upsertWorkflowStageRun({
      runId,
      stageIndex: reviewIdx,
      stageKey: "review",
      role: "Independent Review",
      status: "failed",
      modelUsed: revRes.modelUsed,
      stepsCount: revRes.stepsCount,
      durationMs: Date.now() - tRev,
      finishedAt: Date.now(),
      error: revErr,
      handoff: {
        scopeFiles: diffSnap.changedFiles,
        summary: failedSummary,
        findings: [],
        reviewIncomplete: true,
        sameModelWarning: promptSpec.sameModelWarning,
        patchFingerprint: promptSpec.patchFingerprint,
      },
    });
    updateWorkflowRun(runId, { reviewSummary: failedSummary });
    return {
      aborted: false,
      reviewSucceeded: false,
      reviewIncomplete: true,
      patchFingerprint: promptSpec.patchFingerprint,
      sameModelWarning: promptSpec.sameModelWarning,
      summary: failedSummary,
      findings: [],
    };
  }

  const parsedRev = parseReviewerFindingsFromText(revRes.summary);
  const validated = validateStructuredReviewFindings({
    findings: parsedRev.findings,
    changedFiles: diffSnap.changedFiles,
    workCwd,
    reviewIncomplete: parsedRev.reviewIncomplete,
    incompleteReason:
      parsedRev.parseReason === "ok" || parsedRev.parseReason === "markdown_fallback"
        ? null
        : `Reviewer returned ${parsedRev.parseReason}.`,
  });

  if (validated.reviewIncomplete) {
    const incSummary =
      validated.incompleteReason ||
      parsedRev.summary ||
      "Review incomplete: malformed or empty reviewer output.";
    upsertWorkflowStageRun({
      runId,
      stageIndex: reviewIdx,
      stageKey: "review",
      role: "Independent Review",
      status: "failed",
      modelUsed: revRes.modelUsed,
      stepsCount: revRes.stepsCount,
      durationMs: Date.now() - tRev,
      finishedAt: Date.now(),
      error: incSummary,
      handoff: {
        scopeFiles: diffSnap.changedFiles,
        summary: incSummary,
        findings: parsedRev.findings,
        reviewIncomplete: true,
        sameModelWarning: promptSpec.sameModelWarning,
        patchFingerprint: promptSpec.patchFingerprint,
      },
    });
    updateWorkflowRun(runId, {
      reviewSummary: incSummary,
      reviewFindings: parsedRev.findings,
    });
    return {
      aborted: false,
      reviewSucceeded: false,
      reviewIncomplete: true,
      patchFingerprint: promptSpec.patchFingerprint,
      sameModelWarning: promptSpec.sameModelWarning,
      summary: incSummary,
      findings: parsedRev.findings,
    };
  }

  const sameModelNote = promptSpec.sameModelWarning
    ? " [Note: coder and reviewer shared the same model.]"
    : "";
  const finalSummary = `${parsedRev.summary}${sameModelNote}`.trim();

  const revHandoff: WorkflowStageHandoff = {
    scopeFiles: diffSnap.changedFiles,
    summary: finalSummary,
    findings: validated.findings,
    reviewIncomplete: false,
    sameModelWarning: promptSpec.sameModelWarning,
    patchFingerprint: promptSpec.patchFingerprint,
    rejectedClaimsCount: validated.rejectedClaims.length,
  };
  upsertWorkflowStageRun({
    runId,
    stageIndex: reviewIdx,
    stageKey: "review",
    role: "Independent Review",
    status: "done",
    modelUsed: revRes.modelUsed,
    stepsCount: revRes.stepsCount,
    durationMs: Date.now() - tRev,
    finishedAt: Date.now(),
    handoff: revHandoff,
  });
  updateWorkflowRun(runId, {
    reviewSummary: finalSummary,
    reviewFindings: validated.findings,
  });

  return {
    aborted: false,
    reviewSucceeded: true,
    reviewIncomplete: false,
    patchFingerprint: promptSpec.patchFingerprint,
    sameModelWarning: promptSpec.sameModelWarning,
    summary: finalSummary,
    findings: validated.findings,
  };
}
