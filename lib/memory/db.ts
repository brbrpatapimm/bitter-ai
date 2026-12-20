import "server-only";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { getBitterDataDir } from "@/lib/mcp-store";

export type EpisodicMemoryCategory =
  | "preference"
  | "fact"
  | "pitfall"
  | "workflow"
  | "decision"
  | "episode";

export interface EpisodicMemoryRecord {
  id: number;
  scope: string;
  category: EpisodicMemoryCategory;
  topicKey: string;
  title: string;
  content: string;
  confidence: number;
  hitCount: number;
  status: "active" | "superseded" | "archived";
  supersedesId: number | null;
  sourceTurnId: string | null;
  createdAt: number;
  lastUsedAt: number;
  score?: number;
}

export interface SkillTelemetryRecord {
  skillName: string;
  runs: number;
  successes: number;
  failures: number;
  corrections: number;
  consecutiveFailures: number;
  avgDurationMs: number;
  successRate: number;
  lastOutcome: string | null;
  lastError: string | null;
  lastUsedAt: number;
  autoDisabled: boolean;
}

export interface TurnLessonRecord {
  id: number;
  turnId: string;
  conversationId: string;
  workspaceScope: string;
  turnMode: string;
  summary: string;
  lesson: string;
  distilledSkill: string | null;
  createdAt: number;
}

export interface SqliteStatementLike {
  run(...args: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface SqliteModuleLike {
  DatabaseSync: new (filePath: string) => SqliteDatabaseLike;
}

const gMemIdx = globalThis as unknown as {
  __bitterMemoryIndexDbs?: Map<string, SqliteDatabaseLike>;
};
if (!gMemIdx.__bitterMemoryIndexDbs) {
  gMemIdx.__bitterMemoryIndexDbs = new Map<string, SqliteDatabaseLike>();
}

let cachedSqliteMod: SqliteModuleLike | null | undefined;

function loadNodeSqlite(): SqliteModuleLike | null {
  if (cachedSqliteMod !== undefined) return cachedSqliteMod;
  try {
    const getBuiltin = (
      process as unknown as { getBuiltinModule?: (id: string) => unknown }
    ).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const builtin = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (builtin && typeof builtin.DatabaseSync === "function") {
        cachedSqliteMod = builtin;
        return cachedSqliteMod;
      }
    }
  } catch {
    // Try secondary createRequire fallback below
  }
  try {
    const req = createRequire(import.meta.url);
    const modName = ["node", "sqlite"].join(":");
    const mod = req(modName) as SqliteModuleLike;
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedSqliteMod = mod;
      return cachedSqliteMod;
    }
  } catch {
    // Fallback if runtime lacks built-in node:sqlite
  }
  cachedSqliteMod = null;
  return null;
}

const MEMORY_SCHEMA_SQL = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 3000;

  CREATE TABLE IF NOT EXISTS episodic_memories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    category TEXT NOT NULL,
    topic_key TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.8,
    hit_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    supersedes_id INTEGER,
    source_turn_id TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_ep_mem_scope_status
    ON episodic_memories (scope, status, last_used_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ep_mem_topic
    ON episodic_memories (scope, category, topic_key, status);

  CREATE VIRTUAL TABLE IF NOT EXISTS episodic_memories_fts USING fts5(
    title,
    content,
    topic_key,
    content='episodic_memories',
    content_rowid='id',
    tokenize='unicode61'
  );

  CREATE TRIGGER IF NOT EXISTS ep_mem_ai AFTER INSERT ON episodic_memories BEGIN
    INSERT INTO episodic_memories_fts(rowid, title, content, topic_key)
    VALUES (new.id, new.title, new.content, new.topic_key);
  END;

  CREATE TRIGGER IF NOT EXISTS ep_mem_ad AFTER DELETE ON episodic_memories BEGIN
    INSERT INTO episodic_memories_fts(episodic_memories_fts, rowid, title, content, topic_key)
    VALUES ('delete', old.id, old.title, old.content, old.topic_key);
  END;

  CREATE TRIGGER IF NOT EXISTS ep_mem_au AFTER UPDATE ON episodic_memories BEGIN
    INSERT INTO episodic_memories_fts(episodic_memories_fts, rowid, title, content, topic_key)
    VALUES ('delete', old.id, old.title, old.content, old.topic_key);
    INSERT INTO episodic_memories_fts(rowid, title, content, topic_key)
    VALUES (new.id, new.title, new.content, new.topic_key);
  END;

  CREATE TABLE IF NOT EXISTS skill_telemetry (
    skill_name TEXT PRIMARY KEY,
    runs INTEGER NOT NULL DEFAULT 0,
    successes INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    corrections INTEGER NOT NULL DEFAULT 0,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    total_duration_ms INTEGER NOT NULL DEFAULT 0,
    last_outcome TEXT,
    last_error TEXT,
    last_used_at INTEGER NOT NULL,
    auto_disabled INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS turn_lessons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id TEXT UNIQUE,
    conversation_id TEXT,
    workspace_scope TEXT,
    turn_mode TEXT,
    summary TEXT NOT NULL,
    lesson TEXT NOT NULL,
    distilled_skill TEXT,
    created_at INTEGER NOT NULL
  );
`;

function getDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "memory");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "index.db");
}

export function openMemoryIndexDb(baseDataDir?: string): SqliteDatabaseLike | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;
  const dbPath = getDbPath(baseDataDir);
  const pool = gMemIdx.__bitterMemoryIndexDbs!;
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(MEMORY_SCHEMA_SQL);
  pool.set(dbPath, db);
  return db;
}

export function closeMemoryIndexDb(baseDataDir?: string): void {
  const pool = gMemIdx.__bitterMemoryIndexDbs;
  if (!pool) return;
  const dbPath = getDbPath(baseDataDir);
  const existing = pool.get(dbPath);
  if (existing) {
    try { existing.close(); } catch { /* ignore */ }
    pool.delete(dbPath);
  }
}

const STOPWORDS = new Set([
  "yang", "dan", "untuk", "dari", "dengan", "atau", "tidak", "bisa", "akan",
  "sudah", "belum", "saya", "kamu", "anda", "kita", "ini", "itu", "pada",
  "the", "and", "for", "with", "from", "that", "this", "what", "how", "why",
  "are", "was", "were", "can", "will", "about", "into", "please", "tolong",
  "coba", "buat", "bikin", "jadi", "kalau", "karena", "agar", "biar",
]);

export function normalizeMemoryTopicKey(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t))
    .slice(0, 6);
  return tokens.join("-") || "general";
}

export function buildFtsQuery(rawQuery: string): string {
  const tokens = Array.from(
    new Set(
      rawQuery
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 2 && !STOPWORDS.has(t))
    )
  ).slice(0, 10);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `"${t.replace(/"/g, "")}"*`).join(" OR ");
}

export function mapEpisodicRow(r: Record<string, unknown>): EpisodicMemoryRecord {
  return {
    id: Number(r.id),
    scope: String(r.scope || "global"),
    category: String(r.category || "fact") as EpisodicMemoryCategory,
    topicKey: String(r.topic_key || ""),
    title: String(r.title || ""),
    content: String(r.content || ""),
    confidence: Number(r.confidence ?? 0.8),
    hitCount: Number(r.hit_count ?? 0),
    status: String(r.status || "active") as EpisodicMemoryRecord["status"],
    supersedesId: r.supersedes_id == null ? null : Number(r.supersedes_id),
    sourceTurnId: r.source_turn_id == null ? null : String(r.source_turn_id),
    createdAt: Number(r.created_at ?? 0),
    lastUsedAt: Number(r.last_used_at ?? 0),
  };
}
