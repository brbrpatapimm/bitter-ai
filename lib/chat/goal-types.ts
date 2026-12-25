/**
 * Shared client-safe constants and types for the autonomous `/goal` engine.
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

export type GoalRoundDecisionAction =
  | "complete"
  | "continue"
  | "pause"
  | "cancel"
  | "blocked"
  | "failed"
  | "max_rounds_reached";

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
