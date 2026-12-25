/**
 * Autonomous `/goal` execution engine contracts and pure helpers.
 *
 * Client-safe (no `server-only` or Node built-in imports) so both backend
 * orchestrator and frontend UI components share identical types and parsing.
 *
 * Supports:
 * - Multi-round autonomous continuation until verified completion sentinel
 * - Configurable limits (`--max-rounds=N`, `--unlimited`, `--steps=N`, `--timeout=Nm`, `--no-auto-continue`)
 * - Lifecycle commands (`/goal status`, `/goal pause`, `/goal resume`, `/goal cancel`)
 * - Strict verification & anti-stall safety gates
 * - Immediate Stop compliance
 */

export const GOAL_SCHEMA_VERSION = 1;
export const GOAL_MAX_STEPS = 24;
export const GOAL_MAX_WALL_CLOCK_MS = 20 * 60_000;
export const GOAL_DEFAULT_MAX_ROUNDS = 12;
export const GOAL_MAX_STALL_ROUNDS = 3;
export const GOAL_MAX_CONSECUTIVE_LOOP_BREAKERS = 2;
export const GOAL_MAX_HISTORY_ROUNDS = 40;
export const GOAL_MAX_TOUCHED_FILES = 100;
export const GOAL_MIN_STEPS_PER_ROUND = 4;
export const GOAL_MAX_CONFIGURABLE_STEPS = 120;
export const GOAL_MIN_ROUND_TIMEOUT_MS = 60_000;
export const GOAL_MAX_ROUND_TIMEOUT_MS = 120 * 60_000;

export const GOAL_COMPLETE_SENTINEL = "<!-- GOAL_COMPLETE -->";
export const GOAL_CANCELLED_SENTINEL = "<!-- GOAL_CANCELLED -->";

export type GoalAction = "start" | "status" | "pause" | "resume" | "cancel";

export type GoalStatus =
  | "active"
  | "paused"
  | "completed"
  | "cancelled"
  | "blocked"
  | "failed"
  | "max_rounds_reached";

export type GoalVerificationStatus =
  | "pending"
  | "passed"
  | "failed"
  | "skipped"
  | "unavailable";

export interface GoalOptions {
  /** Maximum autonomous continuation rounds (`null` = unlimited). */
  maxRounds: number | null;
  /** Maximum agent steps per round segment. */
  stepsPerRound: number;
  /** Wall-clock timeout budget per round segment (ms). */
  roundWallClockMs: number;
  /** When false, behaves as a single-round bounded `/goal` turn. */
  autoContinue: boolean;
}

export interface GoalRoundRecord {
  round: number;
  startedAt: string;
  finishedAt: string;
  steps: number;
  toolCalls: number;
  verificationStatus: GoalVerificationStatus;
  sentinel: "complete" | "cancelled" | "none";
  decision: GoalRoundDecisionAction;
  reason: string;
  summary: string;
}

export interface PersistedGoalState {
  schemaVersion: number;
  goalId: string;
  conversationId: string;
  workspaceCwd?: string;
  objective: string;
  status: GoalStatus;
  round: number;
  maxRounds: number | null;
  stepsPerRound: number;
  roundWallClockMs: number;
  autoContinue: boolean;
  totalSteps: number;
  totalToolCalls: number;
  totalRoundsCompleted: number;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  lastProgressSummary: string;
  lastVerificationStatus: GoalVerificationStatus;
  lastCheckpointId: string | null;
  lastContinuationReason: string | null;
  lastOutcomeSignature: string;
  stallCount: number;
  consecutiveLoopBreakers: number;
  history: GoalRoundRecord[];
  touchedFiles: string[];
  limitations: string[];
}

export interface ParsedGoalCommand {
  invoked: boolean;
  action: GoalAction;
  objective: string;
  rawMessage: string;
  options: GoalOptions;
  hasExplicitFlags: boolean;
}

export interface GoalRoundEvaluationInput {
  state: Pick<
    PersistedGoalState,
    | "round"
    | "maxRounds"
    | "autoContinue"
    | "stallCount"
    | "consecutiveLoopBreakers"
    | "lastOutcomeSignature"
  >;
  aborted: boolean;
  outputText: string;
  stepsExecuted: number;
  toolCallsExecuted: number;
  hadFileEdits: boolean;
  canUseLocalFs: boolean;
  verificationStatus: GoalVerificationStatus;
  exitedByLimit: boolean;
  exitedByLoopBreaker: boolean;
  emittedInteractiveAskUser: boolean;
  emittedInteractivePlan: boolean;
  hasUnrecoveredTestFailure: boolean;
  fatalErrorMessage?: string | null;
}

