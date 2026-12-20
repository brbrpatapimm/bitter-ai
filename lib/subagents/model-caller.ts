import "server-only";
import type OpenAI from "openai";
import {
  getClientForModel,
  isRateLimitOrRetryableError,
  markModelTemporarilyUnavailable,
} from "@/lib/llm";
import { sanitizeHistoryAssistantText } from "@/lib/stream-guard";

export function stripRawToolMarkup(text: string): string {
  return sanitizeHistoryAssistantText(text)
    .replace(/<tool_call\b[^>]*>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<tool_call\b[^>]*>[\s\S]*$/gi, "")
    .replace(/<function=[^>]*>[\s\S]*?<\/function>/gi, "")
    .trim();
}

export function getAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  if (typeof signal.reason === "string" && signal.reason.trim()) return new Error(signal.reason);
  return new Error("Aborted");
}

export async function callSubagentModel(params: {
  modelChain: string[];
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  tools: OpenAI.Chat.Completions.ChatCompletionTool[];
  withTools: boolean;
  maxTokens: number;
  perStepTimeoutMs: number;
  signal: AbortSignal;
  onModelUsed: (id: string) => void;
}): Promise<OpenAI.Chat.Completions.ChatCompletionMessage> {
  let lastErr: unknown = null;
  for (const candidate of params.modelChain.slice(0, 6)) {
    const { client, upstreamModel } = getClientForModel(candidate);
    const attemptAbort = new AbortController();
    let timedOut = false;
    const onParentAbort = () => attemptAbort.abort(params.signal.reason);
    params.signal.addEventListener("abort", onParentAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      attemptAbort.abort(new Error(`Sub-agent step timed out after ${Math.round(params.perStepTimeoutMs / 1000)}s`));
    }, params.perStepTimeoutMs);

    try {
      const resp = await client.chat.completions.create(
        {
          model: upstreamModel,
          messages: params.messages,
          ...(params.withTools ? { tools: params.tools } : {}),
          max_tokens: params.maxTokens,
        },
        { signal: attemptAbort.signal }
      );
      const msg = resp.choices?.[0]?.message;
      if (msg) {
        params.onModelUsed(candidate);
        return msg;
      }
    } catch (err) {
      if (params.signal.aborted) throw getAbortError(params.signal);
      lastErr = timedOut ? new Error(`Sub-agent model ${candidate} timed out`) : err;
      const info = isRateLimitOrRetryableError(lastErr);
      if (timedOut || info.retryable) markModelTemporarilyUnavailable(candidate);
    } finally {
      clearTimeout(timer);
      params.signal.removeEventListener("abort", onParentAbort);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Sub-agent model failed");
}

export function buildInitialSubagentMessages(params: {
  existingMessages?: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  role: string;
  preset: string;
  localCwd: string;
  canWrite: boolean;
  canVerify: boolean;
  systemGuidance: string;
  prompt: string;
}): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  if (params.existingMessages && params.existingMessages.length > 0) {
    return [...params.existingMessages, { role: "user", content: params.prompt }];
  }
  const perms = params.canWrite
    ? "Read, Verify, Web Research, and Write Local Files"
    : params.canVerify
      ? "Read-Only, Project Verification, & Web Research"
      : "Read-Only & Web Research";
  return [
    {
      role: "system",
      content: [
        `You are a focused Bitter AI Sub-Agent assigned the role: "${params.role}" (Preset: ${params.preset}).`,
        `Working directory: ${params.localCwd}`,
        `Permissions: ${perms}.`,
        params.systemGuidance,
        "Complete your assigned subtask thoroughly using your tools, then return a concise, high-signal, factual report (file paths, findings, code details, or changes made) for the coordinator agent.",
      ].join("\n"),
    },
    { role: "user", content: params.prompt },
  ];
}
