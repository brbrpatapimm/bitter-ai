import "server-only";

import {
  updateEngineeringTask,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import type { TrustedVerificationEvidence } from "@/lib/testing/verification-gate";
import type { WorkflowReviewFinding } from "@/lib/types";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { approveAndMergeWorkflowRun } from "@/lib/workflow/git/merge";
import { hasBlockingReviewFindings } from "@/lib/workflow/parsers/findings-parser";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import {
  evaluateWorkflowMergeDecision,
  type WorkflowMergeDecision,
} from "@/lib/workflow/verification-decision";
import { evaluateTurnOutcome } from "@/lib/prompt-queue";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export async function finalizeApprovalGateStage(
  ctx: MutatingExecutionContext,
  params: {
    mergeIdx: number;
    reviewSucceeded: boolean;
    reviewIncomplete?: boolean;
    reviewedPatchFingerprint?: string | null;
    verifiedPatchFingerprint?: string | null;
    loopStopReason?: string | null;
    latestReviewSummary: string;
    latestFindings: WorkflowReviewFinding[];
    autoFixRounds: number;
    verifyStatus: "pending" | "passed" | "failed" | "skipped";
    verifyCommand: string | null;
    verifyOutput: string | null;
    verificationEvidence?: ReadonlyArray<TrustedVerificationEvidence>;
    generation?: number;
    oracleHash?: string | null;
    reviewedOracleHash?: string | null;
    evidenceVerdict?: import("@/lib/workflow/review-loop-guard").EvidenceReviewVerdict | null;
    artifactScope?: { ownerId: string; workspaceRoot: string; baseDataDir?: string };
  }
): Promise<WorkflowMergeDecision | null> {
  const { run, runId, gitRoot, workCwd, signal } = ctx;
  const finalDiff = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) return null;

  const fullFiles = finalDiff.fullChangedFiles ?? finalDiff.changedFiles;
  const currentFingerprint =
    finalDiff.patchFingerprint ??
    computePatchFingerprint({
      changedFiles: fullFiles,
      diffPreview: finalDiff.diffPreview,
      baseSha: finalDiff.baseSha,
      patchManifest: finalDiff.patchManifest,
      manifestComplete: finalDiff.manifestComplete,
    });
  const generation = params.generation ?? params.autoFixRounds + 1;
  const hasBlockingFindings = hasBlockingReviewFindings(params.latestFindings);
  const evVerdict = params.evidenceVerdict ?? null;

  const decision = evaluateWorkflowMergeDecision({
    runId,
    changedFiles: fullFiles,
    currentPatchFingerprint: currentFingerprint,
    currentGeneration: generation,
    evidence: params.verificationEvidence ?? [],
    reviewSucceeded: params.reviewSucceeded,
    reviewIncomplete: params.reviewIncomplete,
    hasBlockingFindings,
    reviewedPatchFingerprint: params.reviewedPatchFingerprint,
    verifiedPatchFingerprint: params.verifiedPatchFingerprint,
    oracleHash: params.oracleHash ?? ctx.oracleHash ?? null,
    reviewedOracleHash: params.reviewedOracleHash ?? ctx.reviewedOracleHash ?? null,
    hasUnknownMandatoryClaims: evVerdict ? evVerdict.unknownMandatoryClaimIds.length > 0 : undefined,
    contradictedClaimIds: evVerdict?.contradictedClaimIds,
    echoedAuthorClaimIds: evVerdict?.echoedAuthorClaimIds,
    evidenceReviewApproved: evVerdict ? evVerdict.approved : undefined,
    evidenceReviewReasons: evVerdict?.reasons,
    artifactScope: params.artifactScope,
  });

  const canAutoMerge = run.autonomy === "full_auto" && decision.allowMerge;
  const blockedReason = !decision.allowMerge
    ? decision.reasons[0] || "Verification evidence is incomplete, failed, or stale."
    : !canAutoMerge
      ? "Waiting for human approval before merge."
      : null;

  const effectiveVerifyStatus: "pending" | "passed" | "failed" | "skipped" =
    decision.status === "failed"
      ? "failed"
      : decision.allowMerge
        ? "passed"
        : params.verifyStatus === "skipped"
          ? "skipped"
          : "pending";

  const stageOutcome = evaluateTurnOutcome({
    taskKind: "edit",
    effectiveAppliedCount: finalDiff.changedFiles.length,
    verificationFailed: decision.status === "failed" || params.verifyStatus === "failed",
    awaitingApproval: !canAutoMerge && decision.status !== "failed" && !hasBlockingFindings,
    blockedReason,
    verification: {
      status: effectiveVerifyStatus,
      command: params.verifyCommand,
      exitCode: effectiveVerifyStatus === "passed" ? 0 : effectiveVerifyStatus === "failed" ? 1 : null,
      ranAt: new Date().toISOString(),
      kind: "auto",
      reason: blockedReason,
      stale: decision.status === "stale",
    },
    verificationDecision: {
      decisionId: decision.decisionId,
      patchFingerprint: decision.patchFingerprint,
      generation: decision.generation,
      status: decision.status,
      allowMerge: decision.allowMerge,
      reasons: decision.reasons,
    },
  });

  upsertWorkflowStageRun({
    runId,
    stageIndex: params.mergeIdx,
    stageKey: "merge_gate",
    role: "Approve & Merge",
    status: "waiting",
    stepsCount: 0,
    handoff: {
      scopeFiles: finalDiff.changedFiles,
      summary: stageOutcome.summary,
      findings: params.latestFindings,
      reviewIncomplete: Boolean(params.reviewIncomplete || !params.reviewSucceeded),
      patchFingerprint: currentFingerprint,
      generation,
      changeClasses: decision.changeClasses,
      verificationEvidence: (params.verificationEvidence ?? []) as unknown as Array<
        Record<string, unknown>
      >,
      verificationDecision: {
        decisionId: decision.decisionId,
        status: decision.status,
        allowMerge: decision.allowMerge,
        reasons: decision.reasons,
        missingEvidence: decision.missingEvidence,
        evidenceIds: decision.evidenceIds,
        patchFingerprint: decision.patchFingerprint,
        generation: decision.generation,
        policy: decision.policy,
        surfaces: decision.verdict.surfaces,
      },
      loopStopReason: params.loopStopReason ?? null,
      turnOutcome: stageOutcome as unknown as Record<string, unknown>,
      evidenceReview: evVerdict
        ? {
            ...evVerdict,
            oracleHash: params.oracleHash ?? ctx.oracleHash ?? null,
            reviewedOracleHash: params.reviewedOracleHash ?? ctx.reviewedOracleHash ?? null,
          }
        : null,
    },
  });

  updateWorkflowRun(runId, {
    status: "awaiting_approval",
    currentStage: "merge_gate",
    changedFiles: finalDiff.changedFiles,
    diffPreview: finalDiff.diffPreview,
    reviewSummary: params.latestReviewSummary,
    reviewFindings: params.latestFindings,
    autoFixRounds: params.autoFixRounds,
    verifyStatus: effectiveVerifyStatus,
    verifyCommand: params.verifyCommand,
    verifyOutput: params.verifyOutput,
    finishedAt: Date.now(),
  });

  if (run.taskId) {
    updateEngineeringTask(run.taskId, { status: "in_review", activeRunId: run.id });
  }

  if (canAutoMerge) {
    const mergeOutcome = await approveAndMergeWorkflowRun(runId, {
      allowFromInternalAutoMerge: true,
      expectedPatchFingerprint: currentFingerprint,
      expectedGeneration: generation,
      ...(params.artifactScope ? { artifactScope: params.artifactScope } : {}),
    });
    if (!mergeOutcome.ok) {
      updateWorkflowRun(runId, { error: mergeOutcome.message });
    }
  }

  return decision;
}
