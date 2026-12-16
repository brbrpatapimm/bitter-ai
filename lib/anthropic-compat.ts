import "server-only";

import type OpenAI from "openai";
import { resolveAnthropicApiUrl } from "@/lib/cloud-providers";

interface AnthropicTextBlock {
  type: "text";
  text: string;
}

interface AnthropicImageBlock {
  type: "image";
  source: {
    type: "base64";
    media_type: string;
    data: string;
  };
}

interface AnthropicToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface AnthropicToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content: string;
}

type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock;

interface AnthropicMessage {
  role: "user" | "assistant";
  content: AnthropicContentBlock[];
}

interface AnthropicToolDef {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

function safeJsonParseObject(raw: string | undefined): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return {};
  }
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (part && typeof part === "object" && "type" in part) {
      const rec = part as { type?: unknown; text?: unknown };
      if (rec.type === "text" && typeof rec.text === "string") {
        parts.push(rec.text);
      }
    }
  }
  return parts.join("\n");
}

function toAnthropicContentBlocks(content: unknown): AnthropicContentBlock[] {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) return [];

  const blocks: AnthropicContentBlock[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const rec = part as {
      type?: unknown;
      text?: unknown;
      image_url?: { url?: unknown };
    };
    if (rec.type === "text" && typeof rec.text === "string" && rec.text) {
      blocks.push({ type: "text", text: rec.text });
    } else if (rec.type === "image_url" && typeof rec.image_url?.url === "string") {
      const match = rec.image_url.url.match(
        /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i
      );
      if (match) {
        blocks.push({
          type: "image",
          source: {
            type: "base64",
            media_type: match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase(),
            data: match[2],
          },
        });
      }
    }
  }
  return blocks;
}

function appendAnthropicMessage(
  target: AnthropicMessage[],
  role: "user" | "assistant",
  blocks: AnthropicContentBlock[]
): void {
  if (blocks.length === 0) return;
  const last = target[target.length - 1];
  if (last && last.role === role) {
    last.content.push(...blocks);
  } else {
    target.push({ role, content: [...blocks] });
  }
}

function mapFinishReason(
  stopReason?: string | null
): "stop" | "tool_calls" | "length" | "content_filter" {
  if (stopReason === "tool_use") return "tool_calls";
  if (stopReason === "max_tokens") return "length";
  return "stop";
}

