import {
  totalConversationChars,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";
import { redactSecrets } from "@/lib/secret-mask";
import {
  type DeadEndEntry,
  type MicroCompactResult,
  buildToolCallMetaMap,
  extractContentText,
  getMsgName,
  isMicroCompactableReadTool,
} from "@/lib/compactor/types";

function parseToolFailure(
  text: string,
  fallbackTarget: string
): { target: string; reason: string } | null {
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed.ok === false || (typeof parsed.exitCode === "number" && parsed.exitCode !== 0)) {
        let target = fallbackTarget;
        if (typeof parsed.command === "string" && parsed.command.trim()) {
          target = parsed.command.trim().replace(/\s+/g, " ").slice(0, 90);
        } else if (typeof parsed.path === "string" && parsed.path.trim()) {
          target = parsed.path.trim().slice(0, 90);
        }
        const errRaw =
          typeof parsed.error === "string"
            ? parsed.error
            : typeof parsed.output === "string"
              ? parsed.output.slice(-220)
              : `exitCode=${String(parsed.exitCode ?? "error")}`;
        return { target: redactSecrets(target), reason: redactSecrets(errRaw).replace(/\s+/g, " ").trim().slice(0, 180) };
      }
    } catch {
      // Non-JSON payload
    }
    return null;
  }
  if (/^(?:Error|Failed|Edit failed|Command timed out)/i.test(text.trim())) {
    return { target: fallbackTarget, reason: text.replace(/\s+/g, " ").trim().slice(0, 180) };
  }
  return null;
}

