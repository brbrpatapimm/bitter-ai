import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  MAX_PROMPT_QUEUE_CHARS,
  MAX_PROMPT_QUEUE_ITEMS,
  type PromptQueueItem,
  type PromptQueueItemStatus,
} from "@/lib/prompt-queue";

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

const gQueueDb = globalThis as unknown as {
  __bitterPromptQueueDbs?: Map<string, SqliteDatabaseLike>;
};
if (!gQueueDb.__bitterPromptQueueDbs) {
  gQueueDb.__bitterPromptQueueDbs = new Map();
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
    // Fallback below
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
    // Runtime without node:sqlite
  }
  cachedSqliteMod = null;
  return null;
}

function getQueueDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "queue");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "prompt-queue.db");
}

function openPromptQueueDb(baseDataDir?: string): SqliteDatabaseLike | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;
  const dbPath = getQueueDbPath(baseDataDir);
  const pool = gQueueDb.__bitterPromptQueueDbs!;
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 1000;
    PRAGMA journal_size_limit = 8388608;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS prompt_queue (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      position INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','sending','sent','cancelled')),
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_prompt_queue_conv_status_pos
      ON prompt_queue(conversation_id, status, position, created_at);
  `);

  pool.set(dbPath, db);
  return db;
}

function rowToQueueItem(row: Record<string, unknown>): PromptQueueItem {
  const rawStatus = String(row.status ?? "pending");
  const status: PromptQueueItemStatus =
    rawStatus === "sending" || rawStatus === "sent" || rawStatus === "cancelled"
      ? rawStatus
      : "pending";
  return {
    id: String(row.id ?? ""),
    conversationId: String(row.conversation_id ?? ""),
    prompt: String(row.prompt ?? ""),
    position: Number(row.position ?? 0),
    status,
    createdAt: Number(row.created_at ?? Date.now()),
  };
}

function compactPendingPositions(db: SqliteDatabaseLike, conversationId: string): void {
  const rows = db
    .prepare(
      `SELECT id FROM prompt_queue
       WHERE conversation_id = ? AND status = 'pending'
       ORDER BY position ASC, created_at ASC`
    )
    .all(conversationId);
  const updateStmt = db.prepare(
    `UPDATE prompt_queue SET position = ? WHERE id = ? AND conversation_id = ?`
  );
  rows.forEach((row, idx) => {
    updateStmt.run(idx, String(row.id), conversationId);
  });
}

export function listPromptQueueInDb(
  conversationId: string,
  options?: { includeSending?: boolean; baseDataDir?: string }
): PromptQueueItem[] {
  const db = openPromptQueueDb(options?.baseDataDir);
  if (!db) return [];
  const sql = options?.includeSending
    ? `SELECT id, conversation_id, prompt, position, status, created_at
       FROM prompt_queue
       WHERE conversation_id = ? AND status IN ('pending', 'sending')
       ORDER BY position ASC, created_at ASC`
    : `SELECT id, conversation_id, prompt, position, status, created_at
       FROM prompt_queue
       WHERE conversation_id = ? AND status = 'pending'
       ORDER BY position ASC, created_at ASC`;
  return db.prepare(sql).all(conversationId).map(rowToQueueItem);
}

/**
 * Recovers persisted queue items after an app restart:
 * demotes any orphaned `'sending'` rows back to `'pending'` and compacts FIFO positions.
 */
export function recoverPromptQueueAfterRestartInDb(
  conversationId: string,
  baseDataDir?: string
): PromptQueueItem[] {
  const db = openPromptQueueDb(baseDataDir);
  if (!db) return [];
  db.exec("BEGIN");
  try {
    db.prepare(
      `UPDATE prompt_queue SET status = 'pending'
       WHERE conversation_id = ? AND status = 'sending'`
    ).run(conversationId);
    compactPendingPositions(db, conversationId);
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
  return listPromptQueueInDb(conversationId, { baseDataDir });
}

export function enqueuePromptInDb(
  input: {
    id?: string;
    conversationId: string;
    prompt: string;
    createdAt?: number;
  },
  baseDataDir?: string
): { ok: true; item: PromptQueueItem } | { ok: false; error: string; status: number } {
  const cleanPrompt = input.prompt.trim();
  if (!cleanPrompt) {
    return { ok: false, error: "Prompt tidak boleh kosong.", status: 400 };
  }
  if (cleanPrompt.length > MAX_PROMPT_QUEUE_CHARS) {
    return {
      ok: false,
      error: `Prompt terlalu panjang (maksimal ${MAX_PROMPT_QUEUE_CHARS} karakter).`,
      status: 400,
    };
  }
  const db = openPromptQueueDb(baseDataDir);
  if (!db) {
    return { ok: false, error: "SQLite tidak tersedia di runtime ini.", status: 503 };
  }

  const id =
    input.id && /^[a-zA-Z0-9_-]{3,80}$/.test(input.id)
      ? input.id
      : `pq_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const createdAt = Number.isFinite(input.createdAt) ? Number(input.createdAt) : Date.now();

  db.exec("BEGIN");
  try {
    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt, COALESCE(MAX(position), -1) AS max_pos
         FROM prompt_queue
         WHERE conversation_id = ? AND status = 'pending'`
      )
      .get(input.conversationId);
    const currentCount = Number(countRow?.cnt ?? 0);
    if (currentCount >= MAX_PROMPT_QUEUE_ITEMS) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        error: `Antrean penuh (maksimal ${MAX_PROMPT_QUEUE_ITEMS} item).`,
        status: 409,
      };
    }
    const nextPos = Number(countRow?.max_pos ?? -1) + 1;
    db.prepare(
      `INSERT INTO prompt_queue (id, conversation_id, prompt, position, status, created_at)
       VALUES (?, ?, ?, ?, 'pending', ?)`
    ).run(id, input.conversationId, cleanPrompt, nextPos, createdAt);
    db.exec("COMMIT");

    return {
      ok: true,
      item: {
        id,
        conversationId: input.conversationId,
        prompt: cleanPrompt,
        position: nextPos,
        status: "pending",
        createdAt,
      },
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function updateQueuedPromptTextInDb(
  conversationId: string,
  id: string,
  prompt: string,
  baseDataDir?: string
): { ok: true; item: PromptQueueItem } | { ok: false; error: string; status: number } {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) {
    return { ok: false, error: "Prompt tidak boleh kosong.", status: 400 };
  }
  if (cleanPrompt.length > MAX_PROMPT_QUEUE_CHARS) {
    return {
      ok: false,
      error: `Prompt terlalu panjang (maksimal ${MAX_PROMPT_QUEUE_CHARS} karakter).`,
      status: 400,
    };
  }
  const db = openPromptQueueDb(baseDataDir);
  if (!db) {
    return { ok: false, error: "SQLite tidak tersedia di runtime ini.", status: 503 };
  }
  const res = db
    .prepare(
      `UPDATE prompt_queue SET prompt = ?
       WHERE id = ? AND conversation_id = ? AND status = 'pending'`
    )
    .run(cleanPrompt, id, conversationId);
  if (!res.changes) {
    return { ok: false, error: "Item antrean tidak ditemukan.", status: 404 };
  }
  const row = db
    .prepare(
      `SELECT id, conversation_id, prompt, position, status, created_at
       FROM prompt_queue WHERE id = ? AND conversation_id = ?`
    )
    .get(id, conversationId);
  if (!row) {
    return { ok: false, error: "Item antrean tidak ditemukan.", status: 404 };
  }
  return { ok: true, item: rowToQueueItem(row) };
}

export function setQueuedPromptStatusInDb(
  conversationId: string,
  id: string,
  status: PromptQueueItemStatus,
  baseDataDir?: string
): boolean {
  const db = openPromptQueueDb(baseDataDir);
  if (!db) return false;
  db.exec("BEGIN");
  try {
    const res = db
      .prepare(
        `UPDATE prompt_queue SET status = ? WHERE id = ? AND conversation_id = ?`
      )
      .run(status, id, conversationId);
    if (status === "cancelled" || status === "sent" || status === "sending") {
      compactPendingPositions(db, conversationId);
    }
    db.exec("COMMIT");
    return Boolean(res.changes);
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function reorderPromptQueueInDb(
  conversationId: string,
  orderedIds: string[],
  baseDataDir?: string
): PromptQueueItem[] {
  const db = openPromptQueueDb(baseDataDir);
  if (!db) return [];
  const existing = listPromptQueueInDb(conversationId, { baseDataDir });
  const existingSet = new Set(existing.map((i) => i.id));
  const seen = new Set<string>();
  const finalOrder: string[] = [];

  for (const id of orderedIds) {
    if (existingSet.has(id) && !seen.has(id)) {
      seen.add(id);
      finalOrder.push(id);
    }
  }
  for (const item of existing) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      finalOrder.push(item.id);
    }
  }

  db.exec("BEGIN");
  try {
    const stmt = db.prepare(
      `UPDATE prompt_queue SET position = ? WHERE id = ? AND conversation_id = ? AND status = 'pending'`
    );
    finalOrder.forEach((id, idx) => {
      stmt.run(idx, id, conversationId);
    });
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
  return listPromptQueueInDb(conversationId, { baseDataDir });
}

export function clearPromptQueueInDb(
  conversationId: string,
  baseDataDir?: string
): number {
  const db = openPromptQueueDb(baseDataDir);
  if (!db) return 0;
  const res = db
    .prepare(
      `UPDATE prompt_queue SET status = 'cancelled'
       WHERE conversation_id = ? AND status IN ('pending', 'sending')`
    )
    .run(conversationId);
  return Number(res.changes ?? 0);
}

export function closePromptQueueDb(baseDataDir?: string): void {
  const pool = gQueueDb.__bitterPromptQueueDbs;
  if (!pool) return;
  if (!baseDataDir) {
    for (const [key, db] of pool.entries()) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // ignore
      }
      try {
        db.close();
      } catch {
        // ignore
      }
      pool.delete(key);
    }
    return;
  }
  const dbPath = getQueueDbPath(baseDataDir);
  const existing = pool.get(dbPath);
  if (!existing) return;
  try {
    existing.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // ignore
  }
  try {
    existing.close();
  } catch {
    // ignore
  }
  pool.delete(dbPath);
}
