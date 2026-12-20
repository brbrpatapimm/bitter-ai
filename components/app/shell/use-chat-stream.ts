import { parseManualPlanSlash } from "@/lib/plan-mode";
import type { AgentExecutionMode, ChatAttachment, MessageData } from "@/lib/types";

import type { ChatStreamEffects, StreamRun } from "./chat-stream-context";
import type { SendChatMessage } from "./shell-types";
import { readChatEventStream } from "./read-chat-event-stream";
import { requestChatStream } from "./request-chat-stream";
import { finishChatStream } from "./finish-chat-stream";
import { createIdentityEvents } from "./chat-stream-identity";
import { createProgressEvents } from "./chat-stream-progress";
import { createToolEvents } from "./chat-stream-tools";
import { createResultEvents } from "./chat-stream-results";

interface ForegroundSessionInput {
  runId: number;
  currentConvId: string | null;
  targetWorkspaceId: string;
  cleanText: string;
  attachments: ChatAttachment[];
}

function startForegroundSession(effects: ChatStreamEffects, input: ForegroundSessionInput) {
  const { runId, currentConvId, targetWorkspaceId, cleanText, attachments } = input;
  const { setBgSessions } = effects.background;
  const { selectedModel } = effects.model;
  const { sortedWorkspaces } = effects.workspace;
  const fgSessionKey = `fg_${runId}`;
  const fgWorkspaceName =
    sortedWorkspaces.find((w) => w.id === targetWorkspaceId)?.name || "Workspace";
  const fgTitle = (cleanText || attachments[0]?.name || "Active session").slice(0, 60);
  setBgSessions((prev) => [
    {
      key: fgSessionKey,
      conversationId: currentConvId,
      workspaceId: targetWorkspaceId,
      workspaceName: fgWorkspaceName,
      title: fgTitle,
      prompt: cleanText,
      status: "running",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      modelUsed: selectedModel,
      latestStep: "Thinking...",
      preview: "",
    },
    ...prev.slice(0, 19),
  ]);
  return fgSessionKey;
}

function recordStreamFailure(effects: ChatStreamEffects, run: StreamRun, err: unknown) {
  const { fgSessionKey, isViewingThisStream } = run;
  const { setChatError } = effects.stream;
  const { setBgSessions } = effects.background;
  if (!(err instanceof DOMException && err.name === "AbortError")) {
    run.streamErrored = true;
    const msg = err instanceof Error ? err.message : "Connection lost";
    run.streamErrorDetail = msg;
    if (isViewingThisStream()) {
      setChatError(msg);
    }
    setBgSessions((prev) =>
      prev.map((s) =>
        s.key === fgSessionKey
          ? { ...s, status: "error", error: msg, finishedAt: Date.now(), updatedAt: Date.now() }
          : s
      )
    );
  } else {
    setBgSessions((prev) =>
      prev.map((s) =>
        s.key === fgSessionKey && s.status === "running"
          ? { ...s, status: "stopped", finishedAt: Date.now(), updatedAt: Date.now() }
          : s
      )
    );
  }
}

function appendUserMessage(effects: ChatStreamEffects, input: ForegroundSessionInput, isAutoRecovery: boolean) {
  const { currentConvId, runId, cleanText, attachments } = input;
  const { activeConversationIdRef, setMessages } = effects.conversation;
  const tempUserMsg: MessageData = {
    id: `local_${Date.now()}_${runId}`,
    conversation_id: currentConvId ?? "",
    role: "user",
    content: cleanText,
    tool_calls: null,
    model_used: null,
    created_at: new Date().toISOString(),
    attachments: attachments.length > 0 ? attachments : undefined,
  };
  if (!isAutoRecovery && activeConversationIdRef.current === currentConvId) {
    setMessages((prev) => {
      const last = prev[prev.length - 1];
      if (last?.role === "user" && last.content === cleanText) {
        return prev;
      }
      return [...prev, tempUserMsg];
    });
  }
  return tempUserMsg;
}

