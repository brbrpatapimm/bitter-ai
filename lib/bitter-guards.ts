import fs from "node:fs";
import path from "node:path";

/**
 * Prevents write_file from accidentally wiping or truncating an existing large file.
 */
export function validateDestructiveOverwrite(options: {
  targetPath: string;
  existingContent: string;
  proposedContent: string;
}): { allowed: boolean; reason?: string } {
  const { targetPath, existingContent, proposedContent } = options;
  if (!existingContent) {
    return { allowed: true };
  }
  const existingLines = existingContent.split(/\r?\n/).length;
  const existingChars = existingContent.length;
  if (existingContent.trim().length > 0 && proposedContent.trim().length === 0) {
    return {
      allowed: false,
      reason: `DESTRUCTIVE OVERWRITE BLOCKED: Cannot wipe existing file "${targetPath}" (${existingLines} lines) to empty. Use edit_file for surgical edits.`,
    };
  }
  if (existingLines < 40 && existingChars < 1200) {
    return { allowed: true };
  }
  if (proposedContent.length < existingChars * 0.35) {
    return {
      allowed: false,
      reason: `DESTRUCTIVE OVERWRITE BLOCKED: write_file would truncate "${targetPath}" from ${existingChars} chars to ${proposedContent.length} chars (>65% loss). Use edit_file for targeted changes.`,
    };
  }
  return { allowed: true };
}

export interface GuardToolCallCheck {
  allowed: boolean;
  reason?: "exact_repeat" | "file_churn";
  message?: string;
}

/**
 * Prevents repetitive identical tool invocations or excessive churn editing the same file.
 */
export class ToolLoopBreaker {
  private exactCounts = new Map<string, number>();
  private writeCounts = new Map<string, number>();
  private readonly maxExactRepeats: number;
  private readonly maxFileChurn: number;

  constructor(maxExactRepeats = 3, maxFileChurn = 5) {
    this.maxExactRepeats = maxExactRepeats;
    this.maxFileChurn = maxFileChurn;
  }

  checkAndRecord(toolName: string, rawArgs: string, resolvedTargetPath?: string): GuardToolCallCheck {
    const normalizedArgs = this.normalizeArgs(rawArgs);
    const exactKey = `${toolName}::${normalizedArgs}`;
    const nextExact = (this.exactCounts.get(exactKey) ?? 0) + 1;
    this.exactCounts.set(exactKey, nextExact);

    if (nextExact > this.maxExactRepeats) {
      return {
        allowed: false,
        reason: "exact_repeat",
        message: `LOOP BREAKER: Tool '${toolName}' was called ${nextExact} times with identical arguments. Stop repeating the exact same call and inspect what already succeeded or switch strategy.`,
      };
    }

    if ((toolName === "edit_file" || toolName === "write_file") && resolvedTargetPath) {
      const normPath = path.normalize(resolvedTargetPath).toLowerCase();
      const nextWrites = (this.writeCounts.get(normPath) ?? 0) + 1;
      this.writeCounts.set(normPath, nextWrites);

      if (nextWrites > this.maxFileChurn) {
        return {
          allowed: false,
          reason: "file_churn",
          message: `LOOP BREAKER: '${resolvedTargetPath}' has been modified ${nextWrites} times in this turn. Read the file carefully to inspect its current state before attempting another edit.`,
        };
      }
    }

    return { allowed: true };
  }

  private normalizeArgs(rawArgs: string): string {
    const trimmed = rawArgs.trim();
    if (!trimmed) return "{}";
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return JSON.stringify(parsed);
    } catch {
      return trimmed;
    }
  }
}

/**
 * Returns true when an agent step emitted a substantive visible answer alongside ONLY `update_plan`
 * tool call(s) (e.g. a complete audit report + marking plan steps done). Preserving this text prevents
 * infinite wipe -> rewrite loops.
 */
export function isSubstantiveReplyWithPlanOnly(
  calls: Array<{ name: string }>,
  visibleText: string
): boolean {
  if (calls.length === 0) return false;
  if (!calls.every((c) => c.name === "update_plan")) return false;
  return visibleText.trim().length >= 80;
}

/**
 * Computes a normalized prefix signature for long assistant drafts (>= 180 chars) so repeated
 * identical drafts emitted alongside tool calls across steps are detected and terminated immediately.
 */
export function computeDraftSignature(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (normalized.length < 180) return "";
  return normalized.slice(0, 180);
}

export interface FilePathVerificationResult {
  unverifiedPaths: string[];
  checkedCount: number;
}

