import type { useConversationsState } from "./use-conversations-state";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { usePromptQueueRunner } from "./use-prompt-queue-runner";

interface StopChatStreamOptions {
  conversation: Pick<ReturnType<typeof useConversationsState>, "activeConversationIdRef">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "cancelAutoRetryCountdown" | "activeDraftKeyRef" | "abortByConvRef" | "setStreamsByConv" | "setActiveDraftKey">;
  queue: Pick<ReturnType<typeof usePromptQueueRunner>, "userStoppedByConvRef" | "immediateNextByConvRef">;
}

export function useStopChatStream({
  conversation,
  stream,
  queue,
}: StopChatStreamOptions) {
  const { activeConversationIdRef } = conversation;
  const { cancelAutoRetryCountdown, activeDraftKeyRef, abortByConvRef, setStreamsByConv, setActiveDraftKey } = stream;
  const { userStoppedByConvRef, immediateNextByConvRef } = queue;

  const handleStopStreaming = () => {
    cancelAutoRetryCountdown();
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const alreadyStopped = Boolean(userStoppedByConvRef.current.get(targetKey));
    userStoppedByConvRef.current.set(targetKey, true);
    immediateNextByConvRef.current.delete(targetKey);
    const ctrl = abortByConvRef.current.get(targetKey);
    if (ctrl) {
      if (!alreadyStopped) {
        setStreamsByConv((prev) => {
          const cur = prev[targetKey];
          if (!cur) return prev;
          return {
            ...prev,
            [targetKey]: { ...cur, stopping: true, status: "Stopping..." },
          };
        });
      }
      ctrl.abort();
      return;
    }
    setStreamsByConv((prev) => {
      if (!(targetKey in prev)) return prev;
      const next = { ...prev };
      delete next[targetKey];
      return next;
    });
    if (activeDraftKeyRef.current === targetKey) {
      activeDraftKeyRef.current = null;
      setActiveDraftKey(null);
    }
  };

  return {
    handleStopStreaming,
  };
}