export function useChatStream(effects: ChatStreamEffects) {
  const { activeConversationIdRef } = effects.conversation;
  const { setActiveQuestion, setShowEditor } = effects.presentation;
  const { cancelAutoRetryCountdown, rateLimitAutoRetriedRef, activeDraftKeyRef, abortByConvRef, nextRunIdRef, setActiveDraftKey, lastPromptByConvRef, setChatError, setFallbackFrom, setStreamsByConv, updateConvStream } = effects.stream;
  const { enqueueForConversation, userStoppedByConvRef } = effects.queue;
  const { activeWorkspaceId } = effects.workspace;
  const { bgControllersRef } = effects.background;
  const { executionMode, setExecutionMode } = effects.model;

  const handleSendMessage: SendChatMessage = async (text, attachments = [], options = {}) => {
    const rawTrimmed = text.trim();
    const slashPlan = parseManualPlanSlash(rawTrimmed);
    const cleanText = slashPlan.isSlashPlan ? slashPlan.prompt : rawTrimmed;
    if (!cleanText && attachments.length === 0) return false;

    cancelAutoRetryCountdown();
    if (!options.isAutoRecovery) {
      rateLimitAutoRetriedRef.current = false;
    }

    const currentConvId =
      options.conversationIdOverride !== undefined
        ? options.conversationIdOverride
        : activeConversationIdRef.current;
    const targetWorkspaceId = options.workspaceIdOverride ?? activeWorkspaceId;

    // Only enqueue if THIS specific conversation already has an active stream;
    // other conversations continue running freely in parallel.
    const existingControllerKey = currentConvId ?? activeDraftKeyRef.current;
    if (existingControllerKey && abortByConvRef.current.has(existingControllerKey)) {
      return enqueueForConversation(existingControllerKey, cleanText, attachments);
    }

    const runId = ++nextRunIdRef.current;
    const streamKey = currentConvId ?? `__draft__:${runId}`;
    userStoppedByConvRef.current.set(streamKey, false);

    if (!currentConvId) {
      activeDraftKeyRef.current = streamKey;
      setActiveDraftKey(streamKey);
    }

    const isViewingThisStream = () => {
      if (run.resolvedConvId) return activeConversationIdRef.current === run.resolvedConvId;
      return activeConversationIdRef.current === null && activeDraftKeyRef.current === run.streamKey;
    };

    lastPromptByConvRef.current.set(streamKey, { text: cleanText, attachments });
    setChatError(null);
    setFallbackFrom(null);
    setActiveQuestion(null);
    if (
      options.conversationIdOverride === undefined ||
      options.conversationIdOverride === activeConversationIdRef.current
    ) {
      setShowEditor(true);
    }
    setStreamsByConv((prev) => ({
      ...prev,
      [streamKey]: {
        runId,
        text: "",
        status: null,
        stopping: false,
        tools: [],
        steps: [],
        plan: [],
        subagents: [],
      },
    }));

    const turn = { runId, currentConvId, targetWorkspaceId, cleanText, attachments };
    const fgSessionKey = startForegroundSession(effects, turn);

    const effectiveExecMode: AgentExecutionMode =
      options.executionModeOverride ??
      (slashPlan.isSlashPlan ? "plan" : executionMode);
    const skipAutoPlanForTurn = Boolean(options.skipAutoPlan);
    if (slashPlan.isSlashPlan && executionMode === "plan") {
      setExecutionMode("auto");
    }

    const tempUserMsg = appendUserMessage(effects, turn, Boolean(options.isAutoRecovery));

    const controller = new AbortController();
    abortByConvRef.current.set(streamKey, controller);
    bgControllersRef.current.set(fgSessionKey, controller);
    const run: StreamRun = {
      controller,
      runId,
      targetWorkspaceId,
      fgSessionKey,
      tempUserMsg,
      cleanText,
      attachments,
      options,
      isViewingThisStream,
      streamKey,
      pendingDeltaChunk: "",
      deltaFlushTimer: null,
      lastBgPreviewAt: 0,
      resolvedConvId: currentConvId,
      streamErrored: false,
      streamErrorDetail: null,
      doneReceived: false,
      terminalLocked: false,
      serverTurnOutcome: null,
      streamTextAccum: "",
      hadDesktopControlTool: false,
      flushPendingDelta() {
        if (run.deltaFlushTimer !== null) {
          window.clearTimeout(run.deltaFlushTimer);
          run.deltaFlushTimer = null;
        }
        if (run.controller.signal.aborted || run.terminalLocked) {
          run.pendingDeltaChunk = "";
          return;
        }
        if (!run.pendingDeltaChunk) return;
        const batch = run.pendingDeltaChunk;
        run.pendingDeltaChunk = "";
        updateConvStream(run.streamKey, (cur) => ({
          ...cur,
          status: batch ? null : cur.status,
          text: cur.text + batch,
        }));
      },
      cancelPendingDelta() {
        if (run.deltaFlushTimer !== null) {
          window.clearTimeout(run.deltaFlushTimer);
          run.deltaFlushTimer = null;
        }
        run.pendingDeltaChunk = "";
      },
    };
    controller.signal.addEventListener("abort", () => run.cancelPendingDelta(), { once: true });

    try {
      const body = await requestChatStream(effects, run, currentConvId, effectiveExecMode, skipAutoPlanForTurn);
      await readChatEventStream(body, {
        ...createIdentityEvents(effects, run),
        ...createProgressEvents(effects, run),
        ...createToolEvents(effects, run),
        ...createResultEvents(effects, run),
      });
    } catch (err) {
      recordStreamFailure(effects, run, err);
    } finally {
      finishChatStream(effects, run, handleSendMessage);
    }
    return true;
  };

  return handleSendMessage;
}
