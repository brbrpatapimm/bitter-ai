import { randomUUID } from "crypto";
import { compactToolItemsForDb } from "@/lib/model-failover";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import { resolveRedirectUrlsInMarkdown } from "@/lib/web-tools";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { evaluateTurnOutcome, type TurnCompletionOutcome } from "@/lib/prompt-queue";
import { setQueuedPromptStatusInDb } from "@/lib/prompt-queue-store";
import {
  buildTurnOutcomeItem,
  reconcileFinalReplyWithOutcome,
} from "@/lib/chat/turn-outcome/decision";
import { buildPersistedTurnOutcome } from "@/lib/chat/turn-outcome/persist-helper";
import { applyIncomingSessionEvent, readSessionRecoverySnapshot } from "@/lib/chat/session-recovery";
import type { AgentToolItem, TurnOutcomeItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface PersistFinalReplyInput {
  request?: Request;
  message?: PreparedChatTurn["message"];
  isPlanMode?: PreparedChatTurn["isPlanMode"];
  turnMode?: PreparedChatTurn["turnMode"];
  traceRecorder?: import("@/lib/chat/turn-state").TurnTraceRecorder;
  persistPartialOnInterrupt?: (reason: string, outcome?: TurnCompletionOutcome) => Promise<unknown>;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  agentPrefs: PreparedChatTurn["agentPrefs"];
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  auth: PreparedChatTurn["auth"];
  activeConversationId: PreparedChatTurn["activeConversationId"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  turnCheckpointId: string;
  fromQueue: PreparedChatTurn["fromQueue"];
  queueItemId: PreparedChatTurn["queueItemId"];
  getPersistedUserMessageId: PreparedChatTurn["getPersistedUserMessageId"];
  goalState?: import("@/lib/chat/goal-mode").PersistedGoalState | null;
}

async function saveAssistantRow(params: {
  auth: PreparedChatTurn["auth"];
  activeConversationId: PreparedChatTurn["activeConversationId"];
  finalContentText: string;
  collectedToolItems: AgentToolItem[];
  outcomeItem: TurnOutcomeItem;
  modelUsed: string;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
}) {
  const { auth, activeConversationId, finalContentText, collectedToolItems, outcomeItem, modelUsed, turnProgress } = params;
  const attempts: Array<AgentToolItem[] | null> =
    collectedToolItems.length > 0
      ? [
        compactToolItemsForDb(collectedToolItems, { maxTotalChars: 420_000 }),
        compactToolItemsForDb(collectedToolItems, { maxTotalChars: 120_000, ultraSlim: true }),
        [outcomeItem],
      ]
      : [null];

  if (turnProgress.pendingUserInsert) {
    await turnProgress.pendingUserInsert;
    turnProgress.pendingUserInsert = null;
  }
  for (const candidateTools of attempts) {
    const { data, error } = await auth.db
      .from("messages")
      .insert({
        conversation_id: activeConversationId,
        role: "assistant",
        content: finalContentText,
        tool_calls: candidateTools && candidateTools.length > 0 ? candidateTools : null,
        model_used: modelUsed,
      })
      .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
      .single();
    if (!error && data) {
      turnProgress.savedMsg = data;
      break;
    }
  }
}

function syncLocalAndQueueAfterPersist(params: {
  activeConversationId: PreparedChatTurn["activeConversationId"];
  canUseLocalFs: boolean;
  currentLocalCwd: string;
  finalContentText: string;
  modelUsed: string;
  collectedToolItems: AgentToolItem[];
  savedMsg: import("@/lib/chat/turn-progress").TurnRunProgress["savedMsg"];
  fromQueue: PreparedChatTurn["fromQueue"];
  queueItemId: PreparedChatTurn["queueItemId"];
}): void {
  const {
    activeConversationId, canUseLocalFs, currentLocalCwd, finalContentText,
    modelUsed, collectedToolItems, savedMsg, fromQueue, queueItemId,
  } = params;
  if (activeConversationId) {
    recordLocalSessionMessage({
      conversationId: activeConversationId,
      workspaceCwd: canUseLocalFs ? currentLocalCwd : undefined,
      message: {
        id: savedMsg?.id,
        role: "assistant",
        content: finalContentText,
        modelUsed,
        toolCalls: collectedToolItems,
        createdAt: savedMsg?.created_at,
      },
    });
  }
  if (fromQueue && queueItemId && activeConversationId && isLocalDesktopRuntime()) {
    try {
      setQueuedPromptStatusInDb(activeConversationId, queueItemId, "sent");
    } catch {
      // Non-fatal queue status sync
    }
  }
}

function evaluatePersistGuards(
  collectedToolItems: AgentToolItem[],
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState,
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress
) {
  const hasAwaitingApproval = collectedToolItems.some(
    (i) =>
      (i.kind === "ask_user" && !i.id.startsWith("ask_auto_")) ||
      i.kind === "plan_approval" ||
      (i.kind === "write_file" && i.status === "pending") ||
      (i.kind === "run_command" && i.status === "pending")
  );
  const hasSubstantiveFinalAnswer = toolTurn.assistantText.trim().length > 0;
  const effectiveLoopBreakerTriggered =
    turnProgress.exitedByLoopBreaker || (toolTurn.unrecoveredLoopBreaker && !hasSubstantiveFinalAnswer);
  const effectiveStuckDetected =
    (turnProgress.exitedByLimit && !turnProgress.exitedByLoopBreaker && !toolTurn.hadFileEdits) ||
    toolTurn.unrecoveredTestStuckDetector ||
    (toolTurn.unrecoveredStuckDetector && !hasSubstantiveFinalAnswer);
  return { hasAwaitingApproval, effectiveLoopBreakerTriggered, effectiveStuckDetected };
}

export async function persistFinalReply(
  input: PersistFinalReplyInput
): Promise<{ finalContentText: string; turnOutcome: TurnCompletionOutcome }> {
  const {
    request, message, isPlanMode, turnMode, traceRecorder, persistPartialOnInterrupt,
    toolTurn, agentPrefs, send, collectedToolItems, turnProgress, auth,
    activeConversationId, canUseLocalFs, turnCheckpointId, fromQueue, queueItemId,
    getPersistedUserMessageId, goalState,
  } = input;

  if (request?.signal.aborted) {
    const cancelledOutcome = evaluateTurnOutcome({ aborted: true, checkpointId: turnCheckpointId });
    if (persistPartialOnInterrupt) await persistPartialOnInterrupt("Stopped by user.", cancelledOutcome);
    return { finalContentText: toolTurn.assistantText.trim(), turnOutcome: cancelledOutcome };
  }

  if (!toolTurn.turnEmittedInteractivePlan && toolTurn.assistantText.trim() && !agentPrefs.localOnlyPrivacyMode) {
    const resolvedText = await resolveRedirectUrlsInMarkdown(toolTurn.assistantText);
    if (resolvedText !== toolTurn.assistantText) {
      toolTurn.assistantText = resolvedText;
      send("replace_text", { text: toolTurn.assistantText });
    }
  }

  const guardOverrides = evaluatePersistGuards(collectedToolItems, toolTurn, turnProgress);
  const turnOutcome = buildPersistedTurnOutcome({
    aborted: false,
    message,
    isPlanMode,
    turnMode,
    traceTurnId: traceRecorder?.turnId,
    userMessageId: getPersistedUserMessageId() ?? null,
    turnCheckpointId,
    canUseLocalFs,
    toolTurn,
    turnProgress,
    collectedToolItems,
    guardOverrides,
  });

  const reconciled = reconcileFinalReplyWithOutcome(toolTurn.assistantText, turnOutcome);
  if (reconciled !== toolTurn.assistantText) {
    toolTurn.assistantText = reconciled;
    send("replace_text", { text: toolTurn.assistantText });
  }

  const outcomeItem = buildTurnOutcomeItem(`outcome_${turnCheckpointId}`, turnOutcome);
  collectedToolItems.splice(
    0,
    collectedToolItems.length,
    ...collectedToolItems.filter((i) => i.kind !== "turn_outcome"),
    outcomeItem
  );

  const finalContentText = toolTurn.assistantText.trim() || "Completed.";
  await saveAssistantRow({
    auth,
    activeConversationId,
    finalContentText,
    collectedToolItems,
    outcomeItem,
    modelUsed: toolTurn.modelUsed,
    turnProgress,
  });
  await auth.db
    .from("conversations")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", activeConversationId);

  syncLocalAndQueueAfterPersist({
    activeConversationId,
    canUseLocalFs,
    currentLocalCwd: toolTurn.currentLocalCwd,
    finalContentText,
    modelUsed: toolTurn.modelUsed,
    collectedToolItems,
    savedMsg: turnProgress.savedMsg,
    fromQueue,
    queueItemId,
  });

  if (activeConversationId) {
    try {
      const { snapshot } = readSessionRecoverySnapshot(activeConversationId);
      const baseSeq = snapshot.lastCommittedEventSeq + 1;
      if (turnCheckpointId) {
        applyIncomingSessionEvent({
          conversationId: activeConversationId,
          event: {
            id: `cp_${turnCheckpointId}`,
            seq: baseSeq,
            kind: "checkpoint_saved",
            checkpointId: turnCheckpointId,
          },
        });
      }
      applyIncomingSessionEvent({
        conversationId: activeConversationId,
        event: {
          id: turnProgress.savedMsg?.id ? `done_${turnProgress.savedMsg.id}` : `done_${Date.now()}`,
          seq: baseSeq + 1,
          kind: "turn_completed",
        },
      });
    } catch {
      // Non-fatal recovery snapshot update
    }
  }

  if (request?.signal.aborted) {
    return {
      finalContentText,
      turnOutcome: evaluateTurnOutcome({ aborted: true, checkpointId: turnCheckpointId }),
    };
  }

  const emittedFinalMessage = turnProgress.savedMsg ?? {
    id: `local_${randomUUID()}`,
    conversation_id: activeConversationId,
    role: "assistant",
    content: finalContentText,
    tool_calls: compactToolItemsForDb(collectedToolItems, { maxTotalChars: 120_000, ultraSlim: true }),
    model_used: toolTurn.modelUsed,
    created_at: new Date().toISOString(),
  };

  send("done", {
    conversationId: activeConversationId,
    userMessageId: getPersistedUserMessageId(),
    modelUsed: toolTurn.modelUsed,
    fallbackFrom: turnProgress.fallbackFrom,
    message: emittedFinalMessage,
    turnOutcome,
    ...(goalState ? { goalState } : {}),
  });

  return { finalContentText, turnOutcome };
}