export function extractDeadEndLedger<T extends ChatCompressionMessage>(
  messages: T[],
  maxEntries = 10
): DeadEndEntry[] {
  const metaMap = buildToolCallMetaMap(messages);
  const entries: DeadEndEntry[] = [];
  const seen = new Set<string>();

  for (const msg of messages) {
    if (msg.role !== "tool") continue;
    const text = extractContentText(msg.content);
    if (!text) continue;
    const meta = msg.tool_call_id ? metaMap.get(msg.tool_call_id) : undefined;
    const toolName = meta?.name || getMsgName(msg) || "tool";
    const failure = parseToolFailure(text, meta?.target || "");
    if (!failure || !failure.reason) continue;

    const dedupeKey = `${toolName}|${failure.target.slice(0, 50)}|${failure.reason.slice(0, 70)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    entries.push({ tool: toolName, target: failure.target || "(no target)", reason: failure.reason });
  }

  return entries.slice(-maxEntries);
}

function tryMicroCompactRunCommand(content: string, target: string): string | null {
  if (!content.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const isCleanSuccess =
      parsed.exitCode === 0 &&
      parsed.ok !== false &&
      parsed.blocked !== true &&
      parsed.executed !== false;
    if (!isCleanSuccess) return null;
    const outStr = typeof parsed.output === "string" ? redactSecrets(parsed.output) : "";
    const head = outStr.slice(0, 220).replace(/\s+/g, " ").trim();
    const tail = outStr.length > 480 ? outStr.slice(-220).replace(/\s+/g, " ").trim() : "";
    const snippet = tail ? `head: ${head} ... tail: ${tail}` : `output: ${head}`;
    const targetLabel = target ? `("${target}")` : "";
    return `[Micro-Compacted run_command${targetLabel} exit=0 — ${content.length} chars pruned; ${snippet}]`;
  } catch {
    return null;
  }
}

function formatReadToolStub(toolName: string, target: string, content: string): string {
  const targetLabel = target ? `("${target}")` : "";
  const firstLine = content.split(/\r?\n/, 1)[0]?.trim().slice(0, 110) || "";
  const headerNote = firstLine.startsWith("[Lines ") ? ` ${firstLine}` : "";
  return `[Micro-Compacted ${toolName}${targetLabel}${headerNote} — ${content.length} chars pruned for context purity; re-read exact line range if needed]`;
}

function compactSingleToolMessage<T extends ChatCompressionMessage>(
  msg: T,
  metaMap: Map<string, { name: string; target: string }>,
  minChars: number
): T | null {
  if (msg.role !== "tool" || typeof msg.content !== "string") return null;
  if (msg.content.length < minChars || msg.content.startsWith("[Micro-Compacted ")) return null;

  const meta = msg.tool_call_id ? metaMap.get(msg.tool_call_id) : undefined;
  const toolName = meta?.name || getMsgName(msg) || "";

  if (toolName === "run_command") {
    if (msg.content.length < Math.max(minChars, 1_400)) return null;
    const compactedCmd = tryMicroCompactRunCommand(msg.content, meta?.target || "");
    return compactedCmd ? { ...msg, content: compactedCmd } : null;
  }

  if (!isMicroCompactableReadTool(toolName)) return null;
  if (/"ok"\s*:\s*false\b|^Error\s*\(/i.test(msg.content.slice(0, 160))) return null;
  return { ...msg, content: formatReadToolStub(toolName, meta?.target || "", msg.content) };
}

export function microCompactConversationHistory<T extends ChatCompressionMessage>(
  messages: T[],
  options?: { keepRecentMessages?: number; minToolCharsToPrune?: number }
): MicroCompactResult<T> {
  const beforeChars = totalConversationChars(messages);
  const keepRecent = Math.max(4, options?.keepRecentMessages ?? 10);
  const minChars = Math.max(400, options?.minToolCharsToPrune ?? 900);

  if (messages.length <= keepRecent + 2) {
    return { messages, compactedCount: 0, beforeChars, afterChars: beforeChars, savedPct: 0 };
  }

  const metaMap = buildToolCallMetaMap(messages);
  const cutoffIdx = messages.length - keepRecent;
  const next: T[] = messages.slice();
  let compactedCount = 0;

  for (let i = 1; i < cutoffIdx; i++) {
    const compacted = compactSingleToolMessage(next[i], metaMap, minChars);
    if (compacted) {
      next[i] = compacted;
      compactedCount += 1;
    }
  }

  const afterChars = totalConversationChars(next);
  const savedPct =
    beforeChars > 0 ? Math.max(0, Math.round(((beforeChars - afterChars) / beforeChars) * 100)) : 0;

  return { messages: compactedCount > 0 ? next : messages, compactedCount, beforeChars, afterChars, savedPct };
}

const VOLATILE_PROMPT_TAGS = [
  "current_time",
  "current_datetime",
  "episodic_memory",
  "repo_operational_rules",
  "active_skill",
  "resume_checkpoint",
  "fast_scout_brief",
];

export function stabilizeSystemPromptForPrefixCache(systemPrompt: string): {
  prompt: string;
  staticPrefixChars: number;
  volatileSuffixChars: number;
} {
  if (!systemPrompt) {
    return { prompt: "", staticPrefixChars: 0, volatileSuffixChars: 0 };
  }
  let staticPart = systemPrompt;
  const volatileBlocks: string[] = [];

  for (const tag of VOLATILE_PROMPT_TAGS) {
    const re = new RegExp(`\\n?<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>\\n?`, "gi");
    staticPart = staticPart.replace(re, (match) => {
      const trimmed = match.trim();
      if (trimmed) volatileBlocks.push(trimmed);
      return "\n";
    });
  }

  const cleanStatic = staticPart.replace(/\n{3,}/g, "\n\n").trimEnd();
  if (volatileBlocks.length === 0) {
    return { prompt: cleanStatic, staticPrefixChars: cleanStatic.length, volatileSuffixChars: 0 };
  }
  const suffix = volatileBlocks.join("\n\n");
  return {
    prompt: `${cleanStatic}\n\n${suffix}`,
    staticPrefixChars: cleanStatic.length,
    volatileSuffixChars: suffix.length,
  };
}
