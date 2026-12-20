import "server-only";

import type OpenAI from "openai";
import type { CliProviderKind, CliStreamEvent, TranslatedAcpToolCall } from "./types";

interface RawCliStreamPayload {
  event?: string;
  type?: string;
  role?: string;
  content?: string;
  delta?: boolean | string;
  text?: string;
  response?: string;
  step_update?: {
    step_type?: string;
    text_delta?: string;
    thought_delta?: string;
  };
  result?: {
    status?: string;
    response?: string;
    error?: string;
  };
  item?: {
    type?: string;
    text?: string;
    content?: Array<{ type?: string; text?: string }>;
  };
  error?: string | { message?: string };
  message?: string;
}

function extractCodexStreamEvent(obj: RawCliStreamPayload): CliStreamEvent | null {
  if (obj.type === "error" || obj.type === "turn.failed") {
    const errMsg =
      typeof obj.error === "string"
        ? obj.error
        : obj.error?.message || obj.message || "Codex Desktop execution failed";
    return { error: errMsg };
  }
  if (typeof obj.delta === "string" && obj.delta.length > 0) {
    return { delta: obj.delta };
  }
  if (obj.type === "item.completed" && obj.item?.type === "agent_message") {
    if (typeof obj.item.text === "string" && obj.item.text.length > 0) {
      return { finalResponse: obj.item.text };
    }
    if (Array.isArray(obj.item.content)) {
      const joined = obj.item.content
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .join("");
      if (joined) return { finalResponse: joined };
    }
  }
  return null;
}

function extractAntigravityStreamEvent(obj: RawCliStreamPayload): CliStreamEvent | null {
  if (obj.event === "step_update" && obj.step_update) {
    if (
      obj.step_update.step_type === "agent_response" &&
      typeof obj.step_update.text_delta === "string" &&
      obj.step_update.text_delta.length > 0
    ) {
      return { delta: obj.step_update.text_delta };
    }
    return null;
  }
  if (obj.event === "result" && obj.result) {
    if (obj.result.status === "ERROR" && obj.result.error) {
      return { error: obj.result.error };
    }
    if (typeof obj.result.response === "string" && obj.result.response.length > 0) {
      return { finalResponse: obj.result.response };
    }
  }
  return null;
}

function extractGenericStreamEvent(obj: RawCliStreamPayload): CliStreamEvent | null {
  if (obj.type === "message" && obj.role === "assistant" && typeof obj.content === "string") {
    return { delta: obj.content };
  }
  if (obj.type === "content" && typeof obj.text === "string") {
    return { delta: obj.text };
  }
  if (typeof obj.delta === "string") {
    return { delta: obj.delta };
  }
  if (obj.type === "result" && typeof obj.response === "string") {
    return { finalResponse: obj.response };
  }
  return null;
}

export function extractStreamEvent(kind: CliProviderKind, line: string): CliStreamEvent | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return null;
  try {
    const obj = JSON.parse(trimmed) as RawCliStreamPayload;
    if (kind === "codex-cli") return extractCodexStreamEvent(obj);
    if (kind === "antigravity") return extractAntigravityStreamEvent(obj);
    return extractGenericStreamEvent(obj);
  } catch {
    return null;
  }
}

export interface ChunkMeta {
  id: string;
  created: number;
  model: string;
}

export function makeContentChunk(
  meta: ChunkMeta,
  content: string
): OpenAI.Chat.Completions.ChatCompletionChunk {
  return {
    id: meta.id,
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    choices: [
      {
        index: 0,
        delta: { role: "assistant", content },
        finish_reason: null,
      },
    ],
  };
}

export function makeReasoningChunk(
  meta: ChunkMeta,
  reasoningContent: string
): OpenAI.Chat.Completions.ChatCompletionChunk {
  return {
    id: meta.id,
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          reasoning_content: reasoningContent,
        } as unknown as OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta,
        finish_reason: null,
      },
    ],
  };
}

export function makeToolCallChunk(
  meta: ChunkMeta,
  tcIdx: number,
  tc: TranslatedAcpToolCall
): OpenAI.Chat.Completions.ChatCompletionChunk {
  return {
    id: meta.id,
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [
            {
              index: tcIdx,
              id: tc.id,
              type: "function",
              function: {
                name: tc.name,
                arguments: tc.arguments,
              },
            },
          ],
        },
        finish_reason: null,
      },
    ],
  };
}

export function makeFinishChunk(
  meta: ChunkMeta,
  finishReason: "stop" | "tool_calls"
): OpenAI.Chat.Completions.ChatCompletionChunk {
  return {
    id: meta.id,
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    choices: [
      {
        index: 0,
        delta: {},
        finish_reason: finishReason,
      },
    ],
  };
}
