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
import { evaluateTurnOutcome } from "@/lib/prompt-queue";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export async function finalizeApprovalGateStage(
  ctx: MutatingExecutionContext,
  params: {
    mergeIdx: number;
    reviewSucceeded: boolean;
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

  const hasBlockingFindings = hasBlockingReviewFindings(params.latestFindings);
  const canAutoMerge =
    run.autonomy === "full_auto" &&
    params.reviewSucceeded &&
    params.verifyStatus === "passed" &&
    !hasBlockingFindings;

  const stageOutcome = evaluateTurnOutcome({
    taskKind: "edit",
    effectiveAppliedCount: finalDiff.changedFiles.length,
    verificationFailed: params.verifyStatus === "failed",
    awaitingApproval: !canAutoMerge && params.verifyStatus !== "failed" && !hasBlockingFindings,
    blockedReason: hasBlockingFindings
      ? "Blocking review findings require fixes before merge."
      : !canAutoMerge
        ? "Waiting for human approval before merge."
        : null,
    verification: {
      status: params.verifyStatus,
      command: params.verifyCommand,
      exitCode: params.verifyStatus === "passed" ? 0 : params.verifyStatus === "failed" ? 1 : null,
      ranAt: new Date().toISOString(),
      kind: "auto",
      reason: params.verifyStatus === "skipped" ? "Verification skipped or unavailable." : null,
      stale: false,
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
    });
    if (!mergeOutcome.ok) {
      updateWorkflowRun(runId, { error: mergeOutcome.message });
    }
  }
}
