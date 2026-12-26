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

export type EpisodicMemoryKind = "preference" | "fact" | "hypothesis";

export type EpisodicMemorySource = "user_confirmed" | "code_verified" | "inferred";

export interface EpisodicMemoryRecord {
  id: number;
  scope: string;
  category: EpisodicMemoryCategory;
  memoryKind: EpisodicMemoryKind;
  sourceKind: EpisodicMemorySource;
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
  confirmedAt: number | null;
  expiresAt: number | null;
  filePath: string | null;
  fileHash: string | null;
  versionHash?: string;
  needsReview?: boolean;
  score?: number;
  recallReason?: string;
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
    memory_kind TEXT NOT NULL DEFAULT 'fact',
    source_kind TEXT NOT NULL DEFAULT 'inferred',
    topic_key TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 0.8,
    hit_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    supersedes_id INTEGER,
    source_turn_id TEXT,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    confirmed_at INTEGER,
    expires_at INTEGER,
    file_path TEXT,
    file_hash TEXT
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

  CREATE TABLE IF NOT EXISTS episodic_scope_generations (
    scope TEXT PRIMARY KEY,
    generation INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS episodic_deletion_tombstones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    topic_hash TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    scope_generation INTEGER NOT NULL DEFAULT 1,
    deleted_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_ep_tombstones_scope_topic
    ON episodic_deletion_tombstones (scope, topic_hash);
  CREATE INDEX IF NOT EXISTS idx_ep_tombstones_scope_content
    ON episodic_deletion_tombstones (scope, content_hash);
`;

function getDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "memory");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "index.db");
}

const EPISODIC_MIGRATION_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: "memory_kind", ddl: "TEXT NOT NULL DEFAULT 'fact'" },
  { name: "source_kind", ddl: "TEXT NOT NULL DEFAULT 'inferred'" },
  { name: "confirmed_at", ddl: "INTEGER" },
  { name: "expires_at", ddl: "INTEGER" },
  { name: "file_path", ddl: "TEXT" },
  { name: "file_hash", ddl: "TEXT" },
];

function ensureEpisodicColumns(db: SqliteDatabaseLike): void {
  const existingCols = new Set(
    db
      .prepare("PRAGMA table_info(episodic_memories)")
      .all()
      .map((row) => String(row.name || ""))
  );
  for (const col of EPISODIC_MIGRATION_COLUMNS) {
    if (!existingCols.has(col.name)) {
      db.exec(`ALTER TABLE episodic_memories ADD COLUMN ${col.name} ${col.ddl}`);
    }
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_ep_mem_file_scope
     ON episodic_memories (scope, file_path, status)`
  );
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
  ensureEpisodicColumns(db);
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

export function shrinkMemoryIndexMemory(): number {
  const pool = gMemIdx.__bitterMemoryIndexDbs;
  if (!pool) return 0;
  let shrunk = 0;
  for (const db of pool.values()) {
    try {
      db.exec("PRAGMA shrink_memory;");
      shrunk += 1;
    } catch {
      // Non-fatal
    }
  }
  return shrunk;
}

const STOPWORDS = new Set([
  "yang", "dan", "untuk", "dari", "dengan", "atau", "tidak", "bisa", "akan",
  "sudah", "belum", "saya", "kamu", "anda", "kita", "ini", "itu", "pada",
  "the", "and", "for", "with", "from", "that", "this", "what", "how", "why",
  "are", "was", "were", "can", "will", "about", "into", "please", "tolong",
  "coba", "buat", "bikin", "jadi", "kalau", "karena", "agar", "biar",
  "file", "files", "add", "write", "read", "code", "get", "set", "run",
  "use", "using", "used", "new", "make", "help", "helper", "function",
  "should", "which", "where", "when", "two",
  "in", "to", "on", "of", "at", "by", "is", "it", "be", "as", "or", "an", "do", "if",
  "di", "ke", "ya",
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

export function inferDefaultMemoryKind(category: EpisodicMemoryCategory): EpisodicMemoryKind {
  if (category === "preference") return "preference";
  if (category === "episode") return "hypothesis";
  return "fact";
}

function normalizeMemoryKind(raw: unknown, category: EpisodicMemoryCategory): EpisodicMemoryKind {
  if (raw === "preference" || raw === "fact" || raw === "hypothesis") return raw;
  return inferDefaultMemoryKind(category);
}

function normalizeMemorySource(raw: unknown): EpisodicMemorySource {
  if (raw === "user_confirmed" || raw === "code_verified" || raw === "inferred") return raw;
  return "inferred";
}

export function mapEpisodicRow(r: Record<string, unknown>): EpisodicMemoryRecord {
  const category = String(r.category || "fact") as EpisodicMemoryCategory;
  return {
    id: Number(r.id),
    scope: String(r.scope || "global"),
    category,
    memoryKind: normalizeMemoryKind(r.memory_kind, category),
    sourceKind: normalizeMemorySource(r.source_kind),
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
    confirmedAt: r.confirmed_at == null ? null : Number(r.confirmed_at),
    expiresAt: r.expires_at == null ? null : Number(r.expires_at),
    filePath: r.file_path == null ? null : String(r.file_path),
    fileHash: r.file_hash == null ? null : String(r.file_hash),
  };
}
