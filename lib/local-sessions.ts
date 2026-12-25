import "server-only";
import fs from "fs";
import path from "path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { readJsonFileSync } from "@/lib/local-fs/json-file";

export interface LocalSessionMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  modelUsed?: string | null;
  toolSummary?: Array<{
    kind?: string;
    name?: string;
    path?: string;
    command?: string;
    status?: string;
    exitCode?: number;
    steps?: Array<{ title: string; status: string }>;
  }>;
  createdAt: string;
}

export interface LocalSessionRecord {
  id: string;
  title: string;
  workspaceCwd?: string;
  createdAt: string;
  updatedAt: string;
  messages: LocalSessionMessage[];
}

export interface LocalSessionSummary {
  id: string;
  title: string;
  workspaceCwd?: string;
  messageCount: number;
  lastModel?: string | null;
  createdAt: string;
  updatedAt: string;
  lastSnippet: string;
}

const MAX_LOCAL_SESSIONS = 60;

function getSessionsDir(): string {
  const dir = path.join(getBitterDataDir(), "sessions");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getSessionFilePath(conversationId: string): string {
  const safeId = conversationId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  return path.join(getSessionsDir(), `${safeId || "default"}.json`);
}

function summarizeToolCallsForLocalMirror(
  rawToolCalls: unknown
): LocalSessionMessage["toolSummary"] {
  if (!Array.isArray(rawToolCalls) || rawToolCalls.length === 0) return undefined;
  const MAX_TOOL_SUMMARY = 120;
  const sliced =
    rawToolCalls.length <= MAX_TOOL_SUMMARY
      ? rawToolCalls
      : [...rawToolCalls.slice(0, 75), ...rawToolCalls.slice(-(MAX_TOOL_SUMMARY - 75))];
  return sliced.map((item) => {
    const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const summary: NonNullable<LocalSessionMessage["toolSummary"]>[number] = {
      kind: typeof rec.kind === "string" ? rec.kind : undefined,
      name: typeof rec.name === "string" ? rec.name : undefined,
      path: typeof rec.path === "string" ? rec.path : undefined,
      command:
        typeof rec.command === "string" ? rec.command.replace(/\s+/g, " ").trim().slice(0, 180) : undefined,
      status: typeof rec.status === "string" ? rec.status : undefined,
      exitCode: typeof rec.exitCode === "number" ? rec.exitCode : undefined,
    };
    if (rec.kind === "plan" && Array.isArray(rec.steps)) {
      summary.steps = rec.steps
        .filter((s): s is { title: string; status: string } => Boolean(s && typeof s === "object"))
        .map((s) => ({ title: String(s.title ?? ""), status: String(s.status ?? "pending") }));
    }
    return summary;
  });
}

function pruneOldLocalSessions(): void {
  try {
    const dir = getSessionsDir();
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        const full = path.join(dir, f);
        const mtime = fs.statSync(full).mtimeMs;
        return { full, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);

    for (const stale of files.slice(MAX_LOCAL_SESSIONS)) {
      try {
        fs.unlinkSync(stale.full);
      } catch {
        // Ignore cleanup failure
      }
    }
  } catch {
    // Ignore pruning errors
  }
}

/**
 * Mirrors a Bitter AI user or assistant turn to `~/.bitter-ai/sessions/<id>.json`
 * so local MCP clients (like Antigravity) can inspect recent conversations offline
 * with zero external OAuth or Supabase dependency.
 */
export function recordLocalSessionMessage(opts: {
  conversationId: string;
  title?: string;
  workspaceCwd?: string;
  message: {
    id?: string;
    role: "user" | "assistant";
    content: string;
    modelUsed?: string | null;
    toolCalls?: unknown;
    createdAt?: string;
  };
}): void {
  if (!opts.conversationId) return;
  try {
    const filePath = getSessionFilePath(opts.conversationId);
    const now = opts.message.createdAt || new Date().toISOString();
    let record: LocalSessionRecord;

    if (fs.existsSync(filePath)) {
      record = readJsonFileSync<LocalSessionRecord>(filePath);
    } else {
      record = {
        id: opts.conversationId,
        title: (opts.title || opts.message.content || "Conversation").replace(/\s+/g, " ").trim().slice(0, 120),
        workspaceCwd: opts.workspaceCwd,
        createdAt: now,
        updatedAt: now,
        messages: [],
      };
    }

    if (opts.workspaceCwd && !record.workspaceCwd) {
      record.workspaceCwd = opts.workspaceCwd;
    }
    if (opts.title && (!record.title || record.title === "Conversation")) {
      record.title = opts.title.replace(/\s+/g, " ").trim().slice(0, 120);
    }

    const msgId = opts.message.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const entry: LocalSessionMessage = {
      id: msgId,
      role: opts.message.role,
      content: (opts.message.content || "").slice(0, 64_000),
      ...(opts.message.modelUsed !== undefined ? { modelUsed: opts.message.modelUsed } : {}),
      toolSummary: summarizeToolCallsForLocalMirror(opts.message.toolCalls),
      createdAt: now,
    };

    const existingIdx = record.messages.findIndex((m) => m.id === msgId);
    if (existingIdx >= 0) {
      record.messages[existingIdx] = entry;
    } else {
      record.messages.push(entry);
    }
    if (record.messages.length > 80) {
      record.messages = record.messages.slice(-80);
    }
    record.updatedAt = now;

    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), "utf8");
    pruneOldLocalSessions();
  } catch {
    // Non-fatal local mirror
  }
}

