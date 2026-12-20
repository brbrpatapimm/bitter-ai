import type { ChatAttachment } from "@/lib/types";
import * as React from "react";
import { toast } from "sonner";
import { clearPromptQueueState, createEmptyPromptQueueState, editPromptQueueItem, enqueuePromptItem, popPromptQueueItemById, removePromptQueueItem, reorderPromptQueueItems, restorePromptQueueOnStartup, resumePromptQueue, type PromptQueueItem, type PromptQueueState, evaluateTurnOutcome, transitionQueueOnTurnEnd, type TurnCompletionOutcome } from "@/lib/prompt-queue";

import type { SendChatMessage } from "./shell-types";

export const EMPTY_PROMPT_QUEUE: PromptQueueState = createEmptyPromptQueueState();
const QUEUE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CompletedQueueTurn {
  runId?: number;
  streamKey: string;
  resolvedConvId: string | null;
  targetWorkspaceId: string;
  streamErrored: boolean;
  streamErrorDetail: string | null;
  doneReceived: boolean;
  serverTurnOutcome: TurnCompletionOutcome | null;
}

function resolveQueueTurnOutcome(turn: CompletedQueueTurn, stopped: boolean) {
  if (stopped) return evaluateTurnOutcome({ aborted: true });
  if (turn.streamErrored) {
    return evaluateTurnOutcome({
      errored: true,
      errorDetail: turn.streamErrorDetail,
      rateLimited: turn.serverTurnOutcome?.rateLimited,
    });
  }
  if (turn.serverTurnOutcome) return turn.serverTurnOutcome;
  if (!turn.doneReceived) {
    return evaluateTurnOutcome({ errored: true, errorDetail: "Previous turn ended unexpectedly." });
  }
  return evaluateTurnOutcome({});
}

interface PromptQueueRunnerOptions {
  activeConversationId: string | null;
  activeConversationIdRef: React.RefObject<string | null>;
  activeDraftKeyRef: React.RefObject<string | null>;
  currentStreamKey: string | null;
  abortByConvRef: React.RefObject<Map<string, AbortController>>;
  isDesktop: boolean;
  handleSendMessage: SendChatMessage;
}