const PLACEHOLDER_PATH_TOKENS = ["<", ">", "...", "*", "xxx", "foo", "bar", "example"];
const PROPOSED_LINE_PATTERN = /\b(will create|new file|create file|save as|would create|proposed|example path)\b/i;

const KNOWN_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".css",
  ".scss",
  ".html",
  ".rs",
  ".toml",
  ".yaml",
  ".yml",
  ".py",
  ".sh",
  ".ps1",
  ".sql",
  ".txt",
  ".env",
]);

function isLikelyFilePathCandidate(raw: string): boolean {
  const token = raw.trim().replace(/^["'`(]+|["'`),:;!?]+$/g, "");
  if (!token || token.length < 3 || token.length > 220) return false;
  if (token.startsWith("http://") || token.startsWith("https://") || token.startsWith("file://")) {
    return false;
  }
  const lower = token.toLowerCase();
  if (PLACEHOLDER_PATH_TOKENS.some((p) => lower.includes(p))) return false;
  if (!token.includes("/") && !token.includes("\\")) return false;
  if (token.startsWith("/") && !/^\/[a-zA-Z0-9._-]+\//.test(token)) return false;

  // Exclude package imports like @scope/pkg or react/jsx-runtime unless they have a real file extension
  const ext = path.extname(token).toLowerCase();
  const hasKnownExt = KNOWN_EXTENSIONS.has(ext);
  const looksWindowsAbs = /^[a-zA-Z]:[\\/]/.test(token);
  const looksRelWorkspacePath =
    /^(?:\.\.?[\\/])?(?:app|lib|components|scripts|src|src-tauri|public|docs|tests?|pages|api)[\\/]/.test(
      token
    );

  return hasKnownExt || looksWindowsAbs || looksRelWorkspacePath;
}

/**
 * Extracts file path references in backticks or explicit path tokens from a draft assistant response
 * and returns any non-placeholder paths that do not exist under localCwd.
 */
export function verifyResponseFilePaths(
  responseText: string,
  localCwd: string
): FilePathVerificationResult {
  if (!responseText.trim() || !localCwd.trim()) {
    return { unverifiedPaths: [], checkedCount: 0 };
  }

  const lines = responseText.split(/\r?\n/);
  const seen = new Set<string>();
  const unverifiedPaths: string[] = [];
  let inCodeBlock = false;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;
    if (PROPOSED_LINE_PATTERN.test(line)) continue;

    const candidates = new Set<string>();
    const backtickMatches = line.matchAll(/`([^`\r\n]+)`/g);
    for (const match of backtickMatches) {
      if (match[1]) candidates.add(match[1]);
    }

    const barePathMatches = line.matchAll(
      /(?:^|[\s(])((?:[a-zA-Z]:[\\/][^\s`'"()<>]+)|(?:(?:\.\.?[\\/])?(?:[a-zA-Z0-9._-]+[\\/])+[a-zA-Z0-9._-]+\.[a-zA-Z0-9]{1,8}))/g
    );
    for (const match of barePathMatches) {
      if (match[1]) candidates.add(match[1]);
    }

    let childDirsCache: string[] | null = null;
    const existsInWorkspaceOrChildRepo = (relOrAbs: string): boolean => {
      const direct = path.isAbsolute(relOrAbs)
        ? path.normalize(relOrAbs)
        : path.resolve(localCwd, relOrAbs);
      if (fs.existsSync(direct)) return true;
      if (path.isAbsolute(relOrAbs)) return false;

      // Also accept repo-relative paths inside a 1-level cloned project subfolder (e.g. Clone SMP 24/Website-SMPN24padang/src/...)
      if (childDirsCache === null) {
        try {
          childDirsCache = fs
            .readdirSync(localCwd, { withFileTypes: true })
            .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
            .slice(0, 12)
            .map((d) => path.join(localCwd, d.name));
        } catch {
          childDirsCache = [];
        }
      }
      for (const subDir of childDirsCache) {
        if (fs.existsSync(path.resolve(subDir, relOrAbs))) return true;
      }
      return false;
    };

    for (const candidate of candidates) {
      const cleaned = candidate.trim().replace(/^["'`(]+|["'`),:;!?]+$/g, "");
      if (!isLikelyFilePathCandidate(cleaned)) continue;
      if (seen.has(cleaned)) continue;
      seen.add(cleaned);

      if (!existsInWorkspaceOrChildRepo(cleaned)) {
        unverifiedPaths.push(cleaned);
      }
    }
  }

  return {
    unverifiedPaths,
    checkedCount: seen.size,
  };
}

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

function estimateMessageChars(msg: ChatCompressionMessage): number {
  let chars = typeof msg.content === "string" ? msg.content.length : 0;
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      chars += (tc.function?.name?.length ?? 0) + (tc.function?.arguments?.length ?? 0) + 24;
    }
  }
  return chars + 20;
}

