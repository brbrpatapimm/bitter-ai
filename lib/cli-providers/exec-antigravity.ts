import "server-only";

import type OpenAI from "openai";
import { ACP_NATIVE_TOOL_REJECTED_MARKER } from "@/lib/stream-guard";
import {
  buildAcpRecoveryNotice,
  extractDeclaredToolNames,
  resolvePostPromptOutcome,
} from "./acp-attempt-helpers";
import {
  ensureAgyAcpDaemon,
  sendAcpNotification,
  sendAcpRpc,
  touchAgyDaemonIdleTimer,
} from "./acp-daemon";
import { finalizeAcpSession, openOrReuseAcpSession } from "./acp-session-open";
import { translateAcpNativeToolCall } from "./acp-tools";
import {
  makeContentChunk,
  makeFinishChunk,
  makeReasoningChunk,
  makeToolCallChunk,
} from "./stream-parsers";
import {
  QUOTA_TEXT_RE,
  type AcpRawToolCall,
  type AgyAcpAttemptOptions,
  type AgyAcpRunParams,
  type TranslatedAcpToolCall,
} from "./types";

interface AgyAcpAttemptParams extends Omit<AgyAcpRunParams, "sessionMeta"> {
  options?: AgyAcpAttemptOptions;
}

async function* streamAgyAcpAttempt(
  params: AgyAcpAttemptParams
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const { model, messages, tools, reasoningEffort, extraEnv, signal, options } = params;
  const meta = {
    id: `chatcmpl-antigravity-${Date.now()}`,
    created: Math.floor(Date.now() / 1000),
    model,
  };
  const st = await ensureAgyAcpDaemon(extraEnv);
  touchAgyDaemonIdleTimer();

  const prepared = await openOrReuseAcpSession({
    st,
    model,
    messages,
    tools,
    reasoningEffort,
    options,
  });
  const { sessionId, promptBlocks } = prepared;

  const queue: Array<{ kind: "content" | "thought"; text: string }> = [];
  const declaredToolNames = extractDeclaredToolNames(tools);
  const interceptedToolCalls: TranslatedAcpToolCall[] = [];
  const seenInterceptedIds = new Set<string>();
  let done = false;
  let promptErr: Error | null = null;
  let emittedAny = false;
  let nativePermissionRejected = false;
  let wake: (() => void) | null = null;

  const notify = () => {
    if (!wake) return;
    const fn = wake;
    wake = null;
    fn();
  };

  let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
  let timedOutByWatchdog = false;
  const armIdleWatchdog = (ms: number) => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    idleWatchdog = setTimeout(() => {
      if (done) return;
      timedOutByWatchdog = true;
      sendAcpNotification(st, "session/cancel", { sessionId });
      promptErr = new Error(
        `Antigravity ACP "session/prompt" timed out after ${Math.round(ms / 1000)}s without response`
      );
      done = true;
      notify();
    }, ms);
  };
  armIdleWatchdog(150_000);

  st.sessionListeners.set(sessionId, {
    onChunk: (text: string) => {
      if (interceptedToolCalls.length > 0) return;
      armIdleWatchdog(120_000);
      queue.push({ kind: "content", text });
      notify();
    },
    onThought: (text: string) => {
      if (interceptedToolCalls.length > 0) return;
      armIdleWatchdog(120_000);
      queue.push({ kind: "thought", text });
      notify();
    },
    onActivity: () => {
      if (interceptedToolCalls.length > 0) return;
      armIdleWatchdog(120_000);
    },
    onNativePermissionRejected: (rawToolCall?: AcpRawToolCall) => {
      nativePermissionRejected = true;
      const translated = translateAcpNativeToolCall(rawToolCall, declaredToolNames);
      if (translated && !seenInterceptedIds.has(translated.id)) {
        seenInterceptedIds.add(translated.id);
        interceptedToolCalls.push(translated);
        sendAcpNotification(st, "session/cancel", { sessionId });
        done = true;
        notify();
      }
    },
  });

  const onAbort = () => {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    sendAcpNotification(st, "session/cancel", { sessionId });
    promptErr = new Error("Request aborted");
    done = true;
    notify();
  };

  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  const promptPromise = sendAcpRpc(
    st,
    "session/prompt",
    { sessionId, prompt: promptBlocks },
    360_000
  )
    .catch((err) => {
      if (!promptErr) {
        promptErr = err instanceof Error ? err : new Error("Antigravity prompt failed");
      }
    })
    .finally(() => {
      if (idleWatchdog) clearTimeout(idleWatchdog);
      done = true;
      notify();
    });

  let succeeded = false;
  let emittedText = "";
  let quotaErrorText: string | null = null;
  try {
    while (!done || queue.length > 0) {
      while (queue.length > 0) {
        const item = queue.shift()!;
        if (item.kind === "thought") {
          yield makeReasoningChunk(meta, item.text);
          continue;
        }
        if (!emittedAny && QUOTA_TEXT_RE.test(item.text)) {
          quotaErrorText = item.text.trim().slice(0, 260);
          continue;
        }
        if (quotaErrorText) {
          quotaErrorText = `${quotaErrorText} ${item.text.trim()}`.slice(0, 260);
          continue;
        }
        emittedAny = true;
        emittedText += item.text;
        yield makeContentChunk(meta, item.text);
      }
      if (!done) {
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    }

    if (interceptedToolCalls.length > 0) {
      for (let tcIdx = 0; tcIdx < interceptedToolCalls.length; tcIdx++) {
        yield makeToolCallChunk(meta, tcIdx, interceptedToolCalls[tcIdx]);
      }
      yield makeFinishChunk(meta, "tool_calls");
      return;
    }

    await promptPromise;

    const outcome = resolvePostPromptOutcome({
      quotaErrorText,
      promptErr,
      nativePermissionRejected,
      emittedAny,
      emittedText,
    });
    if (outcome === "emit_rejected_marker") {
      yield makeContentChunk(meta, `\n${ACP_NATIVE_TOOL_REJECTED_MARKER}`);
      yield makeFinishChunk(meta, "stop");
      return;
    }

    succeeded = true;
    yield makeFinishChunk(meta, "stop");
  } finally {
    if (idleWatchdog) clearTimeout(idleWatchdog);
    signal?.removeEventListener("abort", onAbort);
    st.sessionListeners.delete(sessionId);
    finalizeAcpSession({
      st,
      prepared,
      messages,
      succeeded,
      timedOutByWatchdog,
      promptErr,
    });
  }
}

