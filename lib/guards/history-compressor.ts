import { extractCodeSymbolManifest } from "@/lib/efficiency-engine";

export interface ChatCompressionMessage {
  role: string;
  content?: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  [key: string]: unknown;
}

interface AtomicGroup<T extends ChatCompressionMessage> {
  items: T[];
  chars: number;
}

function estimateMessageChars(msg: ChatCompressionMessage): number {
  let chars = typeof msg.content === "string" ? msg.content.length : 0;
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      chars += (tc.function?.name?.length ?? 0) + (tc.function?.arguments?.length ?? 0) + 24;
    }
  }
  return chars + 20;
}

export function totalConversationChars(messages: ChatCompressionMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageChars(m);
  }
  return total;
}

const PRUNABLE_BODY_KEYS = new Set(["content", "replacement", "target", "old_text", "new_text"]);
const SYMBOL_MANIFEST_KEYS = new Set(["content", "replacement", "new_text"]);

function compactArgFieldValue(
  key: string,
  val: unknown,
  parsed: Record<string, unknown>,
  name: string
): unknown {
  if (typeof val !== "string") return val;
  if (val.length > 360 && PRUNABLE_BODY_KEYS.has(key)) {
    const filePath = typeof parsed.path === "string" ? parsed.path : undefined;
    const pathLabel = filePath ?? name;
    const symManifest = SYMBOL_MANIFEST_KEYS.has(key) ? extractCodeSymbolManifest(val, filePath) : "";
    return symManifest
      ? `[pruned ${val.length} chars already applied to ${pathLabel} | symbols: ${symManifest}]`
      : `[pruned ${val.length} chars already applied to ${pathLabel}]`;
  }
  if (val.length > 600) return `${val.slice(0, 240)}... [pruned ${val.length - 240} chars]`;
  return val;
}

function compactToolCallArguments(name: string, rawArgs: string): string {
  if (!rawArgs || rawArgs.length <= 700) return rawArgs;
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return rawArgs;
    const slim: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed)) {
      slim[k] = compactArgFieldValue(k, v, parsed, name);
    }
    const out = JSON.stringify(slim);
    return out.length < rawArgs.length ? out : rawArgs;
  } catch {
    return rawArgs;
  }
}

function summarizeToolCallForDigest(tc: {
  function?: { name?: string; arguments?: string };
}): string {
  const name = tc.function?.name ?? "tool";
  const rawArgs = tc.function?.arguments ?? "";
  try {
    const parsed = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
    const targetPath =
      typeof parsed.path === "string"
        ? parsed.path
        : typeof parsed.file === "string"
          ? parsed.file
          : "";
    if (targetPath) return `${name}(${targetPath})`;
    if (typeof parsed.command === "string" && parsed.command.trim()) {
      return `${name}(${parsed.command.replace(/\s+/g, " ").trim().slice(0, 48)})`;
    }
    if (typeof parsed.query === "string" && parsed.query.trim()) {
      return `${name}("${parsed.query.trim().slice(0, 40)}")`;
    }
  } catch {
    // Fall through to bare tool name
  }
  return name;
}

function pruneOlderMessages<T extends ChatCompressionMessage>(working: T[]): void {
  const protectedTailStart = Math.max(1, working.length - 6);
  for (let i = 1; i < protectedTailStart; i++) {
    const msg = working[i];
    if (msg.role === "tool" && typeof msg.content === "string" && msg.content.length > 1000) {
      const head = msg.content.slice(0, 420);
      const tail = msg.content.slice(-180);
      working[i] = {
        ...msg,
        content: `${head}\n... [truncated ${msg.content.length - 600} chars by context compressor] ...\n${tail}`,
      };
    } else if (msg.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      let changed = false;
      const compactedCalls = msg.tool_calls.map((tc) => {
        const origArgs = tc.function?.arguments ?? "";
        const nextArgs = compactToolCallArguments(tc.function?.name ?? "", origArgs);
        if (nextArgs !== origArgs) {
          changed = true;
          return { ...tc, function: { ...tc.function, arguments: nextArgs } };
        }
        return tc;
      });
      if (changed) {
        working[i] = { ...msg, tool_calls: compactedCalls };
      }
    }
  }
}

function buildAtomicGroups<T extends ChatCompressionMessage>(
  working: T[],
  startIdx: number
): AtomicGroup<T>[] {
  const groups: AtomicGroup<T>[] = [];
  let idx = startIdx;
  while (idx < working.length) {
    const cur = working[idx];
    if (cur.role === "assistant" && Array.isArray(cur.tool_calls) && cur.tool_calls.length > 0) {
      const callIds = new Set(cur.tool_calls.map((c) => c.id));
      const items: T[] = [cur];
      let j = idx + 1;
      while (j < working.length && working[j].role === "tool") {
        const tcId = working[j].tool_call_id;
        if (tcId && !callIds.has(tcId)) break;
        items.push(working[j]);
        j++;
      }
      groups.push({ items, chars: totalConversationChars(items) });
      idx = j;
    } else {
      groups.push({ items: [cur], chars: estimateMessageChars(cur) });
      idx++;
    }
  }
  return groups;
}

function collectToolDigestInfo(
  content: string,
  generatedAssets: Set<string>,
  verificationOutcomes: string[],
  activeServers: string[]
): void {
  if (!content.startsWith("{")) return;
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    if (typeof parsed.relativePath === "string" && parsed.provider) {
      generatedAssets.add(`${parsed.relativePath} (${String(parsed.provider)})`);
    }
    if (typeof parsed.summary === "string" && Array.isArray(parsed.viewports)) {
      verificationOutcomes.push(`preview_web(${String(parsed.targetUrl ?? "")}): ${parsed.summary}`);
    } else if (typeof parsed.command === "string" && typeof parsed.exitCode === "number" && "ok" in parsed) {
      verificationOutcomes.push(
        `verify(${parsed.command}): exit=${parsed.exitCode}${parsed.ok ? " OK" : " FAIL"}`
      );
    }
    if (typeof parsed.serverId === "string" && parsed.running === true && typeof parsed.url === "string") {
      activeServers.push(`${parsed.serverId} @ ${parsed.url}`);
    }
  } catch {
    // Ignore non-JSON tool payloads
  }
}

