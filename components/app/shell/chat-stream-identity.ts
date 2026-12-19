import type { ConversationData } from "@/lib/types";

import type { ChatStreamEffects, StreamRun, StreamEventHandler } from "./chat-stream-context";
import { EMPTY_PROMPT_QUEUE } from "./use-prompt-queue-runner";

function migrateDraftQueue(queue: ChatStreamEffects["queue"], oldKey: string, metaConvId: string) {
  const { queueByConvRef, syncQueueToServer, setQueueByConv } = queue;
  const oldQueueState = queueByConvRef.current[oldKey];
  if (oldQueueState && oldQueueState.items.length > 0) {
    const migratedItems = oldQueueState.items.map((item, idx) => ({
      ...item,
      conversationId: metaConvId,
      position: idx,
    }));
    setQueueByConv((prev) => {
      const next = { ...prev };
      delete next[oldKey];
      const existingTarget = next[metaConvId] ?? EMPTY_PROMPT_QUEUE;
      const combined = [...migratedItems, ...existingTarget.items].map((it, idx) => ({
        ...it,
        conversationId: metaConvId,
        position: idx,
      }));
      next[metaConvId] = {
        mode:
          oldQueueState.mode === "paused" || existingTarget.mode === "paused"
            ? "paused"
            : combined.length > 0
              ? "active"
              : "idle",
        pauseReason: oldQueueState.pauseReason ?? existingTarget.pauseReason,
        pauseDetail: oldQueueState.pauseDetail ?? existingTarget.pauseDetail,
        items: combined,
      };
      queueByConvRef.current = next;
      return next;
    });
    for (const item of migratedItems) {
      if (item.prompt) {
        syncQueueToServer({
          action: "enqueue",
          conversationId: metaConvId,
          id: item.id,
          prompt: item.prompt,
        });
      }
    }
  }
}

export function createIdentityEvents(effects: ChatStreamEffects, run: StreamRun): Record<string, StreamEventHandler> {
  const { controller, targetWorkspaceId, fgSessionKey, cleanText, attachments, options, isViewingThisStream } = run;
  const { activeConversationIdRef, setActiveConversationId, setConversations } = effects.conversation;
  const { activeDraftKeyRef, abortByConvRef, setActiveDraftKey, setFallbackFrom, setStreamsByConv, setActiveModelUsed } = effects.stream;
  const { userStoppedByConvRef, immediateNextByConvRef } = effects.queue;
  const { setBgSessions } = effects.background;
  const { selectedModel } = effects.model;
  return {
    meta(payload) {
      const metaConvId = typeof payload.conversationId === "string" ? payload.conversationId : null;
      if (metaConvId && !run.resolvedConvId) {
        const oldKey = run.streamKey;
        run.resolvedConvId = metaConvId;
        run.streamKey = metaConvId;

        abortByConvRef.current.delete(oldKey);
        abortByConvRef.current.set(metaConvId, controller);

        const prevStop = userStoppedByConvRef.current.get(oldKey);
        userStoppedByConvRef.current.delete(oldKey);
        if (prevStop !== undefined) {
          userStoppedByConvRef.current.set(metaConvId, prevStop);
        }

        const prevImmediate = immediateNextByConvRef.current.get(oldKey);
        immediateNextByConvRef.current.delete(oldKey);
        if (prevImmediate) {
          immediateNextByConvRef.current.set(metaConvId, prevImmediate);
        }

        setStreamsByConv((prev) => {
          const oldEntry = prev[oldKey];
          if (!oldEntry) return prev;
          const next = { ...prev };
          delete next[oldKey];
          next[metaConvId] = oldEntry;
          return next;
        });

        migrateDraftQueue(effects.queue, oldKey, metaConvId);

        if (activeConversationIdRef.current === null && activeDraftKeyRef.current === oldKey) {
          activeConversationIdRef.current = metaConvId;
          activeDraftKeyRef.current = null;
          setActiveDraftKey(null);
          setActiveConversationId(metaConvId);
        }

        const newConv: ConversationData = {
          id: metaConvId,
          workspace_id: targetWorkspaceId,
          title:
            (cleanText || attachments[0]?.name || "New conversation").slice(0, 48),
          model_preset: options?.modelPresetOverride ?? selectedModel,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          last_message_preview: null,
        };
        setConversations((prev) =>
          prev.some((c) => c.id === newConv.id) ? prev : [newConv, ...prev]
        );
        setBgSessions((prev) =>
          prev.map((s) =>
            s.key === fgSessionKey
              ? { ...s, conversationId: metaConvId, updatedAt: Date.now() }
              : s
          )
        );
      }
      if (typeof payload.model === "string" && payload.model) {
        const mName = payload.model;
        if (isViewingThisStream()) {
          setActiveModelUsed(mName);
        }
        setBgSessions((prev) =>
          prev.map((s) =>
            s.key === fgSessionKey
              ? { ...s, modelUsed: mName, updatedAt: Date.now() }
              : s
          )
        );
      }
      if (typeof payload.fallbackFrom === "string" && payload.fallbackFrom) {
        if (isViewingThisStream()) {
          setFallbackFrom(payload.fallbackFrom);
        }
      }
    },
  };
}
