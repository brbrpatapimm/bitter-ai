import { randomUUID } from "crypto";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { ensureTurnCheckpoint } from "@/lib/checkpoints";
import { setQueuedPromptStatusInDb } from "@/lib/prompt-queue-store";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface PrepareQueueTurnInput {
  fromQueue: PreparedChatTurn["fromQueue"];
  queueItemId: PreparedChatTurn["queueItemId"];
  activeConversationId: PreparedChatTurn["activeConversationId"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  checkpointOwner: PreparedChatTurn["checkpointOwner"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  message: PreparedChatTurn["message"];
}

export async function prepareQueueTurn({
  fromQueue,
  queueItemId,
  activeConversationId,
  canUseLocalFs,
  checkpointOwner,
  toolTurn,
  message,
}: PrepareQueueTurnInput) {
  const turnCheckpointId = fromQueue
    ? `cp_q_${Date.now()}_${randomUUID().slice(0, 6)}`
    : `cp_${Date.now()}_${randomUUID().slice(0, 6)}`;
  if (fromQueue && queueItemId && activeConversationId && isLocalDesktopRuntime()) {
    try {
      setQueuedPromptStatusInDb(activeConversationId, queueItemId, "sending");
    } catch {
      // Non-fatal queue status sync
    }
  }
  if (fromQueue && canUseLocalFs) {
    try {
      await ensureTurnCheckpoint({
        checkpointId: turnCheckpointId,
        owner: checkpointOwner,
        cwd: toolTurn.currentLocalCwd,
        label: `Queued prompt: ${(message || "attachment").slice(0, 64)}`,
      });
    } catch {
      // Non-fatal checkpoint pre-allocation
    }
  }

  return { turnCheckpointId };
}