/**
 * Truncates mirrored messages in `~/.bitter-ai/sessions/<id>.json` when the user
 * rewinds ("Undo to this point") or clears a conversation so offline inspection matches DB.
 */
export function truncateLocalSessionMessages(
  conversationId: string,
  keepCount: number
): void {
  if (!conversationId) return;
  try {
    const filePath = getSessionFilePath(conversationId);
    if (!fs.existsSync(filePath)) return;
    const record = readJsonFileSync<LocalSessionRecord>(filePath);
    const safeKeep = Math.max(0, Math.floor(keepCount));
    record.messages = Array.isArray(record.messages)
      ? record.messages.slice(0, safeKeep)
      : [];
    record.updatedAt = new Date().toISOString();
    writeFileAtomicSync(filePath, JSON.stringify(record, null, 2));
  } catch {
    // Non-fatal local mirror
  }
}

export function listLocalSessions(limit = 15): LocalSessionSummary[] {
  try {
    const dir = getSessionsDir();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    const summaries: LocalSessionSummary[] = [];

    for (const f of files) {
      try {
        const rec = readJsonFileSync<LocalSessionRecord>(path.join(dir, f));
        const lastMsg = rec.messages[rec.messages.length - 1];
        const lastAssistant = [...rec.messages].reverse().find((m) => m.role === "assistant");
        summaries.push({
          id: rec.id,
          title: rec.title || "(untitled)",
          workspaceCwd: rec.workspaceCwd,
          messageCount: rec.messages.length,
          lastModel: lastAssistant?.modelUsed ?? null,
          createdAt: rec.createdAt,
          updatedAt: rec.updatedAt,
          lastSnippet: (lastMsg?.content || "").replace(/\s+/g, " ").trim().slice(0, 180),
        });
      } catch {
        // Ignore malformed file
      }
    }

    return summaries
      .sort((a, b) => Date.parse(b.updatedAt || "0") - Date.parse(a.updatedAt || "0"))
      .slice(0, Math.min(Math.max(limit, 1), 50));
  } catch {
    return [];
  }
}

export function readLocalSession(conversationIdOrLatest = "latest"): LocalSessionRecord | null {
  try {
    let targetId = conversationIdOrLatest.trim();
    if (!targetId || targetId.toLowerCase() === "latest") {
      const list = listLocalSessions(1);
      if (list.length === 0) return null;
      targetId = list[0].id;
    }
    const filePath = getSessionFilePath(targetId);
    if (!fs.existsSync(filePath)) return null;
    return readJsonFileSync<LocalSessionRecord>(filePath);
  } catch {
    return null;
  }
}