function buildAnthropicPayload(
  params: OpenAI.Chat.Completions.ChatCompletionCreateParams
): Record<string, unknown> {
  const systemParts: string[] = [];
  const anthropicMessages: AnthropicMessage[] = [];
  let seenNonSystem = false;

  for (const msg of params.messages) {
    if (msg.role === "system" || msg.role === "developer") {
      const txt = extractTextFromContent(msg.content);
      if (txt.trim()) {
        if (!seenNonSystem) {
          systemParts.push(txt.trim());
        } else {
          // Preserve mid-conversation nudges/directives as user turns so Anthropic
          // never receives a trailing assistant message or busts its top-level system prefix cache.
          appendAnthropicMessage(anthropicMessages, "user", [{ type: "text", text: txt.trim() }]);
        }
      }
      continue;
    }

    seenNonSystem = true;

    if (msg.role === "user") {
      const blocks = toAnthropicContentBlocks(msg.content);
      appendAnthropicMessage(
        anthropicMessages,
        "user",
        blocks.length > 0 ? blocks : [{ type: "text", text: " " }]
      );
      continue;
    }

    if (msg.role === "assistant") {
      const blocks: AnthropicContentBlock[] = [];
      const text = extractTextFromContent(msg.content);
      if (text) {
        blocks.push({ type: "text", text });
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (tc.type === "function") {
            blocks.push({
              type: "tool_use",
              id: tc.id,
              name: tc.function.name,
              input: safeJsonParseObject(tc.function.arguments),
            });
          }
        }
      }
      if (blocks.length > 0) {
        appendAnthropicMessage(anthropicMessages, "assistant", blocks);
      }
      continue;
    }

    if (msg.role === "tool") {
      const text = extractTextFromContent(msg.content);
      appendAnthropicMessage(anthropicMessages, "user", [
        {
          type: "tool_result",
          tool_use_id: msg.tool_call_id,
          content: text || "",
        },
      ]);
    }
  }

  if (anthropicMessages.length === 0) {
    anthropicMessages.push({
      role: "user",
      content: [{ type: "text", text: "Hello" }],
    });
  } else if (anthropicMessages[0].role !== "user") {
    anthropicMessages.unshift({
      role: "user",
      content: [{ type: "text", text: "Continue." }],
    });
  }

  const tools: AnthropicToolDef[] = [];
  if (Array.isArray(params.tools)) {
    for (const t of params.tools) {
      if (t.type === "function") {
        tools.push({
          name: t.function.name,
          ...(t.function.description ? { description: t.function.description } : {}),
          input_schema:
            (t.function.parameters as Record<string, unknown> | undefined) ?? {
              type: "object",
              properties: {},
            },
        });
      }
    }
  }

  const maxTokens =
    params.max_completion_tokens ?? params.max_tokens ?? 8192;

  const payload: Record<string, unknown> = {
    model: params.model,
    max_tokens: maxTokens,
    messages: anthropicMessages,
    stream: Boolean(params.stream),
  };

  if (systemParts.length > 0) {
    payload.system = systemParts.join("\n\n");
  }
  if (typeof params.temperature === "number") {
    payload.temperature = Math.min(1, Math.max(0, params.temperature));
  }
  if (tools.length > 0) {
    payload.tools = tools;
    if (params.tool_choice === "required") {
      payload.tool_choice = { type: "any" };
    } else if (
      params.tool_choice &&
      typeof params.tool_choice === "object" &&
      params.tool_choice.type === "function"
    ) {
      payload.tool_choice = {
        type: "tool",
        name: params.tool_choice.function.name,
      };
    } else {
      payload.tool_choice = { type: "auto" };
    }
  }

  return payload;
}

async function createUpstreamHttpError(res: Response): Promise<Error> {
  let msg = `Anthropic gateway HTTP ${res.status}`;
  try {
    const text = await res.text();
    if (text.trim()) {
      try {
        const parsed = JSON.parse(text) as {
          error?: { message?: string };
          message?: string;
        };
        msg = parsed.error?.message || parsed.message || text.slice(0, 300);
      } catch {
        msg = text.slice(0, 300);
      }
    }
  } catch {
    // Keep status error
  }
  const err = new Error(msg) as Error & { status?: number };
  err.status = res.status;
  return err;
}

type DeltaWithReasoning = OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta & {
  reasoning_content?: string;
};

