import {
  GOAL_CANCELLED_SENTINEL,
  GOAL_COMPLETE_SENTINEL,
  GOAL_DEFAULT_MAX_ROUNDS,
  GOAL_MAX_CONFIGURABLE_STEPS,
  GOAL_MAX_ROUND_TIMEOUT_MS,
  GOAL_MAX_STEPS,
  GOAL_MAX_WALL_CLOCK_MS,
  GOAL_MIN_ROUND_TIMEOUT_MS,
  GOAL_MIN_STEPS_PER_ROUND,
  type GoalAction,
  type GoalOptions,
  type GoalStatus,
  type ParsedGoalCommand,
  type PersistedGoalState,
} from "./goal-types";

const GOAL_PREFIX_RE = /^\s*\/goal\b(?:\s+([\s\S]*))?$/i;

const SUBCOMMAND_ACTIONS = new Map<string, GoalAction>([
  ["status", "status"],
  ["info", "status"],
  ["pause", "pause"],
  ["stop", "pause"],
  ["cancel", "cancel"],
  ["abort", "cancel"],
  ["clear", "cancel"],
  ["resume", "resume"],
  ["continue", "resume"],
]);

const STATUS_LABELS: Record<GoalStatus, string> = {
  active: "Active",
  paused: "Paused",
  completed: "Completed",
  cancelled: "Cancelled",
  blocked: "Blocked",
  failed: "Failed",
  max_rounds_reached: "Max rounds reached",
};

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

function applySingleGoalFlag(token: string, options: GoalOptions): boolean {
  if (/^--unlimited$/i.test(token) || /^--infinite$/i.test(token)) {
    options.maxRounds = null;
    return true;
  }
  if (/^--no-auto-continue$/i.test(token) || /^--single-round$/i.test(token)) {
    options.autoContinue = false;
    options.maxRounds = 1;
    return true;
  }
  const maxRoundsMatch = /^--max-rounds=(\d+)$/i.exec(token);
  if (maxRoundsMatch) {
    const n = Number(maxRoundsMatch[1]);
    options.maxRounds = n === 0 ? null : clampInt(n, 1, 500);
    return true;
  }
  const stepsMatch = /^--steps=(\d+)$/i.exec(token);
  if (stepsMatch) {
    options.stepsPerRound = clampInt(
      Number(stepsMatch[1]),
      GOAL_MIN_STEPS_PER_ROUND,
      GOAL_MAX_CONFIGURABLE_STEPS
    );
    return true;
  }
  const timeoutMatch = /^--timeout=(\d+)(m|min|s)?$/i.exec(token);
  if (timeoutMatch) {
    const raw = Number(timeoutMatch[1]);
    const unit = (timeoutMatch[2] ?? "m").toLowerCase();
    const ms = unit === "s" ? raw * 1000 : raw * 60_000;
    options.roundWallClockMs = clampInt(ms, GOAL_MIN_ROUND_TIMEOUT_MS, GOAL_MAX_ROUND_TIMEOUT_MS);
    return true;
  }
  return false;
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
    if (!tokenMatch || !applySingleGoalFlag(tokenMatch[1]!, options)) break;
    hasExplicitFlags = true;
    remaining = (tokenMatch[2] ?? "").trimStart();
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

  const { options, remaining, hasExplicitFlags } = parseLeadingFlags((match[1] ?? "").trim());
  const mappedAction = SUBCOMMAND_ACTIONS.get(remaining.toLowerCase());
  if (mappedAction) {
    return {
      invoked: true,
      action: mappedAction,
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
    "- Continue directly from current disk/tool state; do NOT restart finished work.",
    "- Keep batches small (<=3 files/step) and confirm tool success.",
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
  const lines = [
    `**Goal Status:** ${STATUS_LABELS[state.status]} (${formatGoalRoundLabel(state)})`,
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
