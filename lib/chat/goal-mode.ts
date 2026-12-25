/**
 * Autonomous `/goal` execution mode for Bitter AI.
 *
 * When a user invokes `/goal <objective>`, Bitter AI runs in a bounded,
 * checkpoint-safe autonomous loop (default cap: 24 steps / 20 minutes) with
 * mandatory verification, small verified write batches, zero premature pauses,
 * and immediate Stop compliance.
 */

export const GOAL_MAX_STEPS = 24;
export const GOAL_MAX_WALL_CLOCK_MS = 20 * 60_000;
export const GOAL_COMPLETE_SENTINEL = "<!-- GOAL_COMPLETE -->";
export const GOAL_CANCELLED_SENTINEL = "<!-- GOAL_CANCELLED -->";

export interface ParsedGoalCommand {
  invoked: boolean;
  objective: string;
  rawMessage: string;
}

const GOAL_PREFIX_RE = /^\s*\/goal\b(?:\s+([\s\S]*))?$/i;

export function parseGoalCommand(message: string): ParsedGoalCommand {
  const rawMessage = message ?? "";
  const match = GOAL_PREFIX_RE.exec(rawMessage);
  if (!match) {
    return { invoked: false, objective: rawMessage.trim(), rawMessage };
  }
  const objective = (match[1] ?? "").trim();
  return {
    invoked: true,
    objective,
    rawMessage,
  };
}

export function buildGoalExecutionContract(objective: string): string {
  const goalLine = objective
    ? `OBJECTIVE: ${objective.slice(0, 600)}`
    : "OBJECTIVE: Complete the user's request end-to-end across all required steps.";
  return [
    "",
    `<goal_execution_contract max_steps="${GOAL_MAX_STEPS}">`,
    goalLine,
    "- Work autonomously end-to-end until the objective is implemented, verified, and free of regressions.",
    "- Write at most 2-3 files per step and confirm every write_file/edit_file succeeds before referencing or claiming files exist.",
    "- Never pause mid-task to ask for routine confirmation; use checkpoints and self-recover from errors.",
    "- Stop immediately if the user cancels or if an irreversible/destructive action requires explicit approval.",
    `- Only conclude with ${GOAL_COMPLETE_SENTINEL} once actual tool verification passes; disclose any remaining limits honestly.`,
    "</goal_execution_contract>",
  ].join("\n");
}

export function hasGoalCompletionSentinel(text: string): boolean {
  return (text ?? "").includes(GOAL_COMPLETE_SENTINEL);
}

export function hasGoalCancellationSentinel(text: string): boolean {
  return (text ?? "").includes(GOAL_CANCELLED_SENTINEL);
}
