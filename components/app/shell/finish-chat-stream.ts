import type { ChatStreamEffects, StreamRun } from "./chat-stream-context";
import type { SendChatMessage } from "./shell-types";
import { summarizePreview } from "./chat-stream-preview";

export function finishChatStream(effects: ChatStreamEffects, run: StreamRun, handleSendMessage: SendChatMessage) {
  const { controller, runId, fgSessionKey } = run;
  const { activeConversationIdRef } = effects.conversation;
  const { activeDraftKeyRef, abortByConvRef, setActiveDraftKey, setStreamsByConv } = effects.stream;
  const { setBgSessions, bgControllersRef } = effects.background;
  const { refreshLiveModels } = effects.model;
  const wasStopped =
    controller.signal.aborted ||
    Boolean(effects.queue.userStoppedByConvRef.current.get(run.streamKey));
  if (wasStopped) {
    run.cancelPendingDelta();
  } else {
    run.flushPendingDelta();
  }
  bgControllersRef.current.delete(fgSessionKey);
  const currentCtrl = abortByConvRef.current.get(run.streamKey);
  const isOwnedByThisRun = currentCtrl === controller;
  const supersededByNewRun = Boolean(currentCtrl && currentCtrl !== controller);
  if (isOwnedByThisRun) {
    abortByConvRef.current.delete(run.streamKey);
  }
  setBgSessions((prev) =>
    prev.map((s) =>
      s.key === fgSessionKey && s.status === "running"
        ? {
          ...s,
          status: wasStopped ? "stopped" : run.streamErrored ? "error" : "completed",
          preview: summarizePreview(run.streamTextAccum) || s.preview,
          latestStep: null,
          finishedAt: Date.now(),
          updatedAt: Date.now(),
          unread: activeConversationIdRef.current !== s.conversationId,
        }
        : s
    )
  );

  setStreamsByConv((prev) => {
    const cur = prev[run.streamKey];
    if (!cur || cur.runId !== runId) return prev;
    const next = { ...prev };
    delete next[run.streamKey];
    return next;
  });
  if (activeDraftKeyRef.current === run.streamKey) {
    activeDraftKeyRef.current = null;
    setActiveDraftKey(null);
  }
  void refreshLiveModels();

  if (!supersededByNewRun) effects.queue.onTurnFinished(run, handleSendMessage);
}
