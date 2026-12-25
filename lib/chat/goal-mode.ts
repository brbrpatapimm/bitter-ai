/**
 * Client-safe barrel for the autonomous `/goal` engine.
 */

export {
  GOAL_CANCELLED_SENTINEL,
  GOAL_COMPLETE_SENTINEL,
  GOAL_DEFAULT_MAX_ROUNDS,
  GOAL_MAX_CONFIGURABLE_STEPS,
  GOAL_MAX_CONSECUTIVE_LOOP_BREAKERS,
  GOAL_MAX_HISTORY_ROUNDS,
  GOAL_MAX_ROUND_TIMEOUT_MS,
  GOAL_MAX_STALL_ROUNDS,
  GOAL_MAX_STEPS,
  GOAL_MAX_TOUCHED_FILES,
  GOAL_MAX_WALL_CLOCK_MS,
  GOAL_MIN_ROUND_TIMEOUT_MS,
  GOAL_MIN_STEPS_PER_ROUND,
  GOAL_SCHEMA_VERSION,
  type GoalAction,
  type GoalOptions,
  type GoalRoundDecisionAction,
  type GoalRoundEvaluation,
  type GoalRoundEvaluationInput,
  type GoalRoundRecord,
  type GoalStatus,
  type GoalVerificationStatus,
  type ParsedGoalCommand,
  type PersistedGoalState,
} from "./goal-types";

export {
  buildGoalContinuationPrompt,
  buildGoalExecutionContract,
  formatGoalRoundLabel,
  formatGoalStatusMarkdown,
  getDefaultGoalOptions,
  hasGoalCancellationSentinel,
  hasGoalCompletionSentinel,
  parseGoalCommand,
  stripGoalSentinels,
} from "./goal-parser";

export {
  computeGoalOutcomeSignature,
  evaluateGoalRoundOutcome,
} from "./goal-evaluator";
