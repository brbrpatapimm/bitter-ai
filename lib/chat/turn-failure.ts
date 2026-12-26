import { isRateLimitOrRetryableError } from "@/lib/llm";
import { redactSecrets } from "@/lib/secret-mask";
import { persistTurnTrace } from "@/lib/chat/turn-state";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { evaluateTurnOutcome } from "@/lib/prompt-queue";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface HandleFailedChatTurnInput {
  request: Request;
  persistPartialOnInterrupt: ReturnType<typeof import("./persist-partial-turn").createPartialPersistence>["persistPartialOnInterrupt"];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  err: unknown;
  knownSecrets: PreparedChatTurn["knownSecrets"];
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  activeConversationId: PreparedChatTurn["activeConversationId"];
  agentPrefs: PreparedChatTurn["agentPrefs"];
  message: PreparedChatTurn["message"];
  isLocalMode: PreparedChatTurn["isLocalMode"];
  localCwd: PreparedChatTurn["localCwd"];
}

export function isInternalRuntimeError(err: unknown): boolean {
  if (
    !(
      err instanceof TypeError ||
      err instanceof ReferenceError ||
      err instanceof SyntaxError ||
      err instanceof RangeError
    )
  ) {
    return false;
  }
  const hasHttpStatus =
    typeof (err as { status?: unknown }).status === "number" &&
    Number.isFinite((err as { status?: number }).status);
  if (hasHttpStatus) return false;
  const msg = (err.message || "").toLowerCase();
  const isNetworkTypeError =
    msg.includes("fetch failed") ||
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network error") ||
    msg.includes("connection error");
  return !isNetworkTypeError;
}

export async function handleFailedChatTurn({
    request,
    persistPartialOnInterrupt,
    turnProgress,
    toolTurn,
    traceRecorder,
    err,
    knownSecrets,
    send,
    activeConversationId,
    agentPrefs,
    message,
    isLocalMode,
    localCwd,
   }: HandleFailedChatTurnInput) {
  if (request.signal.aborted) {
    const cancelOutcome = evaluateTurnOutcome({ aborted: true });
    await persistPartialOnInterrupt("Stopped by user.", cancelOutcome);
    try {
      if (turnProgress.fallbackFrom && turnProgress.fallbackFrom !== toolTurn.modelUsed) {
        traceRecorder.recordFailover(turnProgress.fallbackFrom, toolTurn.modelUsed, "runtime_failover");
      }
      const abortedTrace = traceRecorder.finalize({
        outcome: "aborted",
        assistantChars: toolTurn.assistantText.length,
        modelUsed: toolTurn.modelUsed,
        errorSummary: "Aborted by client/user",
      });
      persistTurnTrace(abortedTrace);
    } catch (traceErr) {
      reportSwallowedError("chat-trace", "persistAbortedTrace", traceErr);
    }
  } else {
    const info = isRateLimitOrRetryableError(err);
    const safeDetail = redactSecrets(info.message, knownSecrets);
    const internalRuntime = !info.rateLimited && isInternalRuntimeError(err);
    if (internalRuntime && err instanceof Error) {
      const safeStack = redactSecrets(err.stack || err.message, knownSecrets);
      console.error(`[chat] Internal runtime error: ${safeStack}`);
    }
    const modelLabel = (toolTurn.modelUsed || "").replace("::", " / ").trim();
    const shortMsg = info.rateLimited
      ? /switch model/i.test(safeDetail)
        ? safeDetail
        : modelLabel
          ? `Rate limited on ${modelLabel} by active gateway. Switch model or wait a moment.`
          : "Rate limited by active gateway. Switch model or wait a moment."
      : internalRuntime
        ? `Internal runtime error: ${safeDetail}`
        : `Gateway error: ${safeDetail}`;

    const interruptReason = info.rateLimited
      ? "Interrupted by rate limit."
      : internalRuntime
        ? "Interrupted by internal runtime error."
        : "Interrupted by gateway error.";
    const failOutcome = evaluateTurnOutcome({
      errored: true,
      errorDetail: shortMsg,
      rateLimited: info.rateLimited,
    });
    const savedPartial = await persistPartialOnInterrupt(interruptReason, failOutcome);
    const partialSaved = Boolean(savedPartial);

    if (savedPartial) {
      send("partial_saved", {
        conversationId: activeConversationId,
        modelUsed: toolTurn.modelUsed,
        fallbackFrom: turnProgress.fallbackFrom,
        message: savedPartial,
        turnOutcome: failOutcome,
      });
    }

    send("error", {
      message: shortMsg,
      rateLimited: info.rateLimited,
      partialSaved,
      turnOutcome: failOutcome,
    });

    try {
      if (turnProgress.fallbackFrom && turnProgress.fallbackFrom !== toolTurn.modelUsed) {
        traceRecorder.recordFailover(turnProgress.fallbackFrom, toolTurn.modelUsed, "runtime_failover");
      }
      const errTrace = traceRecorder.finalize({
        outcome: "error",
        assistantChars: toolTurn.assistantText.length,
        modelUsed: toolTurn.modelUsed,
        errorSummary: shortMsg.slice(0, 260),
      });
      persistTurnTrace(errTrace);
      if (agentPrefs.autoMemoryEnabled && message.trim()) {
        reflectAndLearnFromTurn(errTrace, {
          userMessage: message,
          assistantReply: toolTurn.assistantText,
          cwd: isLocalMode ? localCwd : undefined,
          autoMemoryEnabled: agentPrefs.autoMemoryEnabled,
        });
      }
    } catch (traceErr) {
      reportSwallowedError("chat-trace", "persistErrorTrace", traceErr);
    }
  }
}
