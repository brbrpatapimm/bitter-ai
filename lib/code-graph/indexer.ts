import "server-only";

import fs from "node:fs";
import path from "node:path";
import { resolveLocalPath } from "@/lib/local-fs";
import {
  getGraphCounts,
  getLastSyncTime,
  getOrOpenCodeGraphDb,
  setLastSyncTime,
} from "./db";
import { extractFileIndexData } from "./parser-structural";
import { buildStemLookup, discoverRepoCodeFiles, resolveImportTarget } from "./scanner";
import {
  EXT_TO_LANG,
  MAX_SINGLE_FILE_BYTES,
  SYNC_THROTTLE_MS,
  type CodeGraphSyncStats,
  type ExtractedFileData,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
} from "./types";

interface IndexStatements {
  delFile: SqliteStatementLike;
  delSym: SqliteStatementLike;
  delEdgesSrc: SqliteStatementLike;
  delEdgesDst: SqliteStatementLike;
  delCalls: SqliteStatementLike;
  upsertFile: SqliteStatementLike;
  insSym: SqliteStatementLike;
  insEdge: SqliteStatementLike;
  insCall: SqliteStatementLike;
}

function prepareIndexStatements(db: SqliteDatabaseLike): IndexStatements {
  return {
    delFile: db.prepare("DELETE FROM files WHERE path = ?"),
    delSym: db.prepare("DELETE FROM symbols WHERE file_path = ?"),
    delEdgesSrc: db.prepare("DELETE FROM edges WHERE src_file = ?"),
    delEdgesDst: db.prepare("DELETE FROM edges WHERE dst_file = ?"),
    delCalls: db.prepare("DELETE FROM call_refs WHERE caller_file = ?"),
    upsertFile: db.prepare(`
      INSERT INTO files(path, mtime_ms, size, lang, line_count, imports_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        mtime_ms = excluded.mtime_ms,
        size = excluded.size,
        lang = excluded.lang,
        line_count = excluded.line_count,
        imports_json = excluded.imports_json
    `),
    insSym: db.prepare(`
      INSERT INTO symbols(file_path, name, qualified_name, kind, signature, start_line, end_line, exported, parent_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insEdge: db.prepare("INSERT OR IGNORE INTO edges(src_file, dst_file, kind) VALUES (?, ?, 'import')"),
    insCall: db.prepare(
      "INSERT INTO call_refs(symbol_name, caller_file, caller_symbol, line, snippet) VALUES (?, ?, ?, ?, ?)"
    ),
  };
}

function writeFileIndexRows(params: {
  stmts: IndexStatements;
  rel: string;
  mtimeMs: number;
  size: number;
  extracted: ExtractedFileData;
  relSet: Set<string>;
  relByStem: Map<string, string>;
}): void {
  const { stmts, rel, mtimeMs, size, extracted, relSet, relByStem } = params;
  stmts.delSym.run(rel);
  stmts.delEdgesSrc.run(rel);
  stmts.delCalls.run(rel);

  stmts.upsertFile.run(
    rel,
    mtimeMs,
    size,
    extracted.lang,
    extracted.lineCount,
    JSON.stringify(extracted.imports)
  );

  for (const sym of extracted.symbols) {
    stmts.insSym.run(
      rel,
      sym.name,
      sym.qualifiedName,
      sym.kind,
      sym.signature,
      sym.startLine,
      sym.endLine,
      sym.exported ? 1 : 0,
      sym.parentName
    );
  }

  for (const sp of extracted.imports) {
    const dst = resolveImportTarget(rel, sp, relSet, relByStem);
    if (dst && dst !== rel) {
      stmts.insEdge.run(rel, dst);
    }
  }

  for (const cref of extracted.callRefs) {
    stmts.insCall.run(cref.symbolName, rel, cref.callerSymbol, cref.line, cref.snippet);
  }
}

function collectDeltaFiles(
  root: string,
  relFiles: string[],
  existingMap: Map<string, { mtime_ms: number; size: number }>,
  signal?: AbortSignal
): {
  aborted: boolean;
  deletedPaths: string[];
  changedFiles: Array<{ rel: string; abs: string; mtimeMs: number; size: number }>;
} {
  const currentSet = new Set(relFiles);
  const deletedPaths: string[] = [];
  for (const oldPath of existingMap.keys()) {
    if (signal?.aborted) return { aborted: true, deletedPaths: [], changedFiles: [] };
    if (!currentSet.has(oldPath)) deletedPaths.push(oldPath);
  }

  const changedFiles: Array<{ rel: string; abs: string; mtimeMs: number; size: number }> = [];
  for (const rel of relFiles) {
    if (signal?.aborted) return { aborted: true, deletedPaths: [], changedFiles: [] };
    const abs = path.join(root, rel);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > MAX_SINGLE_FILE_BYTES) continue;
      const prev = existingMap.get(rel);
      if (prev && Math.abs(prev.mtime_ms - st.mtimeMs) < 1 && prev.size === st.size) {
        continue;
      }
      changedFiles.push({ rel, abs, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // Skip unreadable file
    }
  }
  return { aborted: false, deletedPaths, changedFiles };
}

/**
 * Incrementally synchronizes the persistent SQLite AST symbol & caller graph for `cwd`.
 * Unchanged files (same `mtime_ms` + `size`) are skipped with zero disk reads or re-parsing.
 * Supports clean mid-flight cancellation via `options.signal`.
 */
export function syncCodeGraph(
  cwd: string,
  options?: { force?: boolean; baseDataDir?: string; signal?: AbortSignal }
): CodeGraphSyncStats {
  const startedAt = Date.now();
  const signal = options?.signal;
  if (signal?.aborted) {
    return {
      ok: false,
      aborted: true,
      dbPath: null,
      totalFiles: 0,
      totalSymbols: 0,
      totalEdges: 0,
      totalCallRefs: 0,
      indexedNow: 0,
      removedNow: 0,
      durationMs: Date.now() - startedAt,
      usedGitDiscovery: false,
      truncated: false,
    };
  }
  const root = path.resolve(cwd);
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
  if (!opened) {
    return {
      ok: false,
      dbPath: null,
      totalFiles: 0,
      totalSymbols: 0,
      totalEdges: 0,
      totalCallRefs: 0,
      indexedNow: 0,
      removedNow: 0,
      durationMs: Date.now() - startedAt,
      usedGitDiscovery: false,
      truncated: false,
    };
  }

  const { db, dbPath } = opened;
  if (!options?.force && Date.now() - getLastSyncTime(dbPath) < SYNC_THROTTLE_MS) {
    return {
      ok: true,
      dbPath,
      ...getGraphCounts(db),
      indexedNow: 0,
      removedNow: 0,
      durationMs: Date.now() - startedAt,
      usedGitDiscovery: false,
      truncated: false,
    };
  }

  const { relFiles, usedGitDiscovery, truncated } = discoverRepoCodeFiles(root);
  if (signal?.aborted) {
    return {
      ok: false,
      aborted: true,
      dbPath,
      ...getGraphCounts(db),
      indexedNow: 0,
      removedNow: 0,
      durationMs: Date.now() - startedAt,
      usedGitDiscovery,
      truncated,
    };
  }
  const existingRows = db
    .prepare("SELECT path, mtime_ms, size FROM files")
    .all() as Array<{ path: string; mtime_ms: number; size: number }>;
  const existingMap = new Map(
    existingRows.map((r) => [r.path, { mtime_ms: Number(r.mtime_ms), size: Number(r.size) }])
  );
  const { aborted: deltaAborted, deletedPaths, changedFiles } = collectDeltaFiles(
    root,
    relFiles,
    existingMap,
    signal
  );
  if (deltaAborted) {
    return {
      ok: false,
      aborted: true,
      dbPath,
      ...getGraphCounts(db),
      indexedNow: 0,
      removedNow: 0,
      durationMs: Date.now() - startedAt,
      usedGitDiscovery,
      truncated,
    };
  }

  if (deletedPaths.length > 0 || changedFiles.length > 0) {
    const { relSet, relByStem } = buildStemLookup(relFiles);
    const stmts = prepareIndexStatements(db);
    const useBulkFtsRebuild = changedFiles.length >= 50;

    db.exec("BEGIN IMMEDIATE");
    try {
      if (useBulkFtsRebuild) {
        db.exec("DROP TRIGGER IF EXISTS symbols_ai; DROP TRIGGER IF EXISTS symbols_ad;");
      }
      for (const delPath of deletedPaths) {
        if (signal?.aborted) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            aborted: true,
            dbPath,
            ...getGraphCounts(db),
            indexedNow: 0,
            removedNow: 0,
            durationMs: Date.now() - startedAt,
            usedGitDiscovery,
            truncated,
          };
        }
        stmts.delSym.run(delPath);
        stmts.delEdgesSrc.run(delPath);
        stmts.delEdgesDst.run(delPath);
        stmts.delCalls.run(delPath);
        stmts.delFile.run(delPath);
      }

      for (const item of changedFiles) {
        if (signal?.aborted) {
          db.exec("ROLLBACK");
          return {
            ok: false,
            aborted: true,
            dbPath,
            ...getGraphCounts(db),
            indexedNow: 0,
            removedNow: 0,
            durationMs: Date.now() - startedAt,
            usedGitDiscovery,
            truncated,
          };
        }
        let content = "";
        try {
          content = fs.readFileSync(item.abs, "utf8");
        } catch {
          continue;
        }
        const extracted = extractFileIndexData(item.rel, content);
        writeFileIndexRows({
          stmts,
          rel: item.rel,
          mtimeMs: item.mtimeMs,
          size: item.size,
          extracted,
          relSet,
          relByStem,
        });
      }
      if (useBulkFtsRebuild) {
        db.exec(`
          INSERT INTO symbols_fts(symbols_fts) VALUES('rebuild');
          CREATE TRIGGER IF NOT EXISTS symbols_ai AFTER INSERT ON symbols BEGIN
            INSERT INTO symbols_fts(rowid, name, qualified_name, signature, file_path)
            VALUES (new.id, new.name, new.qualified_name, new.signature, new.file_path);
          END;
          CREATE TRIGGER IF NOT EXISTS symbols_ad AFTER DELETE ON symbols BEGIN
            INSERT INTO symbols_fts(symbols_fts, rowid, name, qualified_name, signature, file_path)
            VALUES ('delete', old.id, old.name, old.qualified_name, old.signature, old.file_path);
          END;
        `);
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback error
      }
      throw err;
    }
  }

  setLastSyncTime(dbPath, Date.now());
  return {
    ok: true,
    dbPath,
    ...getGraphCounts(db),
    indexedNow: changedFiles.length,
    removedNow: deletedPaths.length,
    durationMs: Date.now() - startedAt,
    usedGitDiscovery,
    truncated,
  };
}

/**
 * Instantly re-indexes a single modified file (<5ms) right after `edit_file` / `write_file`
 * without triggering a full repository scan.
 */
export function reindexFileInCodeGraph(
  cwd: string,
  filePath: string,
  baseDataDir?: string
): boolean {
  const root = path.resolve(cwd);
  const abs = resolveLocalPath(filePath, root);
  const rel = path.relative(root, abs).replace(/\\/g, "/");
  if (!rel || rel.startsWith("..")) return false;
  const ext = path.posix.extname(rel).toLowerCase();
  if (!EXT_TO_LANG[ext]) return false;

  const opened = getOrOpenCodeGraphDb(root, baseDataDir);
  if (!opened) return false;
  const { db } = opened;

  try {
    const st = fs.statSync(abs);
    if (!st.isFile() || st.size > MAX_SINGLE_FILE_BYTES) return false;
    const content = fs.readFileSync(abs, "utf8");
    const extracted = extractFileIndexData(rel, content);

    const allFiles = (db.prepare("SELECT path FROM files").all() as Array<{ path: string }>).map(
      (r) => r.path
    );
    allFiles.push(rel);
    const { relSet, relByStem } = buildStemLookup(allFiles);
    const stmts = prepareIndexStatements(db);

    db.exec("BEGIN IMMEDIATE");
    try {
      writeFileIndexRows({
        stmts,
        rel,
        mtimeMs: st.mtimeMs,
        size: st.size,
        extracted,
        relSet,
        relByStem,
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
    return true;
  } catch {
    return false;
  }
}
