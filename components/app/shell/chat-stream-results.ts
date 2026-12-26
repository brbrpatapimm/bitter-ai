import { toast } from "sonner";
import { invokeTauri, isTauriDesktop } from "@/lib/tauri";
import { type TurnCompletionOutcome } from "@/lib/prompt-queue";
import type { MessageData } from "@/lib/types";
import type { PersistedGoalState } from "@/lib/chat/goal-mode";

import type { ChatStreamEffects, StreamRun, StreamEventHandler } from "./chat-stream-context";
import { summarizePreview } from "./chat-stream-preview";

function isTerminalBlocked(effects: ChatStreamEffects, run: StreamRun): boolean {
  return (
    run.terminalLocked ||
    run.controller.signal.aborted ||
    Boolean(effects.queue.userStoppedByConvRef.current.get(run.streamKey))
  );
}

export function createResultEvents(effects: ChatStreamEffects, run: StreamRun): Record<string, StreamEventHandler> {
  const { runId, fgSessionKey, tempUserMsg, isViewingThisStream } = run;
  const { activeConversationIdRef, setConversations, setMessages } = effects.conversation;
  const { setChatError, setFallbackFrom, setStreamsByConv, setActiveModelUsed, setLatestStreamedMsgId, setGoalStateForConv } = effects.stream;
  const { setBgSessions } = effects.background;
  return {
    partial_saved(payload) {
      run.flushPendingDelta();
      const targetMsgConvId =
        (typeof payload.conversationId === "string" ? payload.conversationId : null) ||
        run.resolvedConvId;
      if (targetMsgConvId && payload.goalState && typeof payload.goalState === "object") {
        setGoalStateForConv(targetMsgConvId, payload.goalState as PersistedGoalState);
      }
      const isStillViewingThisConv =
        Boolean(targetMsgConvId) && activeConversationIdRef.current === targetMsgConvId;
      if (payload.message) {
        const partialMsg = payload.message as MessageData;
        // Clear live streaming entry in the same React tick so partialMsg & streamingText never render twice
        setStreamsByConv((prev) => {
          const cur = prev[run.streamKey];
          if (!cur || cur.runId !== runId) return prev;
          const next = { ...prev };
          delete next[run.streamKey];
          return next;
        });
        if (isStillViewingThisConv) {
          setLatestStreamedMsgId(partialMsg.id);
          setMessages((prev) =>
            prev.some((m) => m.id === partialMsg.id) ? prev : [...prev, partialMsg]
          );
        }
        if (targetMsgConvId) {
          const snippet = summarizePreview(partialMsg.content || "");
          setConversations((prev) =>
            prev.map((c) =>
              c.id === targetMsgConvId
                ? {
                  ...c,
                  updated_at: new Date().toISOString(),
                  last_message_preview: snippet || c.last_message_preview,
                }
                : c
            )
          );
        }
      }
    },
    error(payload) {
      if (isTerminalBlocked(effects, run)) return;
      run.terminalLocked = true;
      run.streamErrored = true;
      if (payload.turnOutcome && typeof payload.turnOutcome === "object") {
        run.serverTurnOutcome = payload.turnOutcome as TurnCompletionOutcome;
      }
      const partialSaved = Boolean(payload.partialSaved);
      const errMsg =
        typeof payload.message === "string" && payload.message
          ? payload.message
          : "Error calling model";
      run.streamErrorDetail = errMsg;
      setStreamsByConv((prev) => {
        const cur = prev[run.streamKey];
        const byResolved = run.resolvedConvId ? prev[run.resolvedConvId] : undefined;
        const shouldClearKey = cur && cur.runId === runId;
        const shouldClearResolved =
          run.resolvedConvId &&
          run.resolvedConvId !== run.streamKey &&
          byResolved &&
          byResolved.runId === runId;
        if (!shouldClearKey && !shouldClearResolved) return prev;
        const next = { ...prev };
        if (shouldClearKey) delete next[run.streamKey];
        if (shouldClearResolved && run.resolvedConvId) delete next[run.resolvedConvId];
        return next;
      });
      if (isViewingThisStream()) {
        if (partialSaved) {
          toast.warning("Interrupted — partial progress was saved.");
          setChatError(`${errMsg} (Partial progress saved — click Switch to Auto & Continue to resume.)`);
        } else {
          setChatError(errMsg);
        }
      }
      setBgSessions((prev) =>
        prev.map((s) =>
          s.key === fgSessionKey
            ? {
              ...s,
              status: "error",
              error: errMsg,
              latestStep: null,
              finishedAt: Date.now(),
              updatedAt: Date.now(),
            }
            : s
        )
      );
      if (run.hadDesktopControlTool && isTauriDesktop()) {
        void invokeTauri("focus_main_window").catch(() => { });
      }
    },
    done(payload) {
      if (isTerminalBlocked(effects, run)) return;
      run.terminalLocked = true;
      run.doneReceived = true;
      if (payload.turnOutcome && typeof payload.turnOutcome === "object") {
        run.serverTurnOutcome = payload.turnOutcome as TurnCompletionOutcome;
      }
      run.flushPendingDelta();
      if (run.hadDesktopControlTool && isTauriDesktop()) {
        void invokeTauri("focus_main_window").catch(() => { });
      }
      const targetMsgConvId =
        (typeof payload.conversationId === "string" ? payload.conversationId : null) ||
        run.resolvedConvId;
      if (targetMsgConvId && payload.goalState && typeof payload.goalState === "object") {
        setGoalStateForConv(targetMsgConvId, payload.goalState as PersistedGoalState);
      }
      const isStillViewingThisConv =
        Boolean(targetMsgConvId) && activeConversationIdRef.current === targetMsgConvId;

      // Flush any pending 32ms delta chunk before handoff so live revealed length stays 100% synced
      run.flushPendingDelta();

      // Clear live stream entry immediately when final message commits to prevent duplicate rendering
      setStreamsByConv((prev) => {
        const cur = prev[run.streamKey];
        if (!cur || cur.runId !== runId) return prev;
        const next = { ...prev };
        delete next[run.streamKey];
        return next;
      });

      if (isStillViewingThisConv) {
        if (typeof payload.modelUsed === "string" && payload.modelUsed) {
          setActiveModelUsed(payload.modelUsed);
        }
        if (typeof payload.fallbackFrom === "string" && payload.fallbackFrom) {
          setFallbackFrom(payload.fallbackFrom);
        }
      }
      if (payload.message) {
        const finalMsg = payload.message as MessageData;
        if (isStillViewingThisConv) {
          setLatestStreamedMsgId(finalMsg.id);
          const userMessageId = typeof payload.userMessageId === "string"
            ? payload.userMessageId
            : null;
          setMessages((prev) => {
            let reconciled = prev;
            if (userMessageId && prev.some((m) => m.id === tempUserMsg.id)) {
              reconciled = prev.some((m) => m.id === userMessageId)
                ? prev.filter((m) => m.id !== tempUserMsg.id)
                : prev.map((m) => m.id === tempUserMsg.id
                  ? { ...m, id: userMessageId, conversation_id: finalMsg.conversation_id }
                  : m);
            }
            return reconciled.some((m) => m.id === finalMsg.id)
              ? reconciled
              : [...reconciled, finalMsg];
          });
        }
        if (targetMsgConvId) {
          const snippet = summarizePreview(finalMsg.content || "");
          setConversations((prev) =>
            prev.map((c) =>
              c.id === targetMsgConvId
                ? {
                  ...c,
                  updated_at: new Date().toISOString(),
                  last_message_preview: snippet || c.last_message_preview,
                }
                : c
            )
          );
        }
      }
    },
  };
}