export function usePromptQueueRunner({
  activeConversationId,
  activeConversationIdRef,
  activeDraftKeyRef,
  currentStreamKey,
  abortByConvRef,
  isDesktop,
  handleSendMessage,
}: PromptQueueRunnerOptions) {
  const [queueByConv, setQueueByConv] = React.useState<Record<string, PromptQueueState>>({});
  const queueByConvRef = React.useRef<Record<string, PromptQueueState>>({});
  const recoveredQueueConvsRef = React.useRef<Set<string>>(new Set());
  const immediateNextByConvRef = React.useRef<Map<string, PromptQueueItem>>(new Map());
  const userStoppedByConvRef = React.useRef<Map<string, boolean>>(new Map());
  const handledRunIdsRef = React.useRef<Set<number>>(new Set());

  React.useEffect(() => {
    queueByConvRef.current = queueByConv;
  }, [queueByConv]);

  const setConvQueueState = React.useCallback(
    (key: string, updater: (cur: PromptQueueState) => PromptQueueState) => {
      setQueueByConv((prev) => {
        const cur = prev[key] ?? EMPTY_PROMPT_QUEUE;
        const nextState = updater(cur);
        const nextMap = { ...prev, [key]: nextState };
        queueByConvRef.current = nextMap;
        return nextMap;
      });
    },
    []
  );

  const activePromptQueue = currentStreamKey
    ? (queueByConv[currentStreamKey] ?? EMPTY_PROMPT_QUEUE)
    : EMPTY_PROMPT_QUEUE;

  const syncQueueToServer = React.useCallback(
    (payload: Record<string, unknown>) => {
      const convId = typeof payload.conversationId === "string" ? payload.conversationId : "";
      if (!isDesktop || !QUEUE_UUID_RE.test(convId)) return;
      void fetch("/api/prompt-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => { });
    },
    [isDesktop]
  );

  // Restore persisted SQLite prompt queue on app boot / conversation load (always starts paused)
  React.useEffect(() => {
    if (!isDesktop || !activeConversationId || !QUEUE_UUID_RE.test(activeConversationId)) return;
    if (recoveredQueueConvsRef.current.has(activeConversationId)) return;
    recoveredQueueConvsRef.current.add(activeConversationId);

    const convId = activeConversationId;
    let cancelled = false;
    fetch(`/api/prompt-queue?conversationId=${encodeURIComponent(convId)}&recover=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { ok?: boolean; items?: PromptQueueItem[] } | null) => {
        if (cancelled || !data?.ok || !Array.isArray(data.items) || data.items.length === 0) {
          return;
        }
        const restored = restorePromptQueueOnStartup(data.items);
        setConvQueueState(convId, (cur) => (cur.items.length > 0 ? cur : restored));
      })
      .catch(() => { });

    return () => {
      cancelled = true;
    };
  }, [activeConversationId, isDesktop, setConvQueueState]);

  const enqueueForConversation = (conversationId: string, prompt: string, attachments?: ChatAttachment[]) => {
    const current = queueByConvRef.current[conversationId] ?? EMPTY_PROMPT_QUEUE;
    const id = `pq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const result = enqueuePromptItem(current, {
      id,
      conversationId,
      prompt,
      attachments: attachments?.length ? attachments : undefined,
    });
    if (!result.ok) {
      toast.warning(result.error);
      return false;
    }
    setConvQueueState(conversationId, () => result.state);
    syncQueueToServer({ action: "enqueue", conversationId, id: result.item.id, prompt: result.item.prompt });
    return true;
  };

  const onTurnFinished = (turn: CompletedQueueTurn, send: SendChatMessage) => {
    if (typeof turn.runId === "number") {
      if (handledRunIdsRef.current.has(turn.runId)) return;
      handledRunIdsRef.current.add(turn.runId);
      if (handledRunIdsRef.current.size > 128) {
        const oldest = handledRunIdsRef.current.values().next().value;
        if (typeof oldest === "number") handledRunIdsRef.current.delete(oldest);
      }
    }
    const { streamKey, resolvedConvId, targetWorkspaceId } = turn;
    const dispatch = (item: PromptQueueItem, delay: number) => {
      if (resolvedConvId) {
        syncQueueToServer({ action: "status", conversationId: resolvedConvId, id: item.id, status: "sending" });
      }
      window.setTimeout(() => {
        void send(item.prompt, item.attachments ?? [], {
          conversationIdOverride: resolvedConvId,
          workspaceIdOverride: targetWorkspaceId,
          fromQueue: true,
          queueItemId: item.id,
        });
      }, delay);
    };

    const immediate = immediateNextByConvRef.current.get(streamKey);
    if (immediate) {
      immediateNextByConvRef.current.delete(streamKey);
      dispatch(immediate, 0);
      return;
    }

    const stopped = Boolean(userStoppedByConvRef.current.get(streamKey));
    userStoppedByConvRef.current.delete(streamKey);
    const current = queueByConvRef.current[streamKey] ?? EMPTY_PROMPT_QUEUE;
    if (!current.items.length) return;
    const outcome = resolveQueueTurnOutcome(turn, stopped);
    const transition = transitionQueueOnTurnEnd(current, outcome);
    setConvQueueState(streamKey, () => transition.state);
    if (transition.dispatchItem) dispatch(transition.dispatchItem, 120);
  };

  const handleAddQueuedPrompt = (text: string): boolean => {
    const clean = text.trim();
    if (!clean) return false;
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return false;
    return enqueueForConversation(targetKey, clean);
  };

  const handleEditQueuedMessage = (id: string, nextPrompt: string) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const res = editPromptQueueItem(curState, id, nextPrompt);
    if (!res.ok) {
      toast.warning(res.error);
      return;
    }
    setConvQueueState(targetKey, () => res.state);
    syncQueueToServer({
      action: "edit",
      conversationId: targetKey,
      id,
      prompt: nextPrompt.trim(),
    });
  };

  const handleRemoveQueuedMessage = (id: string) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    setConvQueueState(targetKey, (cur) => removePromptQueueItem(cur, id));
    syncQueueToServer({
      action: "remove",
      conversationId: targetKey,
      id,
    });
  };

  const handleReorderQueuedMessages = (fromIndex: number, toIndex: number) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const nextState = reorderPromptQueueItems(curState, fromIndex, toIndex);
    setConvQueueState(targetKey, () => nextState);
    syncQueueToServer({
      action: "reorder",
      conversationId: targetKey,
      orderedIds: nextState.items.map((item) => item.id),
    });
  };

  const handleClearQueuedMessages = () => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    setConvQueueState(targetKey, () => clearPromptQueueState());
    syncQueueToServer({
      action: "clear",
      conversationId: targetKey,
    });
  };

  const handleResumeQueuedMessages = () => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const isBusy = abortByConvRef.current.has(targetKey);
    const { state: nextState, dispatchItem } = resumePromptQueue(curState, isBusy);
    setConvQueueState(targetKey, () => nextState);
    if (dispatchItem) {
      syncQueueToServer({
        action: "status",
        conversationId: targetKey,
        id: dispatchItem.id,
        status: "sending",
      });
      void handleSendMessage(dispatchItem.prompt, dispatchItem.attachments ?? [], {
        conversationIdOverride: targetKey.startsWith("__draft__:") ? null : targetKey,
        fromQueue: true,
        queueItemId: dispatchItem.id,
      });
    }
  };

  const handleSendQueuedImmediately = (id: string) => {
    const targetKey = activeConversationIdRef.current ?? activeDraftKeyRef.current;
    if (!targetKey) return;
    const curState = queueByConvRef.current[targetKey] ?? EMPTY_PROMPT_QUEUE;
    const { state: nextState, item: target } = popPromptQueueItemById(curState, id);
    if (!target) return;

    setConvQueueState(targetKey, () => nextState);

    const activeCtrl = abortByConvRef.current.get(targetKey);
    if (activeCtrl) {
      immediateNextByConvRef.current.set(targetKey, target);
      userStoppedByConvRef.current.set(targetKey, false);
      activeCtrl.abort();
    } else {
      syncQueueToServer({
        action: "status",
        conversationId: targetKey,
        id: target.id,
        status: "sending",
      });
      void handleSendMessage(target.prompt, target.attachments ?? [], {
        conversationIdOverride: targetKey.startsWith("__draft__:") ? null : targetKey,
        fromQueue: true,
        queueItemId: target.id,
      });
    }
  };

  return {
    enqueueForConversation,
    onTurnFinished,
    activePromptQueue,
    setQueueByConv,
    queueByConvRef,
    setConvQueueState,
    syncQueueToServer,
    immediateNextByConvRef,
    userStoppedByConvRef,
    handleAddQueuedPrompt,
    handleEditQueuedMessage,
    handleRemoveQueuedMessage,
    handleReorderQueuedMessages,
    handleClearQueuedMessages,
    handleResumeQueuedMessages,
    handleSendQueuedImmediately,
  };
}
