import "server-only";

import type OpenAI from "openai";
import { buildToolBridgeDirective } from "./acp-tools";
import {
  buildToolCallNameMap,
  collectRecentImageBlocks,
  extractText,
} from "./message-utils";
import { NO_TOOLS_ACP_DIRECTIVE, type AcpImageBlock } from "./types";

const AGY_NATIVE_SLASH_COMMAND_RE =
  /(^|[\s`("'[{-])\/(plan|goal|swarm|compact|schedule|browser|grill-me|teamwork|learn|boost)(?=$|[\s`)"'.,;:!?}\]\u2013\u2014-])/gim;

/**
 * Neutralizes Antigravity CLI native slash-command tokens (e.g. `/plan`, `/goal`) inside
 * system/assistant prompt text so `agy acp` never misparses them as a hidden native workflow,
 * while preserving URLs (`https://example.com/plan`) and file paths (`/plan/foo`).
 */
export function sanitizeAcpSlashCommands(text: string): string {
  if (!text || !text.includes("/")) return text;
  return text.replace(AGY_NATIVE_SLASH_COMMAND_RE, "$1$2-mode");
}

/**
 * Rewrites OpenAI-native JSON tool rules inside system prompts when routing through the
 * Antigravity / CLI XML tool bridge so strict models like Claude Sonnet/Opus never receive
 * a contradictory "native JSON only / no <tool_call>" command alongside the XML bridge.
 */
export function sanitizeAcpBridgePromptText(text: string): string {
  let out = sanitizeAcpSlashCommands(text);
  if (!out) return out;
  out = out.replace(
    /Call declared tools via native JSON only[^\n.]*\./gi,
    "Call Bitter AI's declared tools ONLY via Bitter AI XML `<tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>` blocks — NEVER invoke native host CLI tools."
  );
  out = out.replace(
    /\b(?:invoke|call)\s+(?:the\s+required\s+)?native\s+JSON\s+tools?[^\n.]*\./gi,
    "Emit Bitter AI XML `<tool_call><function=NAME><parameter=KEY>VALUE</parameter></function></tool_call>` blocks directly without preamble — NEVER invoke native host CLI tools."
  );
  out = out.replace(
    /\bvia\s+native\s+JSON(?:\s+tool(?:\s+calls?)?)?\b/gi,
    "via Bitter AI XML `<tool_call>` blocks"
  );
  out = out.replace(
    /\b(?:without\s+(?:preamble\s+or\s+)?|no\s+(?:raw\s+)?)`?<tool_call>`?(?:\/`?<think>`?)?\s*(?:tags?|text|blocks?)?/gi,
    "without preamble or `<think>` text"
  );
  return out;
}

export function formatDeltaMessagesForReuse(
  deltaMessages: unknown[],
  toolCallNameById?: Map<string, string>,
  options?: { omitToolReminder?: boolean }
): {
  text: string;
  images: AcpImageBlock[];
} {
  const MAX_DELTA_TOOL_CHARS = 12_000;
  const parts: string[] = [];
  const images = collectRecentImageBlocks(deltaMessages, 2);
  for (const msg of deltaMessages) {
    if (!msg || typeof msg !== "object") continue;
    const rec = msg as {
      role?: string;
      name?: string;
      tool_call_id?: string;
      content?: unknown;
    };
    if (rec.role === "assistant") continue;
    const text = extractText(rec.content).trim();
    if (!text) continue;
    if (rec.role === "tool") {
      const label =
        rec.name ||
        (rec.tool_call_id ? toolCallNameById?.get(rec.tool_call_id) : undefined) ||
        rec.tool_call_id ||
        "tool";
      const clipped =
        text.length > MAX_DELTA_TOOL_CHARS
          ? `${text.slice(0, 9_200)}\n... [omitted ${text.length - 11_600} chars to save tokens — pass start_line/end_line or narrower grep if needed] ...\n${text.slice(text.length - 2_400)}`
          : text;
      parts.push(`[Tool Result: ${label}]\n${clipped}`);
    } else if (rec.role === "user") {
      parts.push(`[User]\n${text}`);
    } else if (rec.role === "system") {
      parts.push(`[System Update]\n${sanitizeAcpBridgePromptText(text)}`);
    }
  }
  if (parts.length === 0) {
    return { text: "Continue to the next step.", images };
  }
  if (!options?.omitToolReminder) {
    parts.push(
      "[Reminder] Emit ONLY <tool_call><function=...>...</tool_call> (you may batch multiple calls at once or use control_app batch/mouse_sequence) if more actions are needed; otherwise give a concise final answer."
    );
  }
  return { text: parts.join("\n\n"), images };
}

interface RawPromptMessage {
  role?: string;
  name?: string;
  tool_call_id?: string;
  content?: unknown;
  tool_calls?: Array<{ function?: { name?: string; arguments?: string } }>;
}

function formatAssistantSection(rec: RawPromptMessage, text: string): string | null {
  const parts: string[] = [];
  if (text) parts.push(sanitizeAcpSlashCommands(text));
  if (Array.isArray(rec.tool_calls) && rec.tool_calls.length > 0) {
    const calls = rec.tool_calls
      .map((tc) => `${tc.function?.name || "tool"}(${(tc.function?.arguments || "{}").slice(0, 800)})`)
      .join("\n");
    parts.push(`[Called tools]\n${calls}`);
  }
  return parts.length > 0 ? `[Assistant]\n${parts.join("\n")}` : null;
}

function formatToolSection(
  rec: RawPromptMessage,
  text: string,
  toolCallNameById: Map<string, string>
): string | null {
  if (!text) return null;
  const MAX_PROMPT_TOOL_CHARS = 10_000;
  const label =
    rec.name ||
    (rec.tool_call_id ? toolCallNameById.get(rec.tool_call_id) : undefined) ||
    rec.tool_call_id ||
    "tool";
  const clipped =
    text.length > MAX_PROMPT_TOOL_CHARS
      ? `${text.slice(0, MAX_PROMPT_TOOL_CHARS)}\n... [truncated ${text.length - MAX_PROMPT_TOOL_CHARS} chars]`
      : text;
  return `[Tool Result: ${label}]\n${clipped}`;
}

function formatNonSystemSection(
  rec: RawPromptMessage,
  text: string,
  toolCallNameById: Map<string, string>
): string | null {
  if (rec.role === "assistant") return formatAssistantSection(rec, text);
  if (rec.role === "tool") return formatToolSection(rec, text, toolCallNameById);
  return text ? `[User]\n${text}` : null;
}

function truncatePromptToBudget(sections: string[], bridge: string, maxChars: number): string {
  const full = sections.join("\n\n");
  if (full.length <= maxChars) return full;

  const sysPart = sections[0]?.startsWith("[System]") ? `${sections[0].slice(0, 16_000)}\n\n` : "";
  const bridgePart = bridge ? `${bridge}\n\n` : "";
  const lastUserSection = [...sections].reverse().find((s) => s.startsWith("[User]\n")) || "";
  const pinnedUserPart = lastUserSection ? `${lastUserSection.slice(0, 2000)}\n\n` : "";
  const header = `${sysPart}${bridgePart}${pinnedUserPart}`;
  const remainingBudget = Math.max(2500, maxChars - header.length);
  return `${header}${full.slice(full.length - remainingBudget)}`;
}

export function formatMessagesToPrompt(
  messages: unknown[],
  tools?: OpenAI.Chat.Completions.ChatCompletionTool[],
  maxChars = 24_000
): string {
  const sections: string[] = [];
  const bridge = buildToolBridgeDirective(tools);
  const toolCallNameById = buildToolCallNameMap(messages);
  let insertedBridge = false;

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const rec = msg as RawPromptMessage;
    const text = extractText(rec.content).trim();
    if (rec.role === "system") {
      if (text) sections.push(`[System]\n${sanitizeAcpBridgePromptText(text)}`);
      if (bridge && !insertedBridge) {
        sections.push(bridge);
        insertedBridge = true;
      }
      continue;
    }
    const sec = formatNonSystemSection(rec, text, toolCallNameById);
    if (sec) sections.push(sec);
  }

  if (bridge && !insertedBridge) sections.unshift(bridge);
  if (bridge) {
    sections.push(
      "[CRITICAL TOOL REMINDER] NEVER invoke native Antigravity/CLI tools and NEVER write `implementation_plan.md` or files under `.gemini/.../brain/`. When asked to build/create, immediately write the real project files inside the user's active workspace using Bitter AI XML <tool_call><function=TOOL_NAME><parameter=PARAM>VALUE</parameter></function></tool_call> blocks."
    );
  } else {
    sections.unshift(NO_TOOLS_ACP_DIRECTIVE);
  }

  return truncatePromptToBudget(sections, bridge, maxChars);
}