function totalConversationChars(messages: ChatCompressionMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageChars(m);
  }
  return total;
}

/**
 * Compresses conversation history in two phases without creating orphaned tool responses:
 * - Phase A: prune oversized (>1000 chars) older tool outputs while preserving the most recent tail.
 * - Phase B: group middle assistant(tool_calls)+tool runs into an atomic digest note if still over budget.
 */
export function compressConversationHistory<T extends ChatCompressionMessage>(
  messages: T[],
  maxChars = 64_000
): T[] {
  if (messages.length === 0 || totalConversationChars(messages) <= maxChars) {
    return messages;
  }

  const working: T[] = messages.map((m) => ({ ...m }));
  const protectedTailStart = Math.max(1, working.length - 6);

  // Phase A: Prune older tool outputs larger than 1000 characters
  for (let i = 1; i < protectedTailStart; i++) {
    const msg = working[i];
    if (msg.role === "tool" && typeof msg.content === "string" && msg.content.length > 1000) {
      const head = msg.content.slice(0, 420);
      const tail = msg.content.slice(-180);
      working[i] = {
        ...msg,
        content: `${head}\n... [truncated ${msg.content.length - 600} chars by context compressor] ...\n${tail}`,
      };
    }
  }

  if (totalConversationChars(working) <= maxChars) {
    return working;
  }

  // Phase B: Build atomic groups so an assistant(tool_calls) and its matching tool results move together
  const systemHead = working[0]?.role === "system" ? [working[0]] : [];
  const startIdx = systemHead.length;

  interface AtomicGroup {
    items: T[];
    chars: number;
  }

  const groups: AtomicGroup[] = [];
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
    } else if (cur.role === "tool") {
      // Orphaned tool call from prior history gets absorbed cleanly
      groups.push({ items: [cur], chars: estimateMessageChars(cur) });
      idx++;
    } else {
      groups.push({ items: [cur], chars: estimateMessageChars(cur) });
      idx++;
    }
  }

  if (groups.length <= 2) {
    return working;
  }

  // Keep the most recent groups (tail) intact inside budget
  const systemChars = totalConversationChars(systemHead);
  const keptTail: AtomicGroup[] = [];
  let tailChars = 0;
  const tailBudget = Math.max(
    Math.min(2000, Math.floor(maxChars * 0.7)),
    maxChars - systemChars - 1200
  );

  for (let g = groups.length - 1; g >= 0; g--) {
    const grp = groups[g];
    if (keptTail.length >= 2 && tailChars + grp.chars > tailBudget) {
      break;
    }
    keptTail.unshift(grp);
    tailChars += grp.chars;
  }

  // Ensure the first retained group is not an orphaned tool response
  while (keptTail.length > 1 && keptTail[0].items[0]?.role === "tool") {
    keptTail.shift();
  }

  const droppedCount = groups.length - keptTail.length;
  if (droppedCount <= 0) {
    return working;
  }

  const droppedGroups = groups.slice(0, droppedCount);
  const summaryLines: string[] = [];
  let lastDroppedUserMsg: T | null = null;
  for (const grp of droppedGroups) {
    for (const item of grp.items) {
      if (item.role === "user" && typeof item.content === "string") {
        lastDroppedUserMsg = item;
        summaryLines.push(`- User: ${item.content.replace(/\s+/g, " ").slice(0, 180)}`);
      } else if (item.role === "assistant") {
        if (Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
          summaryLines.push(
            `- Tools called: ${item.tool_calls.map((c) => c.function?.name ?? "tool").join(", ")}`
          );
        } else if (typeof item.content === "string" && item.content.trim()) {
          summaryLines.push(`- Assistant: ${item.content.replace(/\s+/g, " ").slice(0, 120)}`);
        }
      }
    }
  }

  const tailAlreadyHasUser = keptTail.some((grp) =>
    grp.items.some((item) => item.role === "user")
  );

  const digestMessage = {
    role: "system",
    content: `[Context Compressor Digest: compacted ${droppedCount} earlier step groups to fit context budget]\n${summaryLines
      .slice(-12)
      .join("\n")}`,
  } as T;

  // NEVER lose the active user prompt when long multi-step tool chains trigger Phase B compression!
  const compressed: T[] = [...systemHead, digestMessage];
  if (!tailAlreadyHasUser && lastDroppedUserMsg) {
    compressed.push(lastDroppedUserMsg);
  }
  for (const grp of keptTail) {
    compressed.push(...grp.items);
  }
  return compressed;
}
