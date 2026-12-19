import "server-only";

import fs from "node:fs";
import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import type { WorkflowReviewFinding, WorkflowRunData } from "@/lib/types";
import { resolveGitRoot } from "@/lib/workflow/git/git-exec";
import { createWorkflowWorktree, removeWorkflowWorktree } from "@/lib/workflow/git/worktree";
import { hasBlockingReviewFindings } from "@/lib/workflow/parsers/findings-parser";
import { MAX_WORKFLOW_AUTOFIX_ROUNDS } from "@/lib/workflow/presets";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";
import { runAutoFixStage } from "@/lib/workflow/stages/auto-fix";
import {
  runImplementationStage,
  runRequestedChangesStage,
} from "@/lib/workflow/stages/implementation";
import { runPlanningStage } from "@/lib/workflow/stages/planning";
import { runIndependentReviewStage } from "@/lib/workflow/stages/review";
import { runVerificationGateStage } from "@/lib/workflow/stages/verification";
import type { MutatingExecutionContext, ResolvedWorkflowModels } from "@/lib/workflow/types";

async function ensureIsolatedWorktree(
  run: WorkflowRunData,
  runId: string,
  gitRoot: string,
  signal: AbortSignal,
  userFeedback?: string
): Promise<{ worktreePath: string; worktreeBranch: string } | null> {
  let worktreePath = run.worktreePath;
  let worktreeBranch = run.worktreeBranch;

  if (userFeedback) {
    if (!worktreePath || !fs.existsSync(worktreePath)) {
      throw new Error(
        "Isolated workflow worktree no longer exists on disk; cannot resume changes safely."
      );
    }
    return { worktreePath, worktreeBranch: worktreeBranch || "" };
  }

  if (!worktreePath || !fs.existsSync(worktreePath)) {
    const wt = await createWorkflowWorktree(gitRoot, runId);
    if (signal.aborted) {
      if (wt.ok) await removeWorkflowWorktree(gitRoot, wt.worktreePath, wt.branch);
      return null;
    }
    if (!wt.ok || !wt.worktreePath || !wt.branch || !wt.targetBranch) {
      throw new Error(
        wt.error ||
          "Failed to create isolated Git worktree (ensure repository has at least one commit on HEAD)."
      );
    }
    worktreePath = wt.worktreePath;
    worktreeBranch = wt.branch;
    updateWorkflowRun(runId, { worktreePath, worktreeBranch, targetBranch: wt.targetBranch });
  }

  return { worktreePath, worktreeBranch: worktreeBranch || "" };
}

interface LoopSummary {
  aborted: boolean;
  reviewSucceeded: boolean;
  latestReviewSummary: string;
  latestFindings: WorkflowReviewFinding[];
  autoFixRounds: number;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  verifyCommand: string | null;
  verifyOutput: string | null;
}

