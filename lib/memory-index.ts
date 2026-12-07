import "server-only";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { getBitterDataDir } from "@/lib/mcp-store";
import { scanMemorySafety } from "@/lib/bitter-memory";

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

interface SqliteStatementLike {
  run(...args: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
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
    // Prefer Node's built-in module loader directly so webpack/Next.js standalone never warns
    // or fails to resolve `node:sqlite` inside bundled `.next/standalone/server.js`.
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

function getDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "memory");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "index.db");
}

function openMemoryIndexDb(baseDataDir?: string): SqliteDatabaseLike | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;
  const dbPath = getDbPath(baseDataDir);
  const pool = gMemIdx.__bitterMemoryIndexDbs!;
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`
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
  `);

  pool.set(dbPath, db);
  return db;
}

export function closeMemoryIndexDb(baseDataDir?: string): void {
  const pool = gMemIdx.__bitterMemoryIndexDbs;
  if (!pool) return;
  const dbPath = getDbPath(baseDataDir);
  const existing = pool.get(dbPath);
  if (existing) {
    try {
      existing.close();
    } catch {
      // Ignore close error
    }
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

function buildFtsQuery(rawQuery: string): string {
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

function mapEpisodicRow(r: Record<string, unknown>): EpisodicMemoryRecord {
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

export interface UpsertEpisodicMemoryInput {
  scope?: string;
  category: EpisodicMemoryCategory;
  topicKey?: string;
  title: string;
  content: string;
  confidence?: number;
  sourceTurnId?: string;
  baseDataDir?: string;
}

export interface UpsertEpisodicMemoryResult {
  ok: boolean;
  action: "inserted" | "reinforced" | "superseded" | "rejected" | "unavailable";
  id?: number;
  supersededId?: number;
  reason?: string;
}

/**
 * Inserts or updates an episodic memory in SQLite FTS5 with safety scanning,
 * exact deduplication, and automatic conflict superseding on matching topicKey.
 */
export function upsertEpisodicMemory(
  input: UpsertEpisodicMemoryInput
): UpsertEpisodicMemoryResult {
  const title = (input.title || "").trim().slice(0, 140);
  const content = (input.content || "").trim().slice(0, 1200);
  if (!title || !content) {
    return { ok: false, action: "rejected", reason: "Title and content are required." };
  }
  const safety = scanMemorySafety(`${title}\n${content}`);
  if (!safety.safe) {
    return { ok: false, action: "rejected", reason: safety.reason };
  }

  const db = openMemoryIndexDb(input.baseDataDir);
  if (!db) {
    return { ok: false, action: "unavailable", reason: "node:sqlite unavailable" };
  }

  const scope = (input.scope || "global").trim() || "global";
  const category = input.category;
  const topicKey = normalizeMemoryTopicKey(input.topicKey || title);
  const confidence = Math.min(1, Math.max(0.1, input.confidence ?? 0.8));
  const now = Date.now();

  const existingRows = db
    .prepare(
      `SELECT * FROM episodic_memories
       WHERE scope = ? AND category = ? AND topic_key = ? AND status = 'active'
       ORDER BY last_used_at DESC LIMIT 5`
    )
    .all(scope, category, topicKey)
    .map(mapEpisodicRow);

  // 1. Exact/near-exact reinforcement (avoid duplicate bloat)
  const normContent = content.toLowerCase().replace(/\s+/g, " ");
  const exact = existingRows.find(
    (r) => r.content.toLowerCase().replace(/\s+/g, " ") === normContent
  );
  if (exact) {
    const nextConfidence = Math.min(1, Math.max(exact.confidence, confidence) + 0.03);
    db.prepare(
      `UPDATE episodic_memories
       SET hit_count = hit_count + 1, confidence = ?, last_used_at = ?
       WHERE id = ?`
    ).run(nextConfidence, now, exact.id);
    return { ok: true, action: "reinforced", id: exact.id };
  }

  // 2. Conflict resolution: supersede previous active entry for same scope + category + topicKey
  let supersededId: number | undefined;
  if (
    existingRows.length > 0 &&
    (category === "preference" ||
      category === "decision" ||
      category === "fact" ||
      category === "pitfall" ||
      topicKey.startsWith("repo-rule-"))
  ) {
    const prev = existingRows[0];
    supersededId = prev.id;
    db.prepare(`UPDATE episodic_memories SET status = 'superseded' WHERE id = ?`).run(prev.id);
  }

  const res = db
    .prepare(
      `INSERT INTO episodic_memories
        (scope, category, topic_key, title, content, confidence, hit_count, status, supersedes_id, source_turn_id, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?)`
    )
    .run(
      scope,
      category,
      topicKey,
      title,
      content,
      confidence,
      supersededId ?? null,
      input.sourceTurnId ?? null,
      now,
      now
    );

  // Keep episodic store compact by archiving oldest low-hit episodes beyond 300 active rows
  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM episodic_memories WHERE status = 'active'`)
    .get();
  if (Number(countRow?.cnt ?? 0) > 300) {
    db.prepare(
      `UPDATE episodic_memories SET status = 'archived'
       WHERE id IN (
         SELECT id FROM episodic_memories
         WHERE status = 'active' AND category = 'episode'
         ORDER BY hit_count ASC, last_used_at ASC
         LIMIT 40
       )`
    ).run();
  }

  return {
    ok: true,
    action: supersededId ? "superseded" : "inserted",
    id: Number(res.lastInsertRowid),
    ...(supersededId ? { supersededId } : {}),
  };
}

/**
 * Hybrid FTS5 BM25 + confidence + recency + workspace-scope recall (<5ms).
 */
export function recallRelevantMemories(
  query: string,
  options?: {
    workspaceScope?: string;
    limit?: number;
    baseDataDir?: string;
    touchHits?: boolean;
  }
): EpisodicMemoryRecord[] {
  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];

  const limit = Math.min(Math.max(options?.limit ?? 5, 1), 15);
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return [];

  const wsScope = options?.workspaceScope?.trim() || "";
  const now = Date.now();

  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = db
      .prepare(
        `SELECT m.*, bm25(episodic_memories_fts) AS bm25_rank
         FROM episodic_memories_fts f
         JOIN episodic_memories m ON m.id = f.rowid
         WHERE episodic_memories_fts MATCH ?
           AND m.status = 'active'
           AND (m.scope = 'global' OR m.scope = ?)
         ORDER BY bm25_rank ASC
         LIMIT ?`
      )
      .all(ftsQuery, wsScope || "global", limit * 3);
  } catch {
    return [];
  }

  if (rows.length === 0) return [];

  const scored = rows.map((r) => {
    const rec = mapEpisodicRow(r);
    // SQLite bm25() returns negative values where more negative = better match
    const rawBm25 = Number(r.bm25_rank ?? 0);
    const bm25Norm = Math.min(1, Math.abs(rawBm25) / 10);
    const ageDays = Math.max(0, (now - rec.lastUsedAt) / (1000 * 60 * 60 * 24));
    const recencyBoost = 1 / (1 + ageDays / 14);
    const scopeBoost = wsScope && rec.scope === wsScope ? 1 : 0.4;
    const categoryBoost =
      rec.category === "preference" || rec.category === "pitfall" ? 0.12 : 0;
    const score =
      bm25Norm * 0.5 +
      rec.confidence * 0.22 +
      recencyBoost * 0.16 +
      scopeBoost * 0.12 +
      categoryBoost;
    return { ...rec, score };
  });

  scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const top = scored.slice(0, limit);

  if (options?.touchHits !== false && top.length > 0) {
    const stmt = db.prepare(
      `UPDATE episodic_memories SET hit_count = hit_count + 1, last_used_at = ? WHERE id = ?`
    );
    for (const item of top) {
      stmt.run(now, item.id);
    }
  }

  return top;
}

/**
 * Lists active memories strictly scoped to one workspace/repo whose `topic_key`
 * matches a prefix (e.g. `repo-rule-`). Uses the indexed `(scope, status, last_used_at)`
 * path so turn-start operational briefs stay <1ms and never leak across unrelated repos.
 */
export function listScopedMemoriesByTopicPrefix(
  scope: string,
  topicPrefix: string,
  options?: {
    limit?: number;
    baseDataDir?: string;
  }
): EpisodicMemoryRecord[] {
  const cleanScope = (scope || "").trim();
  const cleanPrefix = (topicPrefix || "").trim();
  if (!cleanScope || !cleanPrefix) return [];

  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];

  const limit = Math.min(Math.max(options?.limit ?? 12, 1), 50);
  const escapedPrefix = cleanPrefix.replace(/[\\%_]/g, "\\$&");
  try {
    const rows = db
      .prepare(
        `SELECT * FROM episodic_memories
         WHERE scope = ?
           AND status = 'active'
           AND topic_key LIKE ? ESCAPE '\\'
         ORDER BY hit_count DESC, confidence DESC, last_used_at DESC
         LIMIT ?`
      )
      .all(cleanScope, `${escapedPrefix}%`, limit);
    return rows.map(mapEpisodicRow);
  } catch {
    return [];
  }
}

export function deleteEpisodicMemoryById(id: string | number, baseDataDir?: string): boolean {
  const numId = typeof id === "number" ? id : Number(String(id || "").trim());
  if (!Number.isFinite(numId) || numId <= 0) return false;
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return false;
  try {
    const res = db
      .prepare(`UPDATE episodic_memories SET status = 'superseded', last_used_at = ? WHERE id = ?`)
      .run(Date.now(), Math.floor(numId)) as { changes?: number };
    return (res?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

export function buildEpisodicMemoryPromptBlock(
  query: string,
  workspaceScope?: string,
  baseDataDir?: string
): { block: string; count: number } {
  const recalled = recallRelevantMemories(query, {
    workspaceScope,
    limit: 5,
    baseDataDir,
    touchHits: true,
  });
  if (recalled.length === 0) return { block: "", count: 0 };

  const lines: string[] = [];
  let totalChars = 0;
  for (const m of recalled) {
    const scopeTag = m.scope === "global" ? "global" : "workspace";
    const line = `- [${m.category}/${scopeTag}] ${m.title}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 260)}`;
    if (totalChars + line.length > 1500) break;
    lines.push(line);
    totalChars += line.length;
  }
  if (lines.length === 0) return { block: "", count: 0 };

  return {
    block: [
      "<recalled_episodic_memory>",
      "Verified relevant memories recalled from prior sessions (apply preferences/pitfalls automatically):",
      ...lines,
      "</recalled_episodic_memory>",
    ].join("\n"),
    count: lines.length,
  };
}

/**
 * Records skill execution telemetry and automatically flags chronically failing skills
 * (`consecutiveFailures >= 3` or `< 25%` success rate after 5+ runs) for suppression/refinement.
 */
export function recordSkillOutcome(input: {
  skillName: string;
  outcome: "success" | "failure" | "correction";
  durationMs?: number;
  error?: string;
  baseDataDir?: string;
}): SkillTelemetryRecord | null {
  const skillName = (input.skillName || "").trim();
  if (!skillName) return null;
  const db = openMemoryIndexDb(input.baseDataDir);
  if (!db) return null;

  const now = Date.now();
  const dur = Math.max(0, Math.round(input.durationMs ?? 0));
  const cur = db
    .prepare(`SELECT * FROM skill_telemetry WHERE skill_name = ?`)
    .get(skillName);

  const prevRuns = Number(cur?.runs ?? 0);
  const prevSuccesses = Number(cur?.successes ?? 0);
  const prevFailures = Number(cur?.failures ?? 0);
  const prevCorrections = Number(cur?.corrections ?? 0);
  const prevConsec = Number(cur?.consecutive_failures ?? 0);
  const prevDur = Number(cur?.total_duration_ms ?? 0);

  const runs = prevRuns + 1;
  const successes = prevSuccesses + (input.outcome === "success" ? 1 : 0);
  const failures = prevFailures + (input.outcome === "failure" ? 1 : 0);
  const corrections = prevCorrections + (input.outcome === "correction" ? 1 : 0);
  const consecutiveFailures =
    input.outcome === "success" ? 0 : prevConsec + 1;
  const totalDurationMs = prevDur + dur;
  const successRate = runs > 0 ? successes / runs : 1;
  const autoDisabled =
    input.outcome === "success"
      ? 0
      : consecutiveFailures >= 3 || (runs >= 5 && successRate < 0.25)
        ? 1
        : Number(cur?.auto_disabled ?? 0);

  db.prepare(
    `INSERT INTO skill_telemetry
      (skill_name, runs, successes, failures, corrections, consecutive_failures, total_duration_ms, last_outcome, last_error, last_used_at, auto_disabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(skill_name) DO UPDATE SET
      runs = excluded.runs,
      successes = excluded.successes,
      failures = excluded.failures,
      corrections = excluded.corrections,
      consecutive_failures = excluded.consecutive_failures,
      total_duration_ms = excluded.total_duration_ms,
      last_outcome = excluded.last_outcome,
      last_error = excluded.last_error,
      last_used_at = excluded.last_used_at,
      auto_disabled = excluded.auto_disabled`
  ).run(
    skillName,
    runs,
    successes,
    failures,
    corrections,
    consecutiveFailures,
    totalDurationMs,
    input.outcome,
    input.error ? input.error.slice(0, 240) : null,
    now,
    autoDisabled
  );

  return {
    skillName,
    runs,
    successes,
    failures,
    corrections,
    consecutiveFailures,
    avgDurationMs: Math.round(totalDurationMs / Math.max(1, runs)),
    successRate,
    lastOutcome: input.outcome,
    lastError: input.error ? input.error.slice(0, 240) : null,
    lastUsedAt: now,
    autoDisabled: autoDisabled === 1,
  };
}

export function getSuppressedSkillNames(baseDataDir?: string): Set<string> {
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return new Set();
  const rows = db
    .prepare(`SELECT skill_name FROM skill_telemetry WHERE auto_disabled = 1`)
    .all();
  return new Set(rows.map((r) => String(r.skill_name || "")).filter(Boolean));
}

export function recordTurnLesson(input: {
  turnId: string;
  conversationId: string;
  workspaceScope: string;
  turnMode: string;
  summary: string;
  lesson: string;
  distilledSkill?: string | null;
  baseDataDir?: string;
}): boolean {
  const db = openMemoryIndexDb(input.baseDataDir);
  if (!db) return false;
  const safety = scanMemorySafety(`${input.summary}\n${input.lesson}`);
  if (!safety.safe) return false;
  try {
    db.prepare(
      `INSERT OR REPLACE INTO turn_lessons
        (turn_id, conversation_id, workspace_scope, turn_mode, summary, lesson, distilled_skill, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      input.turnId,
      input.conversationId,
      input.workspaceScope,
      input.turnMode,
      input.summary.slice(0, 260),
      input.lesson.slice(0, 1200),
      input.distilledSkill ?? null,
      Date.now()
    );
    return true;
  } catch {
    return false;
  }
}

export function getMemoryAndSkillStats(baseDataDir?: string): {
  activeMemories: number;
  supersededMemories: number;
  lessonsCount: number;
  recentMemories: EpisodicMemoryRecord[];
  skillTelemetry: SkillTelemetryRecord[];
  recentLessons: TurnLessonRecord[];
} {
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) {
    return {
      activeMemories: 0,
      supersededMemories: 0,
      lessonsCount: 0,
      recentMemories: [],
      skillTelemetry: [],
      recentLessons: [],
    };
  }

  const activeRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM episodic_memories WHERE status = 'active'`)
    .get();
  const supersededRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM episodic_memories WHERE status = 'superseded'`)
    .get();
  const lessonsRow = db.prepare(`SELECT COUNT(*) AS cnt FROM turn_lessons`).get();

  const recentMemories = db
    .prepare(
      `SELECT * FROM episodic_memories
       WHERE status = 'active'
       ORDER BY last_used_at DESC LIMIT 20`
    )
    .all()
    .map(mapEpisodicRow);

  const skillTelemetry = db
    .prepare(`SELECT * FROM skill_telemetry ORDER BY runs DESC, last_used_at DESC LIMIT 30`)
    .all()
    .map((r) => {
      const runs = Number(r.runs ?? 0);
      const successes = Number(r.successes ?? 0);
      const totalDur = Number(r.total_duration_ms ?? 0);
      return {
        skillName: String(r.skill_name || ""),
        runs,
        successes,
        failures: Number(r.failures ?? 0),
        corrections: Number(r.corrections ?? 0),
        consecutiveFailures: Number(r.consecutive_failures ?? 0),
        avgDurationMs: Math.round(totalDur / Math.max(1, runs)),
        successRate: runs > 0 ? successes / runs : 1,
        lastOutcome: r.last_outcome == null ? null : String(r.last_outcome),
        lastError: r.last_error == null ? null : String(r.last_error),
        lastUsedAt: Number(r.last_used_at ?? 0),
        autoDisabled: Number(r.auto_disabled ?? 0) === 1,
      };
    });

  const recentLessons = db
    .prepare(`SELECT * FROM turn_lessons ORDER BY created_at DESC LIMIT 15`)
    .all()
    .map((r) => ({
      id: Number(r.id),
      turnId: String(r.turn_id || ""),
      conversationId: String(r.conversation_id || ""),
      workspaceScope: String(r.workspace_scope || "global"),
      turnMode: String(r.turn_mode || "general"),
      summary: String(r.summary || ""),
      lesson: String(r.lesson || ""),
      distilledSkill: r.distilled_skill == null ? null : String(r.distilled_skill),
      createdAt: Number(r.created_at ?? 0),
    }));

  return {
    activeMemories: Number(activeRow?.cnt ?? 0),
    supersededMemories: Number(supersededRow?.cnt ?? 0),
    lessonsCount: Number(lessonsRow?.cnt ?? 0),
    recentMemories,
    skillTelemetry,
    recentLessons,
  };
}