async function* streamAnthropicAsOpenAIChunks(
  res: Response,
  modelName: string
): AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk> {
  if (!res.body) {
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const completionId = `anthropic-${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const blockToToolIndex = new Map<number, number>();
  let nextToolCallIndex = 0;

  const makeChunk = (
    delta: DeltaWithReasoning,
    finishReason: OpenAI.Chat.Completions.ChatCompletionChunk.Choice["finish_reason"] = null
  ): OpenAI.Chat.Completions.ChatCompletionChunk => ({
    id: completionId,
    object: "chat.completion.chunk",
    created,
    model: modelName,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason,
      },
    ],
  });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith("data:")) continue;
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") continue;

        let evt: Record<string, unknown>;
        try {
          evt = JSON.parse(dataStr) as Record<string, unknown>;
        } catch {
          continue;
        }

        const evtType = evt.type;
        if (evtType === "content_block_start") {
          const idx = typeof evt.index === "number" ? evt.index : 0;
          const block = evt.content_block as
            | { type?: string; id?: string; name?: string }
            | undefined;
          if (block?.type === "tool_use") {
            const toolIdx = nextToolCallIndex;
            nextToolCallIndex += 1;
            blockToToolIndex.set(idx, toolIdx);
            yield makeChunk({
              tool_calls: [
                {
                  index: toolIdx,
                  id: block.id || `call_${Date.now()}_${toolIdx}`,
                  type: "function",
                  function: {
                    name: block.name || "",
                    arguments: "",
                  },
                },
              ],
            });
          }
        } else if (evtType === "content_block_delta") {
          const idx = typeof evt.index === "number" ? evt.index : 0;
          const delta = evt.delta as
            | {
                type?: string;
                text?: string;
                thinking?: string;
                partial_json?: string;
              }
            | undefined;
          if (!delta) continue;

          if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
            yield makeChunk({ content: delta.text });
          } else if (
            delta.type === "thinking_delta" &&
            typeof delta.thinking === "string" &&
            delta.thinking
          ) {
            yield makeChunk({ reasoning_content: delta.thinking });
          } else if (
            delta.type === "input_json_delta" &&
            typeof delta.partial_json === "string"
          ) {
            const toolIdx = blockToToolIndex.get(idx) ?? 0;
            yield makeChunk({
              tool_calls: [
                {
                  index: toolIdx,
                  function: {
                    arguments: delta.partial_json,
                  },
                },
              ],
            });
          }
        } else if (evtType === "message_delta") {
          const delta = evt.delta as { stop_reason?: string | null } | undefined;
          if (delta?.stop_reason) {
            yield makeChunk({}, mapFinishReason(delta.stop_reason));
          }
        } else if (evtType === "error") {
          const errObj = evt.error as { message?: string } | undefined;
          throw new Error(errObj?.message || "Anthropic upstream stream error");
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function parseAnthropicJsonCompletion(
  raw: Record<string, unknown>,
  modelName: string
): OpenAI.Chat.Completions.ChatCompletion {
  const blocks = Array.isArray(raw.content)
    ? (raw.content as Array<{
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: unknown;
      }>)
    : [];

  const textParts: string[] = [];
  const toolCalls: OpenAI.Chat.Completions.ChatCompletionMessageToolCall[] = [];

  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string") {
      textParts.push(b.text);
    } else if (b.type === "tool_use" && b.name) {
      toolCalls.push({
        id: b.id || `call_${Date.now()}_${toolCalls.length}`,
        type: "function",
        function: {
          name: b.name,
          arguments: JSON.stringify(b.input ?? {}),
        },
      });
    }
  }

  const stopReason = typeof raw.stop_reason === "string" ? raw.stop_reason : null;
  const finishReason =
    toolCalls.length > 0 ? "tool_calls" : mapFinishReason(stopReason);

  return {
    id: typeof raw.id === "string" ? raw.id : `anthropic-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: typeof raw.model === "string" ? raw.model : modelName,
    choices: [
      {
        index: 0,
        logprobs: null,
        finish_reason: finishReason,
        message: {
          role: "assistant",
          content: textParts.length > 0 ? textParts.join("\n") : null,
          refusal: null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
  };
}

/**
 * Wraps an Anthropic-compatible `/v1/messages` gateway behind the OpenAI `chat.completions.create`
 * interface so chat routes and subagents work seamlessly without changing callers.
 */
export function createAnthropicCompatibleOpenAIClient(opts: {
  baseUrl: string;
  apiKey: string;
  customHeaders?: Record<string, string>;
}): OpenAI {
  const endpoint = resolveAnthropicApiUrl(opts.baseUrl, "/messages");

  const adapter = {
    chat: {
      completions: {
        create: async (
          params: OpenAI.Chat.Completions.ChatCompletionCreateParams,
          requestOptions?: OpenAI.RequestOptions
        ) => {
          const payload = buildAnthropicPayload(params);
          const headers: Record<string, string> = {
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
            ...(opts.apiKey ? { "x-api-key": opts.apiKey } : {}),
            ...(opts.customHeaders ?? {}),
          };

          const res = await fetch(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify(payload),
            signal: requestOptions?.signal ?? undefined,
          });

          if (!res.ok) {
            throw await createUpstreamHttpError(res);
          }

          if (params.stream) {
            return streamAnthropicAsOpenAIChunks(res, params.model);
          }

          const json = (await res.json()) as Record<string, unknown>;
          return parseAnthropicJsonCompletion(json, params.model);
        },
      },
    },
  };

  return adapter as unknown as OpenAI;
}