async function runReviewFixVerifyLoop(
  ctx: MutatingExecutionContext,
  initialAutoFixRounds: number,
  userFeedback?: string
): Promise<LoopSummary> {
  const { runId, signal, stageIdxOf } = ctx;
  const reviewIdx = stageIdxOf("review");
  const fixIdx = stageIdxOf("autofix");
  const verifyIdx = stageIdxOf("verify");

  let autoFixRounds = initialAutoFixRounds;
  let latestFindings: WorkflowReviewFinding[] = [];
  let latestReviewSummary = "";
  let reviewSucceeded = false;
  let verifyStatus: "pending" | "passed" | "failed" | "skipped" = "pending";
  let verifyCommand: string | null = null;
  let verifyOutput: string | null = null;
  let localFixLoops = 0;

  while (!signal.aborted) {
    const revOut = await runIndependentReviewStage(ctx, reviewIdx);
    if (revOut.aborted || signal.aborted) {
      return {
        aborted: true,
        reviewSucceeded,
        latestReviewSummary,
        latestFindings,
        autoFixRounds,
        verifyStatus,
        verifyCommand,
        verifyOutput,
      };
    }
    reviewSucceeded = revOut.reviewSucceeded;
    latestFindings = revOut.findings;
    latestReviewSummary = revOut.summary;

    if (hasBlockingReviewFindings(latestFindings) && localFixLoops < MAX_WORKFLOW_AUTOFIX_ROUNDS) {
      localFixLoops += 1;
      autoFixRounds += 1;
      const blockingList = latestFindings
        .filter((f) => f.severity === "critical" || f.severity === "high")
        .map(
          (f) =>
            `- [${f.severity.toUpperCase()}] ${f.file}${f.line ? `:${f.line}` : ""}: ${f.issue} -> Fix: ${f.fix}`
        )
        .join("\n");
      const ok = await runAutoFixStage(ctx, {
        fixIdx,
        autoFixRounds,
        agentRole: "Auto-Fixer",
        prompt: `Fix ALL critical/high findings reported by the Independent Reviewer (round ${localFixLoops}/${MAX_WORKFLOW_AUTOFIX_ROUNDS}):\n${blockingList}\n\nKeep changes minimal and exact.`,
        fallbackError: "Auto-Fixer failed.",
      });
      if (!ok || signal.aborted) break;
      continue;
    }

    const verOut = await runVerificationGateStage(ctx, verifyIdx);
    if (verOut.aborted || signal.aborted) break;
    verifyStatus = verOut.verifyStatus;
    verifyCommand = verOut.verifyCommand;
    verifyOutput = verOut.verifyOutput;

    if (verifyStatus === "failed" && localFixLoops < MAX_WORKFLOW_AUTOFIX_ROUNDS) {
      localFixLoops += 1;
      autoFixRounds += 1;
      const ok = await runAutoFixStage(ctx, {
        fixIdx,
        autoFixRounds,
        agentRole: "Auto-Fixer (Verification)",
        prompt: `Verification failed (${verifyCommand}, exit ${verOut.exitCode}). Fix the root cause cleanly (round ${localFixLoops}/${MAX_WORKFLOW_AUTOFIX_ROUNDS}):\n\n${verifyOutput}`,
        fallbackError: "Auto-Fixer failed on verification fix.",
      });
      if (!ok || signal.aborted) break;
      continue;
    }

    if (autoFixRounds === 0 && !userFeedback) {
      upsertWorkflowStageRun({
        runId,
        stageIndex: fixIdx,
        stageKey: "autofix",
        role: "Auto-Fix",
        status: "skipped",
        stepsCount: 0,
        finishedAt: Date.now(),
      });
    }
    break;
  }

  return {
    aborted: signal.aborted,
    reviewSucceeded,
    latestReviewSummary,
    latestFindings,
    autoFixRounds,
    verifyStatus,
    verifyCommand,
    verifyOutput,
  };
}

export async function runMutatingWorkflow(params: {
  run: WorkflowRunData;
  runId: string;
  baseCwd: string;
  models: ResolvedWorkflowModels;
  emptyFileMap: Map<string, string>;
  signal: AbortSignal;
  stageIdxOf: (key: string) => number;
  userFeedback?: string;
}): Promise<void> {
  const { run, runId, baseCwd, models, emptyFileMap, signal, stageIdxOf, userFeedback } = params;

  const gitRoot = await resolveGitRoot(baseCwd);
  if (signal.aborted) return;
  if (!gitRoot) {
    throw new Error(
      "Mutating Agent Hub workflows require a Git repository with at least one commit so edits run safely in an isolated worktree."
    );
  }

  const wt = await ensureIsolatedWorktree(run, runId, gitRoot, signal, userFeedback);
  if (!wt || signal.aborted) return;

  const ctx: MutatingExecutionContext = {
    run,
    runId,
    gitRoot,
    workCwd: wt.worktreePath,
    models,
    emptyFileMap,
    signal,
    stageIdxOf,
  };

  let planContext = "";
  let autoFixRounds = run.autoFixRounds;

  if (!userFeedback && (run.preset === "plan_build_review" || run.preset === "parallel_slices")) {
    const planOut = await runPlanningStage(ctx);
    if (planOut === null || signal.aborted) return;
    planContext = planOut;
  }

  if (!userFeedback) {
    const ok = await runImplementationStage(ctx, planContext);
    if (!ok || signal.aborted) return;
  } else {
    autoFixRounds += 1;
    const ok = await runRequestedChangesStage(ctx, userFeedback, autoFixRounds);
    if (!ok || signal.aborted) return;
  }

  const loop = await runReviewFixVerifyLoop(ctx, autoFixRounds, userFeedback);
  if (loop.aborted || signal.aborted) return;

  await finalizeApprovalGateStage(ctx, {
    mergeIdx: stageIdxOf("merge_gate"),
    reviewSucceeded: loop.reviewSucceeded,
    latestReviewSummary: loop.latestReviewSummary,
    latestFindings: loop.latestFindings,
    autoFixRounds: loop.autoFixRounds,
    verifyStatus: loop.verifyStatus,
    verifyCommand: loop.verifyCommand,
    verifyOutput: loop.verifyOutput,
  });
}
