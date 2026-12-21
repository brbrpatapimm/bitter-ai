import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import type { SqliteDatabaseLike, SqliteModuleLike } from "./types";

const MAX_OPEN_CODE_GRAPH_DBS = 8;

const gCodeGraph = globalThis as unknown as {
  __bitterCodeGraphDbs?: Map<string, SqliteDatabaseLike>;
  __bitterCodeGraphLastSync?: Map<string, number>;
};
if (!gCodeGraph.__bitterCodeGraphDbs) {
  gCodeGraph.__bitterCodeGraphDbs = new Map<string, SqliteDatabaseLike>();
}
if (!gCodeGraph.__bitterCodeGraphLastSync) {
  gCodeGraph.__bitterCodeGraphLastSync = new Map<string, number>();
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
    // Secondary fallback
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
    // Unavailable
  }
  cachedSqliteMod = null;
  return null;
}

export function getWorkspaceDbPath(rootDir: string, baseDataDir?: string): string {
  const normRoot = path.resolve(rootDir).toLowerCase();
  const hash = crypto.createHash("sha1").update(normRoot).digest("hex").slice(0, 16);
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "code-index");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, `repo_${hash}.db`);
}

const CODE_GRAPH_SCHEMA_SQL = `
  PRAGMA busy_timeout = 3000;
  PRAGMA journal_mode = WAL;
  PRAGMA wal_autocheckpoint = 1000;
  PRAGMA journal_size_limit = 8388608;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -16000;

  CREATE TABLE IF NOT EXISTS files (
    path TEXT PRIMARY KEY,
    mtime_ms REAL NOT NULL,
    size INTEGER NOT NULL,
    lang TEXT NOT NULL,
    line_count INTEGER NOT NULL,
    imports_json TEXT NOT NULL,
    content_hash TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS symbols (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_path TEXT NOT NULL,
    name TEXT NOT NULL,
    qualified_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    signature TEXT NOT NULL,
    start_line INTEGER NOT NULL,
    end_line INTEGER NOT NULL,
    exported INTEGER NOT NULL DEFAULT 0,
    parent_name TEXT
  );

  CREATE VIRTUAL TABLE IF NOT EXISTS symbols_fts USING fts5(
    name,
    qualified_name,
    signature,
    file_path,
    content='symbols',
    content_rowid='id',
    tokenize='unicode61'
  );

  CREATE TRIGGER IF NOT EXISTS symbols_ai AFTER INSERT ON symbols BEGIN
    INSERT INTO symbols_fts(rowid, name, qualified_name, signature, file_path)
    VALUES (new.id, new.name, new.qualified_name, new.signature, new.file_path);
  END;

  CREATE TRIGGER IF NOT EXISTS symbols_ad AFTER DELETE ON symbols BEGIN
    INSERT INTO symbols_fts(symbols_fts, rowid, name, qualified_name, signature, file_path)
    VALUES ('delete', old.id, old.name, old.qualified_name, old.signature, old.file_path);
  END;

  CREATE TABLE IF NOT EXISTS edges (
    src_file TEXT NOT NULL,
    dst_file TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'import',
    PRIMARY KEY (src_file, dst_file)
  );

  CREATE TABLE IF NOT EXISTS call_refs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol_name TEXT NOT NULL,
    caller_file TEXT NOT NULL,
    caller_symbol TEXT NOT NULL,
    line INTEGER NOT NULL,
    snippet TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name);
  CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_path);
  CREATE INDEX IF NOT EXISTS idx_symbols_qname ON symbols(qualified_name);
  CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst_file);
  CREATE INDEX IF NOT EXISTS idx_call_refs_sym ON call_refs(symbol_name);
  CREATE INDEX IF NOT EXISTS idx_call_refs_file ON call_refs(caller_file);
`;

function checkpointAndCloseHandle(db: SqliteDatabaseLike | undefined): void {
  if (!db) return;
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // Ignore checkpoint error
  }
  try {
    db.close();
  } catch {
    // Ignore close error
  }
}