export async function* streamAgyAcpChunks(
  params: AgyAcpRunParams
): AsyncGenerator<OpenAI.Chat.Completions.ChatCompletionChunk> {
  const MAX_RECOVERY_ATTEMPTS = 2;
  for (let attempt = 0; attempt <= MAX_RECOVERY_ATTEMPTS; attempt++) {
    let yieldedAny = false;
    try {
      for await (const chunk of streamAgyAcpAttempt({
        model: params.model,
        messages: params.messages,
        tools: params.tools,
        reasoningEffort: params.reasoningEffort,
        extraEnv: params.extraEnv,
        signal: params.signal,
        options: {
          forceFreshSession: Boolean(params.sessionMeta?.forceFreshSession) || attempt > 0,
          recoveryNotice: buildAcpRecoveryNotice(attempt),
          conversationId: params.sessionMeta?.conversationId,
          turnId: params.sessionMeta?.turnId,
        },
      })) {
        yieldedAny = true;
        yield chunk;
      }
      return;
    } catch (err) {
      const recoverable = Boolean(
        err &&
          typeof err === "object" &&
          (err as { recoverableNativeToolReject?: boolean }).recoverableNativeToolReject
      );
      if (yieldedAny || !recoverable || params.signal?.aborted || attempt >= MAX_RECOVERY_ATTEMPTS) {
        throw err;
      }
    }
  }
}

export async function runAgyAcpText(params: AgyAcpRunParams): Promise<string> {
  const parts: string[] = [];
  for await (const chunk of streamAgyAcpChunks(params)) {
    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) {
      parts.push(delta);
    }
  }
  return parts.join("").trim();
}
