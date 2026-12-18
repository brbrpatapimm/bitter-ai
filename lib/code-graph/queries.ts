import "server-only";

import fs from "node:fs";
import path from "node:path";
import { formatFileWithHashAnchors } from "@/lib/local-fs";
import { getOrOpenCodeGraphDb } from "./db";
import { syncCodeGraph } from "./indexer";
import type { FindCallersResult, ReadSymbolResult, SqliteDatabaseLike } from "./types";

export function buildFtsQuery(raw: string): string {
  const tokens = raw
    .replace(/[^a-zA-Z0-9_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 6);
  if (tokens.length === 0) return "";
  return tokens.map((t) => `${t}*`).join(" OR ");
}

function lookupSymbolRows(
  db: SqliteDatabaseLike,
  clean: string,
  shortName: string,
  fileHintNorm: string,
  exactLimit: number
): Array<Record<string, unknown>> {
  let rows = db
    .prepare(
      `SELECT file_path, name, qualified_name, kind, signature, start_line, end_line, exported
       FROM symbols
       WHERE qualified_name = ? OR name = ?
       ORDER BY CASE WHEN qualified_name = ? THEN 0 ELSE 1 END, exported DESC
       LIMIT ?`
    )
    .all(clean, shortName, clean, exactLimit) as Array<Record<string, unknown>>;

  if (rows.length === 0) {
    const ftsQ = buildFtsQuery(clean);
    if (ftsQ) {
      try {
        rows = db
          .prepare(
            `SELECT s.file_path, s.name, s.qualified_name, s.kind, s.signature, s.start_line, s.end_line, s.exported
             FROM symbols_fts fts
             JOIN symbols s ON s.id = fts.rowid
             WHERE symbols_fts MATCH ?
             LIMIT 12`
          )
          .all(ftsQ) as Array<Record<string, unknown>>;
      } catch {
        // ignore
      }
    }
  }

  if (fileHintNorm && rows.length > 1) {
    rows.sort((a, b) => {
      const aMatch = String(a.file_path).toLowerCase().includes(fileHintNorm) ? 0 : 1;
      const bMatch = String(b.file_path).toLowerCase().includes(fileHintNorm) ? 0 : 1;
      return aMatch - bMatch;
    });
  }
  return rows;
}

/**
 * Finds exact symbol definitions AND all caller sites + reverse importers across
 * the workspace in milliseconds using the persistent SQLite AST symbol graph.
 */
export function findSymbolCallers(
  cwd: string,
  symbolName: string,
  options?: {
    fileHint?: string;
    limit?: number;
    baseDataDir?: string;
  }
): FindCallersResult {
  const clean = symbolName.trim();
  const root = path.resolve(cwd);
  const stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir });
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);

  if (!clean || !opened || !stats.ok) {
    return {
      ok: false,
      symbol: clean,
      definitions: [],
      callers: [],
      totalCallers: 0,
      stats: {
        totalFiles: stats.totalFiles,
        totalSymbols: stats.totalSymbols,
        durationMs: stats.durationMs,
      },
      error: !clean ? "Empty symbol name." : "SQLite code index unavailable.",
    };
  }

  const { db } = opened;
  const maxCallers = Math.min(Math.max(options?.limit ?? 40, 1), 100);
  const fileHintNorm = options?.fileHint?.trim().replace(/\\/g, "/").toLowerCase() || "";
  const shortName = clean.includes(".") ? clean.split(".").pop() || clean : clean;
  const defRows = lookupSymbolRows(db, clean, shortName, fileHintNorm, 20);

  const importersStmt = db.prepare("SELECT src_file FROM edges WHERE dst_file = ? LIMIT 25");
  const definitions = defRows.map((r) => {
    const fp = String(r.file_path);
    const importers = (importersStmt.all(fp) as Array<{ src_file: string }>).map((x) => x.src_file);
    return {
      file: fp,
      qualifiedName: String(r.qualified_name),
      kind: String(r.kind),
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      signature: String(r.signature),
      importedBy: importers,
    };
  });

  const totalRow = db
    .prepare("SELECT COUNT(*) as c FROM call_refs WHERE symbol_name = ?")
    .get(shortName);
  const totalCallers = Number(totalRow?.c ?? 0);

  const callerRows = db
    .prepare(
      `SELECT caller_file, caller_symbol, line, snippet
       FROM call_refs
       WHERE symbol_name = ?
       ORDER BY caller_file ASC, line ASC
       LIMIT ?`
    )
    .all(shortName, maxCallers) as Array<Record<string, unknown>>;

  return {
    ok: true,
    symbol: clean,
    definitions,
    callers: callerRows.map((r) => ({
      callerFile: String(r.caller_file),
      callerSymbol: String(r.caller_symbol),
      line: Number(r.line),
      snippet: String(r.snippet),
    })),
    totalCallers,
    stats: {
      totalFiles: stats.totalFiles,
      totalSymbols: stats.totalSymbols,
      durationMs: stats.durationMs,
    },
  };
}

/**
 * Reads the exact source body of a symbol using the SQLite AST symbol span,
 * formatted with `line#hash:` anchors ready for hash-anchored `edit_file`.
 */
export function readSymbolSource(
  cwd: string,
  symbolName: string,
  options?: {
    fileHint?: string;
    maxLines?: number;
    baseDataDir?: string;
  }
): ReadSymbolResult {
  const clean = symbolName.trim();
  const root = path.resolve(cwd);
  const stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir });
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);

  if (!clean || !opened || !stats.ok) {
    return {
      ok: false,
      symbol: clean,
      error: !clean ? "Empty symbol name." : "SQLite code index unavailable.",
    };
  }

  const { db } = opened;
  const shortName = clean.includes(".") ? clean.split(".").pop() || clean : clean;
  const fileHintNorm = options?.fileHint?.trim().replace(/\\/g, "/").toLowerCase() || "";
  const rows = lookupSymbolRows(db, clean, shortName, fileHintNorm, 15);

  if (rows.length === 0) {
    return {
      ok: false,
      symbol: clean,
      error: `Symbol "${clean}" not found in workspace index (${stats.totalFiles} files, ${stats.totalSymbols} symbols).`,
    };
  }

  const primary = rows[0];
  const relFile = String(primary.file_path);
  const absFile = path.join(root, relFile);
  if (!fs.existsSync(absFile)) {
    return { ok: false, symbol: clean, error: `Indexed file no longer exists: ${relFile}` };
  }

  const startLine = Math.max(1, Number(primary.start_line));
  const rawEnd = Math.max(startLine, Number(primary.end_line));
  const maxLines = Math.min(Math.max(options?.maxLines ?? 240, 20), 600);
  const endLine = Math.min(rawEnd, startLine + maxLines - 1);
  const content = fs.readFileSync(absFile, "utf8");
  const code = formatFileWithHashAnchors(content, startLine, endLine);

  const otherMatches = rows.slice(1, 8).map((r) => ({
    file: String(r.file_path),
    qualifiedName: String(r.qualified_name),
    kind: String(r.kind),
    startLine: Number(r.start_line),
    endLine: Number(r.end_line),
  }));

  return {
    ok: true,
    symbol: clean,
    file: relFile,
    resolvedPath: absFile,
    qualifiedName: String(primary.qualified_name),
    kind: String(primary.kind),
    startLine,
    endLine,
    code,
    ...(otherMatches.length > 0 ? { otherMatches } : {}),
  };
}
