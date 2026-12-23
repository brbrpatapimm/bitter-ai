import "server-only";

import fs from "node:fs";
import path from "node:path";
import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import type { WorkflowReviewFinding, WorkflowRunData } from "@/lib/types";
import { resolveGitRoot } from "@/lib/workflow/git/git-exec";
import { createTeamBudgetLedger } from "@/lib/subagents/team-budget";
import { createWorkflowWorktree, removeWorkflowWorktree } from "@/lib/workflow/git/worktree";
import { hasBlockingReviewFindings } from "@/lib/workflow/parsers/findings-parser";
import { MAX_WORKFLOW_AUTOFIX_ROUNDS } from "@/lib/workflow/presets";
import {
  buildFailureSignature,
  computePatchFingerprint,
  ReviewFixLoopTracker,
} from "@/lib/workflow/review-loop-guard";
import {
  loadReplanBudgetFromDisk,
  SharedReplanBudget,
  type ReplanBudgetSnapshot,
} from "@/lib/workflow/replan";
import { executeBoundedReplanGate } from "@/lib/workflow/replan-runtime";
import type { StuckPlannerHandoff } from "@/lib/workflow/runners/model-routing";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import type { TrustedVerificationEvidence } from "@/lib/testing/verification-gate";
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
import {
  emitReplanEvent,
  emitStoppedEvent,
  emitVerificationEvent,
  emitWaitingApprovalEvent,
  type TimelineProducerContext,
} from "@/lib/workflow/timeline-producer";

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

export interface LoopSummary {
  aborted: boolean;
  reviewSucceeded: boolean;
  reviewIncomplete: boolean;
  reviewedPatchFingerprint: string | null;
  verifiedPatchFingerprint: string | null;
  loopStopReason: string | null;
  latestReviewSummary: string;
  latestFindings: WorkflowReviewFinding[];
  autoFixRounds: number;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  verifyCommand: string | null;
  verifyOutput: string | null;
  verificationEvidence: TrustedVerificationEvidence[];
  generation: number;
  stuckHandoff: StuckPlannerHandoff | null;
  replanSnapshot: ReplanBudgetSnapshot;
  evidenceVerdict?: import("@/lib/workflow/review-loop-guard").EvidenceReviewVerdict | null;
  reviewedOracleHash?: string | null;
}

