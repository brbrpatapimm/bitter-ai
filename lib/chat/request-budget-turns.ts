import type OpenAI from "openai";
import { redactSecrets } from "@/lib/secret-mask";

export type ChatMsg = OpenAI.Chat.Completions.ChatCompletionMessageParam;

type AssistantToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export interface TurnMessageGroup {
  kind: "message" | "tool_pair";
  messages: ChatMsg[];
}

function getAssistantToolCalls(msg: ChatMsg): AssistantToolCall[] {
  if (msg.role !== "assistant" || !("tool_calls" in msg) || !Array.isArray(msg.tool_calls)) {
    return [];
  }
  return msg.tool_calls.filter(
    (tc): tc is AssistantToolCall =>
      Boolean(tc && tc.type === "function" && typeof tc.id === "string" && tc.id.trim())
  );
}

function getToolCallId(msg: ChatMsg): string | null {
  if (msg.role !== "tool" || !("tool_call_id" in msg)) return null;
  const id = typeof msg.tool_call_id === "string" ? msg.tool_call_id.trim() : "";
  return id || null;
}

export function cloneChatMessage(msg: ChatMsg): ChatMsg {
  if (msg.role === "assistant" && "tool_calls" in msg && Array.isArray(msg.tool_calls)) {
    return {
      ...msg,
      tool_calls: msg.tool_calls.map((tc) =>
        tc.type === "function"
          ? { ...tc, function: { ...tc.function } }
          : { ...tc }
      ),
    } as ChatMsg;
  }
  if (Array.isArray(msg.content)) {
    return {
      ...msg,
      content: msg.content.map((part) => (part && typeof part === "object" ? { ...part } : part)),
    } as ChatMsg;
  }
  return { ...msg };
}

function extractTextFromContent(content: ChatMsg["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part && typeof part === "object" && "text" in part ? String((part as { text?: unknown }).text ?? "") : ""
    )
    .join(" ");
}

function parseSafeJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Groups a message slice into atomic turn units while reconciling out-of-order,
 * duplicate, orphan, and incomplete tool calls without mutating the source array.
 */
export function buildNormalizedTurnGroups(slice: ChatMsg[]): TurnMessageGroup[] {
  const toolResultById = new Map<string, ChatMsg>();
  for (const msg of slice) {
    const id = getToolCallId(msg);
    if (!id) continue;
    // Keep latest non-empty result per tool_call_id (deduplicates repeats)
    const prev = toolResultById.get(id);
    const hasContent = extractTextFromContent(msg.content).trim().length > 0;
    if (!prev || hasContent) {
      toolResultById.set(id, msg);
    }
  }

  const consumedToolIds = new Set<string>();
  const groups: TurnMessageGroup[] = [];

  for (const msg of slice) {
    if (msg.role === "tool") {
      // Matched tool messages are emitted right after their parent assistant call;
      // unmatched/orphan tool rows are intentionally omitted.
      continue;
    }

    const calls = getAssistantToolCalls(msg);
    if (calls.length > 0) {
      const completedCalls: AssistantToolCall[] = [];
      const pairedResults: ChatMsg[] = [];
      for (const tc of calls) {
        if (consumedToolIds.has(tc.id)) continue;
        const resultMsg = toolResultById.get(tc.id);
        if (!resultMsg) continue;
        consumedToolIds.add(tc.id);
        completedCalls.push(tc);
        pairedResults.push(cloneChatMessage(resultMsg));
      }

      if (completedCalls.length > 0) {
        const assistantClone = {
          ...cloneChatMessage(msg),
          tool_calls: completedCalls.map((tc) => ({
            ...tc,
            function: { ...tc.function },
          })),
        } as ChatMsg;
        groups.push({ kind: "tool_pair", messages: [assistantClone, ...pairedResults] });
      } else {
        const text = extractTextFromContent(msg.content).trim();
        if (text) {
          groups.push({ kind: "message", messages: [{ role: "assistant", content: text }] });
        }
      }
      continue;
    }

    groups.push({ kind: "message", messages: [cloneChatMessage(msg)] });
  }

  return groups;
}

/**
 * Translates tool-call pairs into plain assistant/user evidence when failing over
 * to a candidate model that does not support native tool_calls / role="tool".
 */
