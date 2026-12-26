import "server-only";

import { randomUUID } from "node:crypto";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import {
  formatGoalStatusMarkdown,
  type GoalAction,
  type GoalOptions,
  type PersistedGoalState,
} from "@/lib/chat/goal-mode";
import {
  cancelGoal,
  createGoalState,
  pauseGoal,
  readGoalState,
  reconcileGoalAfterRestart,
  resumeGoal,
} from "@/lib/chat/goal-store";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

async function emitAndPersistGoalControlReply(params: {
  prepared: PreparedChatTurn;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  text: string;
  goalState: PersistedGoalState | null;
}) {
  const { prepared, send, turnProgress, text, goalState } = params;
  const { auth, activeConversationId, canUseLocalFs, localCwd } = prepared;

  if (goalState) {
    send("goal_state", { goal: goalState });
  }
  send("delta", { text });

  if (turnProgress.pendingUserInsert) {
    await turnProgress.pendingUserInsert;
    turnProgress.pendingUserInsert = null;
  }

  let savedMsg: import("@/lib/chat/turn-progress").TurnRunProgress["savedMsg"] = null;
  const { data, error } = await auth.db
    .from("messages")
    .insert({
      conversation_id: activeConversationId,
      role: "assistant",
      content: text,
      tool_calls: null,
      model_used: "goal-controller",
    })
    .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
    .single();
  if (!error && data) {
    savedMsg = data;
    turnProgress.savedMsg = data;
  }

  await auth.db
    .from("conversations")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", activeConversationId);

  if (activeConversationId) {
    recordLocalSessionMessage({
      conversationId: activeConversationId,
      workspaceCwd: canUseLocalFs ? localCwd : undefined,
      message: {
        id: savedMsg?.id,
        role: "assistant",
        content: text,
        modelUsed: "goal-controller",
        createdAt: savedMsg?.created_at,
      },
    });
  }

  send("done", {
    conversationId: activeConversationId,
    userMessageId: prepared.getPersistedUserMessageId(),
    modelUsed: "goal-controller",
    fallbackFrom: null,
    goalState,
    message: savedMsg ?? {
      id: `local_${randomUUID()}`,
      conversation_id: activeConversationId,
      role: "assistant",
      content: text,
      tool_calls: null,
      model_used: "goal-controller",
      created_at: new Date().toISOString(),
    },
  });
}

/**
 * Handles zero-LLM `/goal status`, `/goal pause`, and `/goal cancel` commands immediately.
 * Also handles `/goal resume` when there is no paused/active goal to resume.
 */
export async function handleGoalControlCommand(params: {
  prepared: PreparedChatTurn;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
}): Promise<
  | { handled: true }
  | { handled: false; activeGoal: PersistedGoalState | null }
> {
  const { prepared, send, turnProgress } = params;
  const action: GoalAction = prepared.goalAction ?? "start";
  const convId = prepared.activeConversationId;

  if (!prepared.isGoalMode) {
    return { handled: false, activeGoal: null };
  }

  if (action === "status") {
    const state = convId ? reconcileGoalAfterRestart(convId) : null;
    const text = state
      ? formatGoalStatusMarkdown(state)
      : "No `/goal` run is recorded for this conversation. Start one with `/goal <objective>`.";
    await emitAndPersistGoalControlReply({ prepared, send, turnProgress, text, goalState: state });
    return { handled: true };
  }

  if (action === "pause") {
    const existing = convId ? readGoalState(convId) : null;
    if (!existing) {
      await emitAndPersistGoalControlReply({
        prepared,
        send,
        turnProgress,
        text: "No active `/goal` run to pause in this conversation.",
        goalState: null,
      });
      return { handled: true };
    }
    if (existing.status === "completed" || existing.status === "cancelled") {
      await emitAndPersistGoalControlReply({
        prepared,
        send,
        turnProgress,
        text: `Goal is already **${existing.status}**.\n\n${formatGoalStatusMarkdown(existing)}`,
        goalState: existing,
      });
      return { handled: true };
    }
    const paused = pauseGoal(convId!, "Paused by user via /goal pause.");
    const text = paused
      ? `Goal paused.\n\n${formatGoalStatusMarkdown(paused)}`
      : "No active `/goal` run to pause in this conversation.";
    await emitAndPersistGoalControlReply({ prepared, send, turnProgress, text, goalState: paused });
    return { handled: true };
  }

  if (action === "cancel") {
    const existing = convId ? readGoalState(convId) : null;
    if (!existing) {
      await emitAndPersistGoalControlReply({
        prepared,
        send,
        turnProgress,
        text: "No `/goal` run to cancel in this conversation.",
        goalState: null,
      });
      return { handled: true };
    }
    if (existing.status === "completed") {
      await emitAndPersistGoalControlReply({
        prepared,
        send,
        turnProgress,
        text: `Goal is already **completed**.\n\n${formatGoalStatusMarkdown(existing)}`,
        goalState: existing,
      });
      return { handled: true };
    }
    const cancelled = cancelGoal(convId!, "Cancelled by user via /goal cancel.");
    const text = cancelled
      ? `Goal cancelled.\n\n${formatGoalStatusMarkdown(cancelled)}`
      : "No `/goal` run to cancel in this conversation.";
    await emitAndPersistGoalControlReply({ prepared, send, turnProgress, text, goalState: cancelled });
    return { handled: true };
  }

  if (action === "resume") {
    const existing = convId ? readGoalState(convId) : null;
    if (
      !existing ||
      existing.status === "completed" ||
      existing.status === "cancelled"
    ) {
      const text = existing
        ? `Previous goal is already **${existing.status}**. Start a new one with \`/goal <objective>\`.`
        : "No paused `/goal` run found in this conversation. Start one with `/goal <objective>`.";
      await emitAndPersistGoalControlReply({ prepared, send, turnProgress, text, goalState: existing });
      return { handled: true };
    }
    const resumed = resumeGoal(
      convId!,
      prepared.goalHasExplicitFlags ? prepared.goalOptions : undefined
    );
    return { handled: false, activeGoal: resumed };
  }

  // `action === "start"`
  if (!convId) {
    return { handled: false, activeGoal: null };
  }

  const options: GoalOptions = prepared.goalOptions ?? {
    maxRounds: 12,
    stepsPerRound: 24,
    roundWallClockMs: 20 * 60_000,
    autoContinue: true,
  };

  // Bare `/goal` with no objective resumes an existing non-terminal goal if one exists.
  if (!prepared.goalObjective?.trim()) {
    const existing = readGoalState(convId);
    if (
      existing &&
      (existing.status === "paused" ||
        existing.status === "blocked" ||
        existing.status === "max_rounds_reached" ||
        existing.status === "active")
    ) {
      const resumed = resumeGoal(
        convId,
        prepared.goalHasExplicitFlags ? options : undefined
      );
      return { handled: false, activeGoal: resumed };
    }
  }

  const created = createGoalState({
    conversationId: convId,
    objective: prepared.goalObjective || prepared.message,
    workspaceCwd: prepared.canUseLocalFs ? prepared.localCwd : undefined,
    options,
  });
  return { handled: false, activeGoal: created };
}
