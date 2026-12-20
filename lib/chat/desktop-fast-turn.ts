import { randomUUID } from "crypto";
import { readMonitorSettings } from "@/lib/screen-monitor";
import { tryDirectDesktopFastPath } from "@/lib/app-automation";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { evaluateTurnOutcome } from "@/lib/prompt-queue";
import { buildTurnOutcomeItem } from "@/lib/chat/turn-outcome/decision";
import { setQueuedPromptStatusInDb } from "@/lib/prompt-queue-store";
import type { UserQuestionItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface TryDesktopFastTurnInput {
  controlDeviceAuthorized: PreparedChatTurn["controlDeviceAuthorized"];
  isDesktopControlTurn: PreparedChatTurn["isDesktopControlTurn"];
  controlCmd: PreparedChatTurn["controlCmd"];
  message: PreparedChatTurn["message"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  activeConversationId: PreparedChatTurn["activeConversationId"];
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  auth: PreparedChatTurn["auth"];
  fromQueue: PreparedChatTurn["fromQueue"];
  queueItemId: PreparedChatTurn["queueItemId"];
  getPersistedUserMessageId: PreparedChatTurn["getPersistedUserMessageId"];
}

export async function tryDesktopFastTurn({
  controlDeviceAuthorized,
  isDesktopControlTurn,
  controlCmd,
  message,
  toolTurn,
  send,
  activeConversationId,
  collectedToolItems,
  turnProgress,
  auth,
  fromQueue,
  queueItemId,
  getPersistedUserMessageId,
}: TryDesktopFastTurnInput) {
  if (
    controlDeviceAuthorized &&
    isDesktopControlTurn &&
    readMonitorSettings().allowAppControl !== false
  ) {
    const fastRes = await tryDirectDesktopFastPath(
      controlCmd.instruction || message
    );
    if (fastRes.matched && fastRes.reply) {
      toolTurn.modelUsed = "instant-fast-path";
      send("meta", {
        conversationId: activeConversationId,
        model: toolTurn.modelUsed,
      });

      // Auto-pop QuestionDock when 2+ WhatsApp contacts closely match!
      if (fastRes.ambiguousContacts && fastRes.ambiguousContacts.length >= 2) {
        const msgToSend = (fastRes.pendingMessageText || "").replace(/"/g, "'");
        const disambigItem: UserQuestionItem = {
          id: `ask_wa_${randomUUID().slice(0, 8)}`,
          kind: "ask_user",
          status: "pending",
          questions: [
            {
              question: `Pilih kontak WhatsApp untuk mengirim "${msgToSend}":`,
              options: [
                ...fastRes.ambiguousContacts.slice(0, 5).map((name, idx) =>
                  idx === 0
                    ? `Kirim "${msgToSend}" ke ${name} (Recommended)`
                    : `Kirim "${msgToSend}" ke ${name}`
                ),
                "Batal — jangan kirim",
              ],
              isMultiSelect: false,
            },
          ],
        };
        collectedToolItems.push(disambigItem);
        send("ask_user", disambigItem);
      }

      toolTurn.assistantText = fastRes.reply;
      send("delta", { text: toolTurn.assistantText });

      if (turnProgress.pendingUserInsert) {
        await turnProgress.pendingUserInsert;
        turnProgress.pendingUserInsert = null;
      }

      const fastOutcome = evaluateTurnOutcome({
        taskKind: "question",
        awaitingApproval: Boolean(
          fastRes.ambiguousContacts && fastRes.ambiguousContacts.length >= 2
        ),
      });
      collectedToolItems.push(buildTurnOutcomeItem(`outcome_fast_${randomUUID().slice(0, 8)}`, fastOutcome));

      const { data: savedFastMsg } = await auth.db
        .from("messages")
        .insert({
          conversation_id: activeConversationId,
          role: "assistant",
          content: toolTurn.assistantText,
          tool_calls: collectedToolItems.length > 0 ? collectedToolItems : null,
          model_used: toolTurn.modelUsed,
        })
        .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
        .single();

      await auth.db
        .from("conversations")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", activeConversationId);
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
        fallbackFrom: null,
        message: savedFastMsg,
        turnOutcome: fastOutcome,
      });
      return "return" as const;
    }
  }
}
