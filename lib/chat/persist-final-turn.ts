import { randomUUID } from "crypto";
import { compactToolItemsForDb } from "@/lib/model-failover";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import { resolveRedirectUrlsInMarkdown } from "@/lib/web-tools";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { evaluateTurnOutcome } from "@/lib/prompt-queue";
import { setQueuedPromptStatusInDb } from "@/lib/prompt-queue-store";
import type { AgentToolItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface PersistFinalReplyInput {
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
}

export async function persistFinalReply({
  toolTurn,
  agentPrefs,
  send,
  collectedToolItems,
  turnProgress,
  auth,
  activeConversationId,
  canUseLocalFs,
  turnCheckpointId,
  fromQueue,
  queueItemId,
  getPersistedUserMessageId,
}: PersistFinalReplyInput) {
  if (!toolTurn.turnEmittedInteractivePlan && toolTurn.assistantText.trim() && !agentPrefs.localOnlyPrivacyMode) {
    const resolvedText = await resolveRedirectUrlsInMarkdown(toolTurn.assistantText);
    if (resolvedText !== toolTurn.assistantText) {
      toolTurn.assistantText = resolvedText;
      send("replace_text", { text: toolTurn.assistantText });
    }
  }

  const fallbackContent =
    collectedToolItems.length > 0 ? "Langkah selesai dijalankan." : "";

  const finalContentText = toolTurn.assistantText.trim() || fallbackContent;
  const saveAssistantMessage = async () => {
    const persistFinalAttempts: Array<AgentToolItem[] | null> =
      collectedToolItems.length > 0
        ? [
          compactToolItemsForDb(collectedToolItems, { maxTotalChars: 420_000 }),
          compactToolItemsForDb(collectedToolItems, {
            maxTotalChars: 120_000,
            ultraSlim: true,
          }),
          null,
        ]
        : [null];

    if (turnProgress.pendingUserInsert) {
      await turnProgress.pendingUserInsert;
      turnProgress.pendingUserInsert = null;
    }
    for (const candidateTools of persistFinalAttempts) {
      const { data, error } = await auth.db
        .from("messages")
        .insert({
          conversation_id: activeConversationId,
          role: "assistant",
          content: finalContentText,
          tool_calls: candidateTools && candidateTools.length > 0 ? candidateTools : null,
          model_used: toolTurn.modelUsed,
        })
        .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
        .single();
      if (!error && data) {
        turnProgress.savedMsg = data;
        break;
      }
    }
  };
  await saveAssistantMessage();
  await auth.db
    .from("conversations")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", activeConversationId);

  if (activeConversationId) {
    recordLocalSessionMessage({
      conversationId: activeConversationId,
      workspaceCwd: canUseLocalFs ? toolTurn.currentLocalCwd : undefined,
      message: {
        id: turnProgress.savedMsg?.id,
        role: "assistant",
        content: finalContentText,
        modelUsed: toolTurn.modelUsed,
        toolCalls: collectedToolItems,
        createdAt: turnProgress.savedMsg?.created_at,
      },
    });
  }

  const emittedFinalMessage = turnProgress.savedMsg ?? {
    id: `local_${randomUUID()}`,
    conversation_id: activeConversationId,
    role: "assistant",
    content: finalContentText,
    tool_calls:
      collectedToolItems.length > 0
        ? compactToolItemsForDb(collectedToolItems, { maxTotalChars: 120_000, ultraSlim: true })
        : null,
    model_used: toolTurn.modelUsed,
    created_at: new Date().toISOString(),
  };

  const classifyTurnOutcome = () => {
    const hasAwaitingApproval = collectedToolItems.some(
      (i) =>
        (i.kind === "ask_user" && !i.id.startsWith("ask_auto_")) ||
        i.kind === "plan_approval" ||
        (i.kind === "write_file" && i.status === "pending") ||
        (i.kind === "run_command" && i.status === "pending")
    );
    // Mid-turn pacing/dedupe/read-loop nudges that the model obeyed to deliver a clean,
    // substantive final answer must NOT falsely pause the Prompt Queue.
    // Only hard termination (`exitedByLoopBreaker` / `exitedByLimit`), unresolved failing-test
    // stuck detection, or an empty reply after a guard trigger count as abnormal.
    const hasSubstantiveFinalAnswer = toolTurn.assistantText.trim().length > 0;
    const effectiveLoopBreakerTriggered =
      turnProgress.exitedByLoopBreaker || (toolTurn.unrecoveredLoopBreaker && !hasSubstantiveFinalAnswer);
    const effectiveStuckDetected =
      (turnProgress.exitedByLimit && !turnProgress.exitedByLoopBreaker) ||
      toolTurn.unrecoveredTestStuckDetector ||
      (toolTurn.unrecoveredStuckDetector && !hasSubstantiveFinalAnswer);
    const turnOutcome = {
      ...evaluateTurnOutcome({
        aborted: false,
        errored: false,
        awaitingApproval: hasAwaitingApproval,
        stuckDetected: effectiveStuckDetected,
        loopBreakerTriggered: effectiveLoopBreakerTriggered,
        verificationFailed: toolTurn.verification.status === "failed",
      }),
      checkpointId: turnCheckpointId,
    };
    return { turnOutcome };
  };
  const { turnOutcome } = classifyTurnOutcome();
  if (fromQueue && queueItemId && activeConversationId && isLocalDesktopRuntime()) {
    try {
      setQueuedPromptStatusInDb(activeConversationId, queueItemId, "sent");
    } catch {
      // Non-fatal queue status sync
    }
  }

  send("done", {
    conversationId: activeConversationId,
    userMessageId: getPersistedUserMessageId(),
    modelUsed: toolTurn.modelUsed,
    fallbackFrom: turnProgress.fallbackFrom,
    message: emittedFinalMessage,
    turnOutcome,
  });

  return { finalContentText };
}
