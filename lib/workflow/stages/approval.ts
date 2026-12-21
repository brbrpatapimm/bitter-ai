import "server-only";

import {
  updateEngineeringTask,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import type { WorkflowReviewFinding } from "@/lib/types";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { approveAndMergeWorkflowRun } from "@/lib/workflow/git/merge";
import { hasBlockingReviewFindings } from "@/lib/workflow/parsers/findings-parser";
import {
  computePatchFingerprint,
  evaluateApprovalValidity,
} from "@/lib/workflow/review-loop-guard";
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
  }
): Promise<void> {
  const { run, runId, gitRoot, workCwd, signal } = ctx;
  const finalDiff = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) return;

  const currentFingerprint = computePatchFingerprint({
    changedFiles: finalDiff.changedFiles,
    diffPreview: finalDiff.diffPreview,
  });
  const hasBlockingFindings = hasBlockingReviewFindings(params.latestFindings);
  const approvalCheck = evaluateApprovalValidity({
    reviewSucceeded: params.reviewSucceeded,
    reviewIncomplete: params.reviewIncomplete,
    hasBlockingFindings,
    verifyStatus: params.verifyStatus,
    currentPatchFingerprint: currentFingerprint,
    reviewedPatchFingerprint: params.reviewedPatchFingerprint,
    verifiedPatchFingerprint: params.verifiedPatchFingerprint,
  });
  const canAutoMerge = run.autonomy === "full_auto" && approvalCheck.allowed;

  const blockedReason = !approvalCheck.allowed
    ? approvalCheck.reasons[0] || "Review or verification evidence is incomplete or stale."
    : !canAutoMerge
      ? "Waiting for human approval before merge."
      : null;

  const stageOutcome = evaluateTurnOutcome({
    taskKind: "edit",
    effectiveAppliedCount: finalDiff.changedFiles.length,
    verificationFailed: params.verifyStatus === "failed",
    awaitingApproval: !canAutoMerge && params.verifyStatus !== "failed" && !hasBlockingFindings,
    blockedReason,
    verification: {
      status: params.verifyStatus,
      command: params.verifyCommand,
      exitCode: params.verifyStatus === "passed" ? 0 : params.verifyStatus === "failed" ? 1 : null,
      ranAt: new Date().toISOString(),
      kind: "auto",
      reason: params.verifyStatus === "skipped" ? "Verification skipped or unavailable." : null,
      stale: approvalCheck.staleVerification,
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
      loopStopReason: params.loopStopReason ?? null,
      turnOutcome: stageOutcome as unknown as Record<string, unknown>,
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
    verifyStatus: params.verifyStatus,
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
    });
    if (!mergeOutcome.ok) {
      updateWorkflowRun(runId, { error: mergeOutcome.message });
    }
  }
}