export async function runReviewFixVerifyLoop(
  ctx: MutatingExecutionContext,
  initialAutoFixRounds: number,
  userFeedback?: string
): Promise<LoopSummary> {
  const { runId, gitRoot, workCwd, signal, stageIdxOf } = ctx;
  const reviewIdx = stageIdxOf("review");
  const fixIdx = stageIdxOf("autofix");
  const verifyIdx = stageIdxOf("verify");

  let autoFixRounds = initialAutoFixRounds;
  let latestFindings: WorkflowReviewFinding[] = [];
  let latestReviewSummary = "";
  let reviewSucceeded = false;
  let reviewIncomplete = false;
  let reviewedPatchFingerprint: string | null = null;
  let verifiedPatchFingerprint: string | null = null;
  let loopStopReason: string | null = null;
  let verifyStatus: "pending" | "passed" | "failed" | "skipped" = "pending";
  let verifyCommand: string | null = null;
  let verifyOutput: string | null = null;
  let verificationEvidence: TrustedVerificationEvidence[] = [];
  let stuckHandoff: StuckPlannerHandoff | null = null;
  let latestEvidenceVerdict: import("@/lib/workflow/review-loop-guard").EvidenceReviewVerdict | null = null;
  let reviewedOracleHash: string | null = ctx.reviewedOracleHash ?? ctx.oracleHash ?? null;

  const budgetPersistPath = path.join(gitRoot, ".bitter", "replan", `${runId}.json`);
  const replanBudget =
    ctx.replanBudget ??
    loadReplanBudgetFromDisk(budgetPersistPath) ??
    new SharedReplanBudget({
      ownerId: runId,
      maxStrategyRevisions: Math.min(2, MAX_WORKFLOW_AUTOFIX_ROUNDS),
      maxInfraRetries: 1,
      persistPath: budgetPersistPath,
    });
  if (userFeedback && replanBudget.isStopped()) {
    replanBudget.resume(runId);
  }

  const tracker = new ReviewFixLoopTracker({
    maxRounds: MAX_WORKFLOW_AUTOFIX_ROUNDS,
  });

  const makeTimelineCtx = (attempt: number): TimelineProducerContext | null =>
    ctx.timelineOwnerId && ctx.gitRoot
      ? {
          ownerId: ctx.timelineOwnerId,
          workspaceRoot: ctx.gitRoot,
          runId,
          taskId: ctx.run.taskId ?? runId,
          attempt,
          generation: Math.max(1, replanBudget.getGeneration()),
          baseDataDir: ctx.timelineBaseDataDir,
        }
      : null;

  while (!signal.aborted) {
    const revOut = await runIndependentReviewStage(ctx, reviewIdx);
    if (revOut.aborted || signal.aborted) {
      replanBudget.stop();
      const tl = makeTimelineCtx(autoFixRounds + 1);
      if (tl) emitStoppedEvent(tl, { summary: "Workflow stopped during review stage." });
      return {
        aborted: true,
        reviewSucceeded,
        reviewIncomplete,
        reviewedPatchFingerprint,
        verifiedPatchFingerprint,
        loopStopReason: "stopped_by_user",
        latestReviewSummary,
        latestFindings,
        autoFixRounds,
        verifyStatus,
        verifyCommand,
        verifyOutput,
        verificationEvidence,
        generation: replanBudget.getGeneration(),
        stuckHandoff,
        replanSnapshot: replanBudget.snapshot(),
      };
    }
    reviewSucceeded = revOut.reviewSucceeded;
    reviewIncomplete = revOut.reviewIncomplete;
    reviewedPatchFingerprint = revOut.patchFingerprint || null;
    latestFindings = revOut.findings;
    latestReviewSummary = revOut.summary;
    latestEvidenceVerdict = revOut.evidenceVerdict ?? null;
    reviewedOracleHash = revOut.reviewedOracleHash ?? reviewedOracleHash;

    if (reviewIncomplete || !reviewSucceeded) {
      loopStopReason = "review_incomplete";
      break;
    }

    if (hasBlockingReviewFindings(latestFindings)) {
      const revDiff = await inspectWorktreeDiff(workCwd, gitRoot);
      const proposedScope = Array.from(
        new Set([
          ...(revDiff.fullChangedFiles ?? revDiff.changedFiles),
          ...latestFindings.map((f) => f.file).filter(Boolean),
        ])
      );
      const replanGate = await executeBoundedReplanGate({
        budget: replanBudget,
        goal: ctx.run.prompt,
        patchFingerprint: revOut.patchFingerprint,
        diffPreview: revDiff.diffPreview,
        errorText: latestReviewSummary,
        hasNewEvidence: latestFindings.length > 0,
        allowedScopeFiles: ctx.allowedScopeFiles,
        proposedScopeFiles: ctx.allowedScopeFiles ? proposedScope : undefined,
        effectUnknown: ctx.effectUnknown,
        evidenceRefs: latestFindings.map((f) => `${f.file}${f.line ? `:${f.line}` : ""}`),
        remainingTokens: ctx.teamBudget?.getAvailableChildTokens() ?? 0,
        backoffDelayMs: ctx.replanBackoffDelayMs ?? 0,
        signal,
        plan: ctx.taskPlan,
      });
      const revTl = makeTimelineCtx(autoFixRounds + 1);
      if (revTl) {
        emitReplanEvent(revTl, {
          reasonCode: replanGate.decision.reasonCode,
          summary: replanGate.allowed
            ? `Replanned after blocking review findings (round ${autoFixRounds + 1}).`
            : `Replan stopped (${replanGate.decision.reasonCode}): ${replanGate.decision.message}`,
        });
      }
      if (!replanGate.allowed) {
        loopStopReason = replanGate.decision.reasonCode;
        stuckHandoff = replanGate.stuckHandoff;
        latestReviewSummary = `${latestReviewSummary} [${replanGate.decision.reasonCode}: ${replanGate.decision.message}]`.trim();
        break;
      }

      const decision = tracker.evaluateRound({
        patchFingerprint: revOut.patchFingerprint,
        failureSignature: "review:blocking_findings",
        findings: latestFindings,
        reviewIncomplete: false,
        verifyPassed: false,
      });
      loopStopReason = decision.stopReason;
      if (!decision.shouldContinue) {
        latestReviewSummary = `${latestReviewSummary} [${decision.message}]`.trim();
        break;
      }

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
        prompt: `Fix ALL critical/high findings reported by the Independent Reviewer (round ${decision.autoFixRounds}/${MAX_WORKFLOW_AUTOFIX_ROUNDS}):\n${blockingList}\n\nKeep changes minimal and exact.`,
        fallbackError: "Auto-Fixer failed.",
      });
      if (!ok || signal.aborted) break;
      // New patch invalidates previous review and verification decisions
      reviewedPatchFingerprint = null;
      verifiedPatchFingerprint = null;
      continue;
    }

    const verDiffBefore = await inspectWorktreeDiff(workCwd, gitRoot);
    const verOut = await runVerificationGateStage(ctx, verifyIdx, {
      generation: autoFixRounds + 1,
    });
    if (verOut.aborted || signal.aborted) {
      replanBudget.stop();
      const tl = makeTimelineCtx(autoFixRounds + 1);
      if (tl) emitStoppedEvent(tl, { summary: "Workflow stopped during verification stage." });
      break;
    }
    verifyStatus = verOut.verifyStatus;
    verifyCommand = verOut.verifyCommand;
    verifyOutput = verOut.verifyOutput;
    verificationEvidence = verOut.verificationEvidence ?? [];
    const verTl = makeTimelineCtx(autoFixRounds + 1);
    if (verTl && (verifyStatus === "passed" || verifyStatus === "failed")) {
      emitVerificationEvent(verTl, {
        passed: verifyStatus === "passed",
        commandRaw: verifyCommand,
        summary:
          verifyStatus === "passed"
            ? `Verification passed (${verifyCommand || "checks"}).`
            : `Verification failed (${verifyCommand || "checks"}, exit ${verOut.exitCode ?? 1}).`,
      });
    }
    verifiedPatchFingerprint =
      verOut.patchFingerprint ??
      verDiffBefore.patchFingerprint ??
      computePatchFingerprint({
        changedFiles: verDiffBefore.fullChangedFiles ?? verDiffBefore.changedFiles,
        diffPreview: verDiffBefore.diffPreview,
        baseSha: verDiffBefore.baseSha,
        patchManifest: verDiffBefore.patchManifest,
        manifestComplete: verDiffBefore.manifestComplete,
      });

    const failureSignature = buildFailureSignature({
      verifyStatus,
      verifyCommand,
      verifyOutput,
    });
    const verDecision = tracker.evaluateRound({
      patchFingerprint: verifiedPatchFingerprint,
      failureSignature,
      findings: latestFindings,
      reviewIncomplete: false,
      verifyPassed: verifyStatus === "passed",
    });
    loopStopReason = verDecision.stopReason;

    if (verifyStatus === "failed") {
      const replanGate = await executeBoundedReplanGate({
        budget: replanBudget,
        goal: ctx.run.prompt,
        patchFingerprint: verifiedPatchFingerprint,
        diffPreview: verDiffBefore.diffPreview,
        verifyOutput,
        hasNewEvidence: Boolean(verifyOutput && verifyOutput.trim().length > 0),
        allowedScopeFiles: ctx.allowedScopeFiles,
        proposedScopeFiles: ctx.allowedScopeFiles
          ? (verDiffBefore.fullChangedFiles ?? verDiffBefore.changedFiles)
          : undefined,
        effectUnknown: ctx.effectUnknown,
        evidenceRefs: [verifiedPatchFingerprint, verifyCommand || "verify"].filter(Boolean),
        remainingTokens: ctx.teamBudget?.getAvailableChildTokens() ?? 0,
        backoffDelayMs: ctx.replanBackoffDelayMs ?? 0,
        signal,
        plan: ctx.taskPlan,
      });
      if (verTl) {
        emitReplanEvent(verTl, {
          reasonCode: replanGate.decision.reasonCode,
          summary: replanGate.allowed
            ? `Replanned after verification failure (round ${autoFixRounds + 1}).`
            : `Verification replan stopped (${replanGate.decision.reasonCode}): ${replanGate.decision.message}`,
        });
      }
      if (!replanGate.allowed) {
        loopStopReason = replanGate.decision.reasonCode;
        stuckHandoff = replanGate.stuckHandoff;
        latestReviewSummary = `${latestReviewSummary} [${replanGate.decision.reasonCode}: ${replanGate.decision.message}]`.trim();
        break;
      }
      if (!verDecision.shouldContinue) {
        break;
      }

      autoFixRounds += 1;
      const ok = await runAutoFixStage(ctx, {
        fixIdx,
        autoFixRounds,
        agentRole: "Auto-Fixer (Verification)",
        prompt: `Verification failed (${verifyCommand}, exit ${verOut.exitCode}). Fix the root cause cleanly (round ${verDecision.autoFixRounds}/${MAX_WORKFLOW_AUTOFIX_ROUNDS}):\n\n${verifyOutput}`,
        fallbackError: "Auto-Fixer failed on verification fix.",
      });
      if (!ok || signal.aborted) break;
      reviewedPatchFingerprint = null;
      verifiedPatchFingerprint = null;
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
    reviewIncomplete,
    reviewedPatchFingerprint,
    verifiedPatchFingerprint,
    loopStopReason,
    latestReviewSummary,
    latestFindings,
    autoFixRounds,
    verifyStatus,
    verifyCommand,
    verifyOutput,
    verificationEvidence,
    generation: Math.max(autoFixRounds + 1, replanBudget.getGeneration()),
    stuckHandoff,
    replanSnapshot: replanBudget.snapshot(),
    evidenceVerdict: latestEvidenceVerdict,
    reviewedOracleHash,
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

  const teamBudget = createTeamBudgetLedger({
    rootRunId: runId,
    totalTokens: 96_000,
    synthesisReserveTokens: 12_000,
    verificationReserveTokens: 8_000,
    pinnedModel: models.isExplicitCustomModel ? (models.effectiveSmart[0] ?? null) : null,
  });

  const ctx: MutatingExecutionContext = {
    run,
    runId,
    gitRoot,
    workCwd: wt.worktreePath,
    models,
    emptyFileMap,
    signal,
    stageIdxOf,
    teamBudget,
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

  if (ctx.timelineOwnerId) {
    emitWaitingApprovalEvent(
      {
        ownerId: ctx.timelineOwnerId,
        workspaceRoot: gitRoot,
        runId,
        taskId: run.taskId ?? runId,
        attempt: loop.autoFixRounds + 1,
        generation: loop.generation,
        baseDataDir: ctx.timelineBaseDataDir,
      },
      {
        summary: `Workflow entering approval gate (verify=${loop.verifyStatus}).`,
      }
    );
  }

  await finalizeApprovalGateStage(ctx, {
    mergeIdx: stageIdxOf("merge_gate"),
    reviewSucceeded: loop.reviewSucceeded,
    reviewIncomplete: loop.reviewIncomplete,
    reviewedPatchFingerprint: loop.reviewedPatchFingerprint,
    verifiedPatchFingerprint: loop.verifiedPatchFingerprint,
    loopStopReason: loop.loopStopReason,
    latestReviewSummary: loop.latestReviewSummary,
    latestFindings: loop.latestFindings,
    autoFixRounds: loop.autoFixRounds,
    verifyStatus: loop.verifyStatus,
    verifyCommand: loop.verifyCommand,
    verifyOutput: loop.verifyOutput,
    verificationEvidence: loop.verificationEvidence,
    generation: loop.generation,
    oracleHash: ctx.oracleHash ?? null,
    reviewedOracleHash: loop.reviewedOracleHash ?? null,
    evidenceVerdict: loop.evidenceVerdict ?? null,
  });
}