export function getOrOpenCodeGraphDb(
  rootDir: string,
  baseDataDir?: string
): { db: SqliteDatabaseLike; dbPath: string } | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;

  const dbPath = getWorkspaceDbPath(rootDir, baseDataDir);
  const pool = gCodeGraph.__bitterCodeGraphDbs;
  const existing = pool?.get(dbPath);
  if (existing && pool) {
    pool.delete(dbPath);
    pool.set(dbPath, existing);
    return { db: existing, dbPath };
  }

  try {
    const db = new sqlite.DatabaseSync(dbPath);
    db.exec(CODE_GRAPH_SCHEMA_SQL);
    ensureFilesContentHashColumn(db);

    if (pool) {
      while (pool.size >= MAX_OPEN_CODE_GRAPH_DBS) {
        const oldestKey = pool.keys().next().value;
        if (!oldestKey) break;
        const oldestDb = pool.get(oldestKey);
        pool.delete(oldestKey);
        checkpointAndCloseHandle(oldestDb);
      }
      pool.set(dbPath, db);
    }
    return { db, dbPath };
  } catch {
    return null;
  }
}

export function closeCodeGraphDb(rootDir?: string, baseDataDir?: string): void {
  if (!rootDir) {
    if (gCodeGraph.__bitterCodeGraphDbs) {
      for (const [key, db] of gCodeGraph.__bitterCodeGraphDbs.entries()) {
        checkpointAndCloseHandle(db);
        gCodeGraph.__bitterCodeGraphDbs.delete(key);
        gCodeGraph.__bitterCodeGraphLastSync?.delete(key);
      }
    }
    return;
  }
  const dbPath = getWorkspaceDbPath(rootDir, baseDataDir);
  const existing = gCodeGraph.__bitterCodeGraphDbs?.get(dbPath);
  if (existing) {
    checkpointAndCloseHandle(existing);
    gCodeGraph.__bitterCodeGraphDbs?.delete(dbPath);
  }
  gCodeGraph.__bitterCodeGraphLastSync?.delete(dbPath);
}

export function shrinkCodeGraphMemory(): number {
  const pool = gCodeGraph.__bitterCodeGraphDbs;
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

export function getLastSyncTime(dbPath: string): number {
  return gCodeGraph.__bitterCodeGraphLastSync?.get(dbPath) ?? 0;
}

export function setLastSyncTime(dbPath: string, ts: number): void {
  gCodeGraph.__bitterCodeGraphLastSync?.set(dbPath, ts);
}

export function clearLastSyncTime(dbPath: string): void {
  gCodeGraph.__bitterCodeGraphLastSync?.delete(dbPath);
}

export function clearAllCodeGraphSyncTimers(): void {
  gCodeGraph.__bitterCodeGraphLastSync?.clear();
}

export function invalidateCodeGraphDb(rootDir: string, baseDataDir?: string): void {
  const dbPath = getWorkspaceDbPath(rootDir, baseDataDir);
  clearLastSyncTime(dbPath);
}

export function getGraphMeta(db: SqliteDatabaseLike, key: string): string | null {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return typeof row?.value === "string" ? row.value : null;
  } catch {
    return null;
  }
}

export function setGraphMeta(db: SqliteDatabaseLike, key: string, value: string): void {
  try {
    db.prepare(
      "INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(key, value);
  } catch {
    // Non-fatal
  }
}

function ensureFilesContentHashColumn(db: SqliteDatabaseLike): void {
  try {
    const cols = db.prepare("PRAGMA table_info(files)").all() as Array<{ name?: string }>;
    if (!cols.some((c) => c.name === "content_hash")) {
      db.exec("ALTER TABLE files ADD COLUMN content_hash TEXT NOT NULL DEFAULT '';");
    }
  } catch {
    // Ignore on fresh DBs
  }
}

export function getGraphCounts(db: SqliteDatabaseLike): {
  totalFiles: number;
  totalSymbols: number;
  totalEdges: number;
  totalCallRefs: number;
} {
  const f = db.prepare("SELECT COUNT(*) as c FROM files").get();
  const s = db.prepare("SELECT COUNT(*) as c FROM symbols").get();
  const e = db.prepare("SELECT COUNT(*) as c FROM edges").get();
  const c = db.prepare("SELECT COUNT(*) as c FROM call_refs").get();
  return {
    totalFiles: Number(f?.c ?? 0),
    totalSymbols: Number(s?.c ?? 0),
    totalEdges: Number(e?.c ?? 0),
    totalCallRefs: Number(c?.c ?? 0),
  };
}
