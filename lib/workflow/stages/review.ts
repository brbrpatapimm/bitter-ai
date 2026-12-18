import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runSingleSubagent } from "@/lib/subagents";
import type { WorkflowReviewFinding, WorkflowStageHandoff } from "@/lib/types";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { parseReviewerFindingsFromText } from "@/lib/workflow/parsers/findings-parser";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export interface ReviewStageOutcome {
  aborted: boolean;
  reviewSucceeded: boolean;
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
    return { aborted: true, reviewSucceeded: false, summary: "", findings: [] };
  }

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
      prompt: [
        `Perform an independent, adversarial review of the changes made for this task:`,
        `Task: ${run.prompt}`,
        `Changed files (${diffSnap.changedFiles.length}): ${diffSnap.changedFiles.join(", ") || "(none)"}`,
        `Diff:\n\`\`\`diff\n${diffSnap.diffPreview.slice(0, 14_000)}\n\`\`\``,
        `Report ONLY real bugs, security flaws, broken edge cases, or type/logic regressions (zero style nits).`,
        `Return a concise summary plus a fenced \`\`\`json block:`,
        `{"summary":"...","findings":[{"severity":"critical|high|medium|low","file":"path","line":10,"issue":"...","fix":"..."}]}`,
      ].join("\n\n"),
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
    return { aborted: true, reviewSucceeded: false, summary: "", findings: [] };
  }

  if (revRes.status !== "done") {
    const revErr = revRes.error || revRes.summary || "Independent Reviewer failed.";
    const failedSummary = `Review failed: ${revErr}`;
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
    });
    updateWorkflowRun(runId, { reviewSummary: failedSummary });
    throw new Error(`Independent Review failed: ${revErr}`);
  }

  const parsedRev = parseReviewerFindingsFromText(revRes.summary);
  const revHandoff: WorkflowStageHandoff = {
    scopeFiles: diffSnap.changedFiles,
    summary: parsedRev.summary,
    findings: parsedRev.findings,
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
    reviewSummary: parsedRev.summary,
    reviewFindings: parsedRev.findings,
  });

  return {
    aborted: false,
    reviewSucceeded: true,
    summary: parsedRev.summary,
    findings: parsedRev.findings,
  };
}