function collectTouchedFiles(
  toolCalls: NonNullable<ChatCompressionMessage["tool_calls"]>,
  touchedFiles: Set<string>
): void {
  for (const tc of toolCalls) {
    if (tc.function?.name !== "write_file" && tc.function?.name !== "edit_file") continue;
    try {
      const parsed = JSON.parse(tc.function.arguments || "{}") as { path?: unknown };
      if (typeof parsed.path === "string" && parsed.path.trim()) {
        touchedFiles.add(parsed.path.trim());
      }
    } catch {
      // Ignore malformed args
    }
  }
}

function recordAssistantDigestItem(
  item: ChatCompressionMessage,
  touchedFiles: Set<string>,
  summaryLines: string[]
): void {
  if (Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
    collectTouchedFiles(item.tool_calls, touchedFiles);
    summaryLines.push(
      `- Tools called: ${item.tool_calls.map((c) => summarizeToolCallForDigest(c)).join(", ")}`
    );
  } else if (typeof item.content === "string" && item.content.trim()) {
    summaryLines.push(`- Assistant: ${item.content.replace(/\s+/g, " ").slice(0, 120)}`);
  }
}

function buildDroppedDigest<T extends ChatCompressionMessage>(
  droppedGroups: AtomicGroup<T>[]
): { digestMessage: T; lastDroppedUserMsg: T | null } {
  const summaryLines: string[] = [];
  const touchedFiles = new Set<string>();
  const generatedAssets = new Set<string>();
  const verificationOutcomes: string[] = [];
  const activeServers: string[] = [];
  let lastDroppedUserMsg: T | null = null;

  for (const grp of droppedGroups) {
    for (const item of grp.items) {
      if (item.role === "user" && typeof item.content === "string") {
        lastDroppedUserMsg = item;
        summaryLines.push(`- User: ${item.content.replace(/\s+/g, " ").slice(0, 180)}`);
      } else if (item.role === "assistant") {
        recordAssistantDigestItem(item, touchedFiles, summaryLines);
      } else if (item.role === "tool" && typeof item.content === "string") {
        collectToolDigestInfo(item.content, generatedAssets, verificationOutcomes, activeServers);
      }
    }
  }

  const blocks = [
    touchedFiles.size > 0
      ? `\nFiles ALREADY created/edited on disk (do NOT re-list or overwrite unless updating): ${Array.from(touchedFiles).join(", ")}`
      : "",
    generatedAssets.size > 0
      ? `\nVisual assets ALREADY saved locally (reuse these, do NOT re-generate): ${Array.from(generatedAssets).slice(-8).join(", ")}`
      : "",
    verificationOutcomes.length > 0
      ? `\nRecent verification outcomes: ${verificationOutcomes.slice(-4).join(" | ")}`
      : "",
    activeServers.length > 0
      ? `\nBackground dev servers started: ${activeServers.slice(-3).join(", ")}`
      : "",
  ].join("");

  const digestMessage = {
    role: "system",
    content: `[Context Compressor Digest: compacted ${droppedGroups.length} earlier step groups to fit context budget]${blocks}\n${summaryLines
      .slice(-16)
      .join("\n")}`,
  } as T;

  return { digestMessage, lastDroppedUserMsg };
}

/**
 * Compresses conversation history in two phases without creating orphaned tool responses.
 */
export function compressConversationHistory<T extends ChatCompressionMessage>(
  messages: T[],
  maxChars = 64_000
): T[] {
  if (messages.length === 0 || totalConversationChars(messages) <= maxChars) {
    return messages;
  }

  const working: T[] = messages.map((m) => ({ ...m }));
  pruneOlderMessages(working);
  if (totalConversationChars(working) <= maxChars) {
    return working;
  }

  const systemHead = working[0]?.role === "system" ? [working[0]] : [];
  const groups = buildAtomicGroups(working, systemHead.length);
  if (groups.length <= 2) {
    return working;
  }

  const systemChars = totalConversationChars(systemHead);
  const keptTail: AtomicGroup<T>[] = [];
  let tailChars = 0;
  const tailBudget = Math.max(
    Math.min(2000, Math.floor(maxChars * 0.7)),
    maxChars - systemChars - 1200
  );

  for (let g = groups.length - 1; g >= 0; g--) {
    const grp = groups[g];
    if (keptTail.length >= 2 && tailChars + grp.chars > tailBudget) break;
    keptTail.unshift(grp);
    tailChars += grp.chars;
  }
  while (keptTail.length > 1 && keptTail[0].items[0]?.role === "tool") {
    keptTail.shift();
  }

  const droppedCount = groups.length - keptTail.length;
  if (droppedCount <= 0) return working;

  const { digestMessage, lastDroppedUserMsg } = buildDroppedDigest(groups.slice(0, droppedCount));
  const tailAlreadyHasUser = keptTail.some((grp) => grp.items.some((item) => item.role === "user"));

  const compressed: T[] = [...systemHead, digestMessage];
  if (!tailAlreadyHasUser && lastDroppedUserMsg) {
    compressed.push(lastDroppedUserMsg);
  }
  for (const grp of keptTail) {
    compressed.push(...grp.items);
  }
  return compressed;
}