export function flattenToolGroupsForNonToolModel(groups: TurnMessageGroup[]): ChatMsg[] {
  const out: ChatMsg[] = [];
  for (const group of groups) {
    if (group.kind !== "tool_pair") {
      out.push(...group.messages.map(cloneChatMessage));
      continue;
    }
    const assistantMsg = group.messages[0];
    const calls = getAssistantToolCalls(assistantMsg);
    const callById = new Map(calls.map((c) => [c.id, c]));
    const lines: string[] = [];
    for (const toolMsg of group.messages.slice(1)) {
      const id = getToolCallId(toolMsg) ?? "unknown";
      const tc = callById.get(id);
      const name = tc?.function.name ?? "tool";
      const raw = redactSecrets(extractTextFromContent(toolMsg.content).replace(/\s+/g, " ").trim());
      lines.push(`[tool_evidence id=${id} tool=${name}] ${raw.slice(0, 600)}`);
    }
    const assistantText = extractTextFromContent(assistantMsg.content).trim();
    if (assistantText) {
      out.push({ role: "assistant", content: assistantText });
    }
    if (lines.length > 0) {
      out.push({ role: "user", content: lines.join("\n") });
    }
  }
  return out;
}

/**
 * Builds a compact ID-bound structured summary for an oversized active-turn tool output,
 * preserving tool_call_id, tool name, status, key excerpt, and safe local reference.
 */
export function summarizeOversizedToolOutput(params: {
  toolCallId: string;
  toolName: string;
  toolArgsRaw?: string;
  rawContent: string;
  maxExcerptChars: number;
}): string {
  const safeRaw = redactSecrets(params.rawContent || "");
  const parsed = parseSafeJsonRecord(safeRaw);
  const parsedArgs = params.toolArgsRaw ? parseSafeJsonRecord(params.toolArgsRaw) : null;
  const localRef =
    (typeof parsed?.path === "string" && parsed.path) ||
    (typeof parsedArgs?.path === "string" && parsedArgs.path) ||
    (typeof parsed?.command === "string" && parsed.command) ||
    undefined;
  const status =
    parsed?.ok === false || parsed?.error || (typeof parsed?.exitCode === "number" && parsed.exitCode !== 0)
      ? "error"
      : "ok";
  const excerptSource =
    (typeof parsed?.error === "string" && parsed.error) ||
    (typeof parsed?.content === "string" && parsed.content) ||
    (typeof parsed?.output === "string" && parsed.output) ||
    safeRaw;
  const excerptBudget = Math.max(48, Math.floor(params.maxExcerptChars));
  const cleanExcerpt = excerptSource.replace(/\s+/g, " ").trim();
  const excerpt =
    cleanExcerpt.length > excerptBudget
      ? `${cleanExcerpt.slice(0, excerptBudget)}... [truncated from ${safeRaw.length} chars]`
      : cleanExcerpt;

  return JSON.stringify({
    compacted: true,
    tool_call_id: params.toolCallId,
    tool: params.toolName,
    status,
    ...(localRef ? { ref: localRef } : {}),
    excerpt,
    original_chars: safeRaw.length,
  });
}

export function compactActiveTurnToolOutputs(
  activeMessages: ChatMsg[],
  maxExcerptChars: number
): ChatMsg[] {
  const callMetaById = new Map<string, { name: string; args: string }>();
  for (const msg of activeMessages) {
    for (const tc of getAssistantToolCalls(msg)) {
      callMetaById.set(tc.id, { name: tc.function.name, args: tc.function.arguments || "" });
    }
  }

  return activeMessages.map((msg) => {
    const id = getToolCallId(msg);
    if (!id) return cloneChatMessage(msg);
    const raw = extractTextFromContent(msg.content);
    if (raw.length <= maxExcerptChars + 120) return cloneChatMessage(msg);
    const meta = callMetaById.get(id);
    return {
      ...cloneChatMessage(msg),
      content: summarizeOversizedToolOutput({
        toolCallId: id,
        toolName: meta?.name ?? "tool",
        toolArgsRaw: meta?.args,
        rawContent: raw,
        maxExcerptChars,
      }),
    } as ChatMsg;
  });
}
