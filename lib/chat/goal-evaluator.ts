import {
  GOAL_COMPLETE_SENTINEL,
  GOAL_MAX_CONSECUTIVE_LOOP_BREAKERS,
  GOAL_MAX_STALL_ROUNDS,
  type GoalRoundDecisionAction,
  type GoalRoundEvaluation,
  type GoalRoundEvaluationInput,
  type GoalStatus,
} from "./goal-types";
import {
  hasGoalCancellationSentinel,
  hasGoalCompletionSentinel,
  stripGoalSentinels,
} from "./goal-parser";

export function computeGoalOutcomeSignature(text: string, toolCallsExecuted: number): string {
  const normalized = stripGoalSentinels(text)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  return `${toolCallsExecuted > 0 ? "tools" : "notools"}:${normalized}`;
}

function makeDecision(
  base: {
    sentinel: "complete" | "cancelled" | "none";
    nextStallCount: number;
    nextLoopBreakerCount: number;
    outcomeSignature: string;
  },
  action: GoalRoundDecisionAction,
  nextStatus: GoalStatus,
  reason: string,
  auditPromptReason = ""
): GoalRoundEvaluation {
  return { action, nextStatus, reason, auditPromptReason, ...base };
}

function resolveImmediateStop(
  input: GoalRoundEvaluationInput,
  sentinel: "complete" | "cancelled" | "none",
  outcomeSignature: string
): GoalRoundEvaluation | null {
  const base = {
    sentinel,
    nextStallCount: input.state.stallCount,
    nextLoopBreakerCount: input.state.consecutiveLoopBreakers,
    outcomeSignature,
  };
  if (input.aborted) {
    return makeDecision(base, "pause", "paused", "Stopped by user.");
  }
  if (input.fatalErrorMessage) {
    return makeDecision(base, "failed", "failed", input.fatalErrorMessage.slice(0, 240));
  }
  if (sentinel === "cancelled") {
    return makeDecision(
      { ...base, nextStallCount: 0, nextLoopBreakerCount: 0 },
      "cancel",
      "cancelled",
      "Goal cancelled via sentinel."
    );
  }
  if (input.emittedInteractiveAskUser || input.emittedInteractivePlan) {
    return makeDecision(
      { ...base, nextStallCount: 0, nextLoopBreakerCount: 0 },
      "pause",
      "paused",
      input.emittedInteractivePlan
        ? "Waiting for plan approval before continuing."
        : "Waiting for user answer before continuing."
    );
  }
  return null;
}

function resolveContinuationAudit(
  verificationBlocksCompletion: boolean,
  exitedByLimit: boolean,
  exitedByLoopBreaker: boolean
): { reason: string; auditPromptReason: string } {
  if (verificationBlocksCompletion) {
    return {
      reason: "Verification failed after edits; continuing to fix and re-verify.",
      auditPromptReason: `You emitted completion or paused while project verification is still FAILING. Do NOT emit ${GOAL_COMPLETE_SENTINEL} yet. Inspect the exact failing errors, fix the root cause with edit_file, and re-run run_verification until it passes.`,
    };
  }
  if (exitedByLimit) {
    return {
      reason: "Segment budget reached; checkpointed and continuing seamlessly.",
      auditPromptReason: `The previous segment reached its step/time cap and was checkpointed cleanly. Do NOT repeat completed work. Inspect current workspace progress, execute the next remaining steps in small verified batches (<=3 files/step), verify, and conclude with ${GOAL_COMPLETE_SENTINEL} only when fully done.`,
    };
  }
  if (exitedByLoopBreaker) {
    return {
      reason: "Loop breaker triggered; resetting approach to continue.",
      auditPromptReason:
        "The previous segment hit a repeated blocked-tool loop. Change strategy immediately — inspect the real error or file state first, avoid repeating the blocked call, and make concrete verified progress.",
    };
  }
  return {
    reason: "Completion sentinel not emitted yet; continuing autonomously.",
    auditPromptReason: `Your previous segment ended without ${GOAL_COMPLETE_SENTINEL}. Audit what is actually done on disk, complete every remaining requirement, verify with tools, and only emit ${GOAL_COMPLETE_SENTINEL} once everything passes.`,
  };
}

export function evaluateGoalRoundOutcome(input: GoalRoundEvaluationInput): GoalRoundEvaluation {
  const { state, outputText, toolCallsExecuted, hadFileEdits, canUseLocalFs, verificationStatus } = input;
  const hasComplete = hasGoalCompletionSentinel(outputText);
  const hasCancelled = hasGoalCancellationSentinel(outputText);
  const sentinel: "complete" | "cancelled" | "none" = hasCancelled ? "cancelled" : hasComplete ? "complete" : "none";
  const outcomeSignature = computeGoalOutcomeSignature(outputText, toolCallsExecuted);

  const immediate = resolveImmediateStop(input, sentinel, outcomeSignature);
  if (immediate) return immediate;

  const nextLoopBreakerCount = input.exitedByLoopBreaker ? state.consecutiveLoopBreakers + 1 : 0;
  const madeNoProgress = toolCallsExecuted === 0 && !hadFileEdits && !hasComplete;
  const nextStallCount = madeNoProgress ? state.stallCount + 1 : 0;
  const counters = { sentinel, nextStallCount, nextLoopBreakerCount, outcomeSignature };

  const verificationBlocksCompletion =
    canUseLocalFs &&
    hadFileEdits &&
    verificationStatus !== "passed" &&
    (verificationStatus === "failed" || input.hasUnrecoveredTestFailure);

  if (hasComplete && !verificationBlocksCompletion) {
    return makeDecision(
      { ...counters, nextStallCount: 0, nextLoopBreakerCount: 0 },
      "complete",
      "completed",
      verificationStatus === "passed" ? "Goal completed and verified." : "Goal completed."
    );
  }
  if (!state.autoContinue) {
    return makeDecision(
      counters,
      "pause",
      "paused",
      verificationBlocksCompletion
        ? "Single-round limit reached with failing verification."
        : "Single-round goal segment ended before completion sentinel."
    );
  }
  if (nextLoopBreakerCount >= GOAL_MAX_CONSECUTIVE_LOOP_BREAKERS) {
    return makeDecision(
      counters,
      "blocked",
      "blocked",
      "Paused after repeated loop-breaker escalations. Review and resume when ready."
    );
  }
  if (nextStallCount >= GOAL_MAX_STALL_ROUNDS) {
    return makeDecision(
      counters,
      "blocked",
      "blocked",
      `Paused after ${nextStallCount} consecutive rounds with no tool progress and no completion sentinel.`
    );
  }
  if (state.maxRounds !== null && state.round >= state.maxRounds) {
    return makeDecision(
      counters,
      "max_rounds_reached",
      "max_rounds_reached",
      `Reached configured limit of ${state.maxRounds} round(s) before completion.`
    );
  }

  const audit = resolveContinuationAudit(
    verificationBlocksCompletion,
    input.exitedByLimit,
    input.exitedByLoopBreaker
  );
  return makeDecision(counters, "continue", "active", audit.reason, audit.auditPromptReason);
}
