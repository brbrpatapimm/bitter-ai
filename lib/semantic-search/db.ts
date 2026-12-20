import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";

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

export interface SqliteModuleLike {
  DatabaseSync: new (filePath: string) => SqliteDatabaseLike;
}

export interface SemanticCodeMatch {
  file: string;
  symbol: string;
  kind: string;
  startLine: number;
  endLine: number;
  score: number;
  bm25Rank: number | null;
  vectorScore: number;
  snippet: string;
}

export interface SemanticCodeSearchResult {
  ok: boolean;
  query: string;
  expandedConcepts: string[];
  matches: SemanticCodeMatch[];
  stats: {
    totalChunks: number;
    indexedNow: number;
    durationMs: number;
  };
  error?: string;
}

export const MAX_OPEN_SEMANTIC_DBS = 8;

const gSem = globalThis as unknown as {
  __bitterSemanticDbs?: Map<string, SqliteDatabaseLike>;
};
if (!gSem.__bitterSemanticDbs) {
  gSem.__bitterSemanticDbs = new Map<string, SqliteDatabaseLike>();
}

let cachedSqlite: SqliteModuleLike | null | undefined;
export function loadNodeSqlite(): SqliteModuleLike | null {
  if (cachedSqlite !== undefined) return cachedSqlite;
  try {
    const getBuiltin = (
      process as unknown as { getBuiltinModule?: (id: string) => unknown }
    ).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (mod && typeof mod.DatabaseSync === "function") {
        cachedSqlite = mod;
        return cachedSqlite;
      }
    }
  } catch {
    // Try createRequire below
  }
  try {
    const req = createRequire(import.meta.url);
    const mod = req(["node", "sqlite"].join(":")) as SqliteModuleLike;
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedSqlite = mod;
      return cachedSqlite;
    }
  } catch {
    // Unavailable
  }
  cachedSqlite = null;
  return null;
}

function getRepoHash(rootDir: string): string {
  return crypto
    .createHash("sha1")
    .update(path.resolve(rootDir).toLowerCase())
    .digest("hex")
    .slice(0, 16);
}

const SEMANTIC_SCHEMA_SQL = `
  PRAGMA busy_timeout = 3000;
  PRAGMA journal_mode = WAL;
  PRAGMA wal_autocheckpoint = 1000;
  PRAGMA journal_size_limit = 8388608;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = MEMORY;

  CREATE TABLE IF NOT EXISTS sem_files (
    path TEXT PRIMARY KEY,
    mtime_ms REAL NOT NULL,
    size INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sem_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_path TEXT NOT NULL,
    symbol_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    doc_text TEXT NOT NULL,
    preview TEXT NOT NULL,
    vec BLOB NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sem_chunks_file ON sem_chunks(file_path);

  CREATE VIRTUAL TABLE IF NOT EXISTS sem_chunks_fts USING fts5(
    file_path,
    symbol_name,
    doc_text,
    content='sem_chunks',
    content_rowid='id',
    tokenize='unicode61'
  );

  CREATE TRIGGER IF NOT EXISTS sem_chunks_ai AFTER INSERT ON sem_chunks BEGIN
    INSERT INTO sem_chunks_fts(rowid, file_path, symbol_name, doc_text)
    VALUES (new.id, new.file_path, new.symbol_name, new.doc_text);
  END;

  CREATE TRIGGER IF NOT EXISTS sem_chunks_ad AFTER DELETE ON sem_chunks BEGIN
    INSERT INTO sem_chunks_fts(sem_chunks_fts, rowid, file_path, symbol_name, doc_text)
    VALUES ('delete', old.id, old.file_path, old.symbol_name, old.doc_text);
  END;
`;

function closeDbQuietly(db: SqliteDatabaseLike | undefined): void {
  if (!db) return;
  try { db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
  try { db.close(); } catch { /* ignore */ }
}

export function openSemanticDb(rootDir: string, baseDataDir?: string): SqliteDatabaseLike | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "code-index");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, `semantic_${getRepoHash(rootDir)}.db`);
  const pool = gSem.__bitterSemanticDbs;
  const existing = pool?.get(dbPath);
  if (existing && pool) {
    pool.delete(dbPath);
    pool.set(dbPath, existing);
    return existing;
  }

  let db: SqliteDatabaseLike | null = null;
  try {
    db = new sqlite.DatabaseSync(dbPath);
    db.exec(SEMANTIC_SCHEMA_SQL);

    if (pool) {
      while (pool.size >= MAX_OPEN_SEMANTIC_DBS) {
        const oldestKey = pool.keys().next().value;
        if (!oldestKey) break;
        const oldestDb = pool.get(oldestKey);
        pool.delete(oldestKey);
        closeDbQuietly(oldestDb);
      }
      pool.set(dbPath, db);
    }
    return db;
  } catch {
    try { db?.close(); } catch { /* ignore */ }
    return null;
  }
}

export function closeSemanticSearchDb(rootDir?: string, baseDataDir?: string): void {
  if (!rootDir) {
    if (gSem.__bitterSemanticDbs) {
      for (const [key, db] of gSem.__bitterSemanticDbs.entries()) {
        closeDbQuietly(db);
        gSem.__bitterSemanticDbs.delete(key);
      }
    }
    return;
  }
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "code-index");
  const dbPath = path.join(dir, `semantic_${getRepoHash(rootDir)}.db`);
  const existing = gSem.__bitterSemanticDbs?.get(dbPath);
  if (existing) {
    closeDbQuietly(existing);
    gSem.__bitterSemanticDbs?.delete(dbPath);
  }
}

export function shrinkSemanticSearchMemory(): number {
  const pool = gSem.__bitterSemanticDbs;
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
