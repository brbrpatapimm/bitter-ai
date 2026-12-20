import "server-only";
import type OpenAI from "openai";
import { execFileSync } from "node:child_process";
import type { PersistedSubagentSession, SubagentPreset } from "./types";

const trackedFileCountCache = new Map<string, { count: number; ts: number }>();

/**
 * Fast 60s-cached Git tracked-file counter (~25ms on 6,000+ file repos) used to trigger
 * automatic parallel Fast-Scout on giant repositories without scanning directories in JS.
 */
export function countTrackedRepoFiles(cwd: string): number {
  const clean = (cwd || "").trim();
  if (!clean) return 0;
  const cached = trackedFileCountCache.get(clean);
  if (cached && Date.now() - cached.ts < 60_000) return cached.count;
  try {
    const out = execFileSync("git", ["ls-files"], {
      cwd: clean,
      encoding: "utf8",
      timeout: 3_000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const count = out ? out.split(/\r?\n/).filter(Boolean).length : 0;
    trackedFileCountCache.set(clean, { count, ts: Date.now() });
    return count;
  } catch {
    trackedFileCountCache.set(clean, { count: 0, ts: Date.now() });
    return 0;
  }
}

/**
 * Enforces strict Context Firewall compression on sub-agent return payloads so parent
 * coordinator context stays crisp and high-signal.
 */
export function compressSubagentOutput(summary: string, maxChars = 2_800): string {
  const clean = (summary || "").trim();
  if (!clean || clean.length <= maxChars) return clean;
  const head = clean.slice(0, Math.floor(maxChars * 0.72)).trimEnd();
  const tail = clean.slice(-Math.floor(maxChars * 0.22)).trimStart();
  return `${head}\n... [compressed ${clean.length - head.length - tail.length} middle chars for parent context purity] ...\n${tail}`;
}

const SUBAGENT_SESSION_TTL_MS = 30 * 60_000;
const SUBAGENT_SESSION_MAX = 40;
const persistedSubagentSessions = new Map<string, PersistedSubagentSession>();

function pruneSubagentSessions(now = Date.now()): void {
  for (const [key, sess] of persistedSubagentSessions.entries()) {
    if (now - sess.lastUsedAt > SUBAGENT_SESSION_TTL_MS) {
      persistedSubagentSessions.delete(key);
    }
  }
  while (persistedSubagentSessions.size > SUBAGENT_SESSION_MAX) {
    const oldestKey = persistedSubagentSessions.keys().next().value;
    if (!oldestKey) break;
    persistedSubagentSessions.delete(oldestKey);
  }
}

export function saveSubagentSession(session: PersistedSubagentSession): void {
  persistedSubagentSessions.delete(session.id);
  persistedSubagentSessions.set(session.id, { ...session, lastUsedAt: Date.now() });
  pruneSubagentSessions();
}

export function getSubagentSession(subagentId: string): PersistedSubagentSession | null {
  pruneSubagentSessions();
  const sess = persistedSubagentSessions.get(subagentId.trim());
  if (!sess) return null;
  sess.lastUsedAt = Date.now();
  return sess;
}

export function listSubagentSessions(): Array<{
  id: string;
  role: string;
  preset: SubagentPreset;
  messageCount: number;
}> {
  pruneSubagentSessions();
  return Array.from(persistedSubagentSessions.values()).map((s) => ({
    id: s.id,
    role: s.role,
    preset: s.preset,
    messageCount: s.messages.length,
  }));
}

/**
 * Trims subagent history to at most `maxCount` messages while preserving `messages[0]`
 * (system prompt) and never splitting an `assistant(tool_calls)` from its `tool` replies.
 */
export function trimSubagentMessagesAtomically(
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[],
  maxCount = 28
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  if (messages.length <= maxCount) return messages;
  const hasLeadingSystem = messages[0]?.role === "system";
  const head = hasLeadingSystem ? [messages[0]] : [];
  const rest = hasLeadingSystem ? messages.slice(1) : messages;

  const groups: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] = [];
  for (let i = 0; i < rest.length; i++) {
    const msg = rest[i];
    if (
      msg.role === "assistant" &&
      "tool_calls" in msg &&
      Array.isArray(msg.tool_calls) &&
      msg.tool_calls.length > 0
    ) {
      const grp: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [msg];
      while (i + 1 < rest.length && rest[i + 1].role === "tool") {
        grp.push(rest[++i]);
      }
      groups.push(grp);
    } else if (msg.role === "tool") {
      if (groups.length > 0) groups[groups.length - 1].push(msg);
    } else {
      groups.push([msg]);
    }
  }

  const budget = Math.max(2, maxCount - head.length);
  const kept: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] = [];
  let count = 0;
  for (let g = groups.length - 1; g >= 0; g--) {
    const grp = groups[g];
    if (count + grp.length > budget && kept.length > 0) break;
    kept.push(grp);
    count += grp.length;
  }
  kept.reverse();
  return [...head, ...kept.flat()];
}