export type GoalRoundDecisionAction =
  | "complete"
  | "continue"
  | "pause"
  | "cancel"
  | "blocked"
  | "failed"
  | "max_rounds_reached";

export interface GoalRoundEvaluation {
  action: GoalRoundDecisionAction;
  nextStatus: GoalStatus;
  sentinel: "complete" | "cancelled" | "none";
  reason: string;
  auditPromptReason: string;
  nextStallCount: number;
  nextLoopBreakerCount: number;
  outcomeSignature: string;
}

const GOAL_PREFIX_RE = /^\s*\/goal\b(?:\s+([\s\S]*))?$/i;

export function getDefaultGoalOptions(): GoalOptions {
  return {
    maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
    stepsPerRound: GOAL_MAX_STEPS,
    roundWallClockMs: GOAL_MAX_WALL_CLOCK_MS,
    autoContinue: true,
  };
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function parseLeadingFlags(rest: string): {
  options: GoalOptions;
  remaining: string;
  hasExplicitFlags: boolean;
} {
  const options = getDefaultGoalOptions();
  let remaining = rest.trimStart();
  let hasExplicitFlags = false;

  while (remaining.startsWith("--")) {
    const tokenMatch = /^(--[^\s]+)(?:\s+([\s\S]*))?$/.exec(remaining);
    if (!tokenMatch) break;
    const token = tokenMatch[1]!;
    const after = (tokenMatch[2] ?? "").trimStart();

    if (/^--unlimited$/i.test(token) || /^--infinite$/i.test(token)) {
      options.maxRounds = null;
      hasExplicitFlags = true;
      remaining = after;
      continue;
    }
    if (/^--no-auto-continue$/i.test(token) || /^--single-round$/i.test(token)) {
      options.autoContinue = false;
      options.maxRounds = 1;
      hasExplicitFlags = true;
      remaining = after;
      continue;
    }
    const maxRoundsMatch = /^--max-rounds=(\d+)$/i.exec(token);
    if (maxRoundsMatch) {
      const n = Number(maxRoundsMatch[1]);
      options.maxRounds = n === 0 ? null : clampInt(n, 1, 500);
      hasExplicitFlags = true;
      remaining = after;
      continue;
    }
    const stepsMatch = /^--steps=(\d+)$/i.exec(token);
    if (stepsMatch) {
      options.stepsPerRound = clampInt(
        Number(stepsMatch[1]),
        GOAL_MIN_STEPS_PER_ROUND,
        GOAL_MAX_CONFIGURABLE_STEPS
      );
      hasExplicitFlags = true;
      remaining = after;
      continue;
    }
    const timeoutMatch = /^--timeout=(\d+)(m|min|s)?$/i.exec(token);
    if (timeoutMatch) {
      const raw = Number(timeoutMatch[1]);
      const unit = (timeoutMatch[2] ?? "m").toLowerCase();
      const ms = unit === "s" ? raw * 1000 : raw * 60_000;
      options.roundWallClockMs = clampInt(ms, GOAL_MIN_ROUND_TIMEOUT_MS, GOAL_MAX_ROUND_TIMEOUT_MS);
      hasExplicitFlags = true;
      remaining = after;
      continue;
    }
    break;
  }

  return { options, remaining: remaining.trim(), hasExplicitFlags };
}

export function parseGoalCommand(message: string): ParsedGoalCommand {
  const rawMessage = message ?? "";
  const match = GOAL_PREFIX_RE.exec(rawMessage);
  if (!match) {
    return {
      invoked: false,
      action: "start",
      objective: rawMessage.trim(),
      rawMessage,
      options: getDefaultGoalOptions(),
      hasExplicitFlags: false,
    };
  }

  const afterPrefix = (match[1] ?? "").trim();
  const { options, remaining, hasExplicitFlags } = parseLeadingFlags(afterPrefix);
  const subLower = remaining.toLowerCase();

  if (subLower === "status" || subLower === "info") {
    return {
      invoked: true,
      action: "status",
      objective: "",
      rawMessage,
      options,
      hasExplicitFlags,
    };
  }
  if (subLower === "pause" || subLower === "stop") {
    return {
      invoked: true,
      action: "pause",
      objective: "",
      rawMessage,
      options,
      hasExplicitFlags,
    };
  }
  if (subLower === "cancel" || subLower === "abort" || subLower === "clear") {
    return {
      invoked: true,
      action: "cancel",
      objective: "",
      rawMessage,
      options,
      hasExplicitFlags,
    };
  }
  if (subLower === "resume" || subLower === "continue") {
    return {
      invoked: true,
      action: "resume",
      objective: "",
      rawMessage,
      options,
      hasExplicitFlags,
    };
  }

  return {
    invoked: true,
    action: "start",
    objective: remaining,
    rawMessage,
    options,
    hasExplicitFlags,
  };
}

export function buildGoalExecutionContract(
  objective: string,
  options?: Partial<Pick<GoalOptions, "stepsPerRound" | "maxRounds" | "autoContinue">> & {
    round?: number;
  }
): string {
  const stepsPerRound = options?.stepsPerRound ?? GOAL_MAX_STEPS;
  const maxRounds = options?.maxRounds === undefined ? GOAL_DEFAULT_MAX_ROUNDS : options.maxRounds;
  const round = options?.round ?? 1;
  const roundsLabel = maxRounds === null ? "unlimited" : String(maxRounds);
  const goalLine = objective
    ? `OBJECTIVE: ${objective.slice(0, 800)}`
    : "OBJECTIVE: Complete the user's request end-to-end across all required steps.";
  const autoNote =
    options?.autoContinue === false
      ? "- Single-round mode is active; summarize remaining work honestly if anything is unfinished."
      : `- Persistent multi-round mode is active (round ${round}/${roundsLabel}). If you finish a segment without emitting ${GOAL_COMPLETE_SENTINEL}, the host will automatically re-prompt you to audit and continue.`;

  return [
    "",
    `<goal_execution_contract max_steps="${stepsPerRound}" round="${round}" max_rounds="${roundsLabel}">`,
    goalLine,
    "- Work autonomously end-to-end until the objective is completely implemented, verified, and free of regressions.",
    "- Write at most 2-3 files per step and confirm every write_file/edit_file succeeds before referencing or claiming files exist.",
    "- Never pause mid-task to ask for routine confirmation; use checkpoints and self-recover from errors.",
    autoNote,
    "- Stop immediately if the user cancels or if an irreversible/destructive action requires explicit approval.",
    `- Only conclude with ${GOAL_COMPLETE_SENTINEL} once actual tool verification passes; if the user explicitly asked to stop/cancel this goal, emit ${GOAL_CANCELLED_SENTINEL}.`,
    "- Disclose any remaining limits honestly.",
    "</goal_execution_contract>",
  ].join("\n");
}

export function hasGoalCompletionSentinel(text: string): boolean {
  return (text ?? "").includes(GOAL_COMPLETE_SENTINEL);
}

export function hasGoalCancellationSentinel(text: string): boolean {
  return (text ?? "").includes(GOAL_CANCELLED_SENTINEL);
}

export function stripGoalSentinels(text: string): string {
  return (text ?? "")
    .replaceAll(GOAL_COMPLETE_SENTINEL, "")
    .replaceAll(GOAL_CANCELLED_SENTINEL, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function computeGoalOutcomeSignature(text: string, toolCallsExecuted: number): string {
  const normalized = stripGoalSentinels(text)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  return `${toolCallsExecuted > 0 ? "tools" : "notools"}:${normalized}`;
}

export function evaluateGoalRoundOutcome(input: GoalRoundEvaluationInput): GoalRoundEvaluation {
  const {
    state,
    aborted,
    outputText,
    toolCallsExecuted,
    hadFileEdits,
    canUseLocalFs,
    verificationStatus,
    exitedByLimit,
    exitedByLoopBreaker,
    emittedInteractiveAskUser,
    emittedInteractivePlan,
    hasUnrecoveredTestFailure,
    fatalErrorMessage,
  } = input;

  const hasComplete = hasGoalCompletionSentinel(outputText);
  const hasCancelled = hasGoalCancellationSentinel(outputText);
  const sentinel: "complete" | "cancelled" | "none" = hasCancelled
    ? "cancelled"
    : hasComplete
      ? "complete"
      : "none";
  const outcomeSignature = computeGoalOutcomeSignature(outputText, toolCallsExecuted);

  if (aborted) {
    return {
      action: "pause",
      nextStatus: "paused",
      sentinel,
      reason: "Stopped by user.",
      auditPromptReason: "",
      nextStallCount: state.stallCount,
      nextLoopBreakerCount: state.consecutiveLoopBreakers,
      outcomeSignature,
    };
  }

  if (fatalErrorMessage) {
    return {
      action: "failed",
      nextStatus: "failed",
      sentinel,
      reason: fatalErrorMessage.slice(0, 240),
      auditPromptReason: "",
      nextStallCount: state.stallCount,
      nextLoopBreakerCount: state.consecutiveLoopBreakers,
      outcomeSignature,
    };
  }

  if (hasCancelled) {
    return {
      action: "cancel",
      nextStatus: "cancelled",
      sentinel: "cancelled",
      reason: "Goal cancelled via sentinel.",
      auditPromptReason: "",
      nextStallCount: 0,
      nextLoopBreakerCount: 0,
      outcomeSignature,
    };
  }

  if (emittedInteractiveAskUser || emittedInteractivePlan) {
    return {
      action: "pause",
      nextStatus: "paused",
      sentinel,
      reason: emittedInteractivePlan
        ? "Waiting for plan approval before continuing."
        : "Waiting for user answer before continuing.",
      auditPromptReason: "",
      nextStallCount: 0,
      nextLoopBreakerCount: 0,
      outcomeSignature,
    };
  }

  const nextLoopBreakerCount = exitedByLoopBreaker ? state.consecutiveLoopBreakers + 1 : 0;
  const madeNoProgress = toolCallsExecuted === 0 && !hadFileEdits && !hasComplete;
  const repeatedSignature =
    madeNoProgress &&
    state.lastOutcomeSignature.length > 0 &&
    outcomeSignature === state.lastOutcomeSignature;
  const nextStallCount = madeNoProgress
    ? repeatedSignature
      ? state.stallCount + 1
      : Math.max(1, state.stallCount + 1)
    : 0;

  // Verification gate: reject premature GOAL_COMPLETE when edited local code still fails verification.
  const verificationBlocksCompletion =
    canUseLocalFs &&
    hadFileEdits &&
    (verificationStatus === "failed" || hasUnrecoveredTestFailure);

  if (hasComplete && !verificationBlocksCompletion) {
    return {
      action: "complete",
      nextStatus: "completed",
      sentinel: "complete",
      reason:
        verificationStatus === "passed"
          ? "Goal completed and verified."
          : "Goal completed.",
      auditPromptReason: "",
      nextStallCount: 0,
      nextLoopBreakerCount: 0,
      outcomeSignature,
    };
  }

  if (!state.autoContinue) {
    return {
      action: "pause",
      nextStatus: "paused",
      sentinel,
      reason: verificationBlocksCompletion
        ? "Single-round limit reached with failing verification."
        : "Single-round goal segment ended before completion sentinel.",
      auditPromptReason: "",
      nextStallCount,
      nextLoopBreakerCount,
      outcomeSignature,
    };
  }

  if (nextLoopBreakerCount >= GOAL_MAX_CONSECUTIVE_LOOP_BREAKERS) {
    return {
      action: "blocked",
      nextStatus: "blocked",
      sentinel,
      reason: "Paused after repeated loop-breaker escalations. Review and resume when ready.",
      auditPromptReason: "",
      nextStallCount,
      nextLoopBreakerCount,
      outcomeSignature,
    };
  }

  if (nextStallCount >= GOAL_MAX_STALL_ROUNDS) {
    return {
      action: "blocked",
      nextStatus: "blocked",
      sentinel,
      reason: `Paused after ${nextStallCount} consecutive rounds with no tool progress and no completion sentinel.`,
      auditPromptReason: "",
      nextStallCount,
      nextLoopBreakerCount,
      outcomeSignature,
    };
  }

  if (state.maxRounds !== null && state.round >= state.maxRounds) {
    return {
      action: "max_rounds_reached",
      nextStatus: "max_rounds_reached",
      sentinel,
      reason: `Reached configured limit of ${state.maxRounds} round(s) before completion.`,
      auditPromptReason: "",
      nextStallCount,
      nextLoopBreakerCount,
      outcomeSignature,
    };
  }

  let reason = "Completion sentinel not emitted yet; continuing autonomously.";
  let auditPromptReason =
    `Your previous round ended without ${GOAL_COMPLETE_SENTINEL}. Audit what is actually done on disk, complete every remaining requirement, verify with tools, and only emit ${GOAL_COMPLETE_SENTINEL} once everything passes.`;

  if (verificationBlocksCompletion) {
    reason = "Verification failed after edits; continuing to fix and re-verify.";
    auditPromptReason =
      `You emitted completion or paused while project verification is still FAILING. Do NOT emit ${GOAL_COMPLETE_SENTINEL} yet. Inspect the exact failing errors, fix the root cause with edit_file, and re-run run_verification until it passes.`;
  } else if (exitedByLimit) {
    reason = "Round step/time budget reached; checkpointed and continuing next round.";
    auditPromptReason =
      `The previous round reached its segment step/time cap and was checkpointed cleanly. Do NOT repeat completed work. Inspect current workspace progress, execute the next remaining steps in small verified batches (<=3 files/step), verify, and conclude with ${GOAL_COMPLETE_SENTINEL} only when fully done.`;
  } else if (exitedByLoopBreaker) {
    reason = "Loop breaker triggered; resetting approach for next round.";
    auditPromptReason =
      "The previous round hit a repeated blocked-tool loop. Change strategy immediately — inspect the real error or file state first, avoid repeating the blocked call, and make concrete verified progress.";
  }

  return {
    action: "continue",
    nextStatus: "active",
    sentinel,
    reason,
    auditPromptReason,
    nextStallCount,
    nextLoopBreakerCount,
    outcomeSignature,
  };
}

export function buildGoalContinuationPrompt(
  state: PersistedGoalState,
  auditReason: string,
  targetRound?: number
): string {
  const roundNum = targetRound ?? state.round;
  const maxLabel = state.maxRounds === null ? "unlimited" : String(state.maxRounds);
  const recentFiles = state.touchedFiles.slice(-12);
  const lines = [
    `<goal_continuation_audit round="${roundNum}" max_rounds="${maxLabel}" total_steps="${state.totalSteps}" total_tools="${state.totalToolCalls}" verification="${state.lastVerificationStatus}">`,
    `OBJECTIVE: ${state.objective.slice(0, 800)}`,
    `AUDIT: ${auditReason}`,
  ];
  if (recentFiles.length > 0) {
    lines.push(`TOUCHED FILES (${state.touchedFiles.length}): ${recentFiles.join(", ")}`);
  }
  if (state.lastCheckpointId) {
    lines.push(`LATEST CHECKPOINT: ${state.lastCheckpointId}`);
  }
  lines.push(
    `- Continue directly from current disk/tool state; do NOT restart finished work.`,
    `- Keep batches small (<=3 files/step) and confirm tool success.`,
    `- Only emit ${GOAL_COMPLETE_SENTINEL} once the objective is truly complete and verified.`,
    `- If the user explicitly asked to stop or cancel, emit ${GOAL_CANCELLED_SENTINEL}.`,
    "</goal_continuation_audit>"
  );
  return lines.join("\n");
}

export function formatGoalRoundLabel(
  state: Pick<PersistedGoalState, "round" | "maxRounds">
): string {
  return `Round ${state.round}/${state.maxRounds === null ? "∞" : state.maxRounds}`;
}

export function formatGoalStatusMarkdown(state: PersistedGoalState): string {
  const statusLabelMap: Record<GoalStatus, string> = {
    active: "Active",
    paused: "Paused",
    completed: "Completed",
    cancelled: "Cancelled",
    blocked: "Blocked",
    failed: "Failed",
    max_rounds_reached: "Max rounds reached",
  };
  const lines = [
    `**Goal Status:** ${statusLabelMap[state.status]} (${formatGoalRoundLabel(state)})`,
    `- **Objective:** ${state.objective || "(unspecified)"}`,
    `- **Progress:** ${state.totalSteps} step(s) · ${state.totalToolCalls} tool call(s) · ${state.totalRoundsCompleted} round(s) completed`,
    `- **Verification:** ${state.lastVerificationStatus}`,
  ];
  if (state.touchedFiles.length > 0) {
    lines.push(
      `- **Touched files (${state.touchedFiles.length}):** ${state.touchedFiles.slice(-10).join(", ")}`
    );
  }
  if (state.lastContinuationReason) {
    lines.push(`- **Note:** ${state.lastContinuationReason}`);
  }
  if (state.status === "paused" || state.status === "blocked" || state.status === "max_rounds_reached") {
    lines.push("", "Run `/goal resume` to continue from this checkpoint, or `/goal cancel` to abort.");
  }
  return lines.join("\n");
}
