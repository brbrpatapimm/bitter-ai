import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { formatFileWithHashAnchors } from "@/lib/local-fs";
import { getOrOpenCodeGraphDb } from "./db";
import { syncCodeGraph } from "./indexer";
import {
  buildCanonicalSymbolId,
  describeSemanticCapability,
  verifySymbolRangeAgainstDisk,
} from "./symbol-provenance";
import type {
  FindCallersResult,
  NavigationConfidence,
  ReadSymbolResult,
  SqliteDatabaseLike,
} from "./types";

function hashContent(content: string): string {
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 16);
}

function getFileHashMap(db: SqliteDatabaseLike): Map<string, string> {
  const rows = db
    .prepare("SELECT path, content_hash FROM files")
    .all() as Array<{ path: string; content_hash?: string }>;
  return new Map(rows.map((r) => [String(r.path), String(r.content_hash ?? "")]));
}

function collectTransitiveImporters(
  db: SqliteDatabaseLike,
  targetFile: string,
  maxDepth = 5
): Set<string> {
  const reachable = new Set<string>([targetFile]);
  const stmt = db.prepare("SELECT src_file FROM edges WHERE dst_file = ? LIMIT 100");
  let frontier = [targetFile];
  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const nextFrontier: string[] = [];
    for (const cur of frontier) {
      const rows = stmt.all(cur) as Array<{ src_file: string }>;
      for (const r of rows) {
        const src = String(r.src_file);
        if (!reachable.has(src)) {
          reachable.add(src);
          nextFrontier.push(src);
        }
      }
    }
    frontier = nextFrontier;
  }
  return reachable;
}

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
    forceSync?: boolean;
  }
): FindCallersResult {
  const clean = symbolName.trim();
  const root = path.resolve(cwd);
  let stats = syncCodeGraph(root, {
    baseDataDir: options?.baseDataDir,
    force: options?.forceSync,
  });
  let opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);

  if (!clean || !opened || !stats.ok) {
    return {
      ok: false,
      symbol: clean,
      source: "ast",
      confidence: "low",
      writeTargetSafe: false,
      verifiedOnDisk: false,
      staleReason: !clean ? "empty_symbol" : "index_unavailable",
      nonExhaustive: true,
      readAt: new Date().toISOString(),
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

  let { db } = opened;
  const maxCallers = Math.min(Math.max(options?.limit ?? 40, 1), 100);
  const fileHintNorm = options?.fileHint?.trim().replace(/\\/g, "/").toLowerCase() || "";
  const shortName = clean.includes(".") ? clean.split(".").pop() || clean : clean;

  const queryDefs = () => {
    const rawDefRows = lookupSymbolRows(db, clean, shortName, fileHintNorm, 20);
    const hashMap = getFileHashMap(db);
    const hintMatchedRows = fileHintNorm
      ? rawDefRows.filter((r) => String(r.file_path).toLowerCase().includes(fileHintNorm))
      : [];
    return { effectiveDefRows: hintMatchedRows.length > 0 ? hintMatchedRows : rawDefRows, hashMap };
  };

  let { effectiveDefRows, hashMap } = queryDefs();
  let reindexedAfterStale = false;

  // Verify every candidate definition against live disk bytes; if stale, reindex ONCE.
  const anyStale = effectiveDefRows.some((r) => {
    const fp = String(r.file_path);
    const check = verifySymbolRangeAgainstDisk({
      cwd: root,
      file: fp,
      startLine: Number(r.start_line),
      endLine: Number(r.end_line),
      expectedSymbol: shortName,
      expectedContentHash: hashMap.get(fp) || undefined,
    });
    return !check.valid;
  });

  if (anyStale && !options?.forceSync) {
    stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir, force: true });
    opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
    if (opened) {
      db = opened.db;
      ({ effectiveDefRows, hashMap } = queryDefs());
      reindexedAfterStale = true;
    }
  }

  const distinctDefFiles = Array.from(new Set(effectiveDefRows.map((r) => String(r.file_path))));
  const ambiguous = distinctDefFiles.length > 1;
  const clarificationPrompt = ambiguous
    ? `Multiple definitions found for "${clean}" (${distinctDefFiles.slice(0, 5).join(", ")}). Provide file_hint or line/column before refactoring.`
    : undefined;

  const reachableByDef = new Map<string, Set<string>>();
  for (const defFile of distinctDefFiles) {
    reachableByDef.set(defFile, collectTransitiveImporters(db, defFile));
  }

  const definitions = effectiveDefRows.map((r) => {
    const fp = String(r.file_path);
    const startLine = Number(r.start_line);
    const endLine = Number(r.end_line);
    const kind = String(r.kind);
    const reachable = reachableByDef.get(fp) ?? new Set<string>([fp]);
    const importers = Array.from(reachable).filter((f) => f !== fp).slice(0, 25);
    const diskCheck = verifySymbolRangeAgainstDisk({
      cwd: root,
      file: fp,
      startLine,
      endLine,
      expectedSymbol: shortName,
      expectedContentHash: hashMap.get(fp) || undefined,
    });
    const cap = describeSemanticCapability(fp);
    const versionHash = diskCheck.currentContentHash || hashMap.get(fp) || "unknown";
    const canonical = buildCanonicalSymbolId({
      root,
      file: fp,
      startLine,
      endLine,
      kind,
      versionHash,
    });
    const defSafe = !ambiguous && diskCheck.valid && cap.completeCallersGuaranteed;
    const defConfidence: NavigationConfidence = !diskCheck.valid
      ? "low"
      : ambiguous || !cap.completeCallersGuaranteed
        ? "medium"
        : "high";
    return {
      file: fp,
      qualifiedName: String(r.qualified_name),
      kind,
      startLine,
      endLine,
      signature: String(r.signature),
      importedBy: importers,
      source: "ast" as const,
      confidence: defConfidence,
      contentHash: versionHash.slice(0, 16),
      symbolId: canonical.id,
      packageName: canonical.packageName,
      verifiedOnDisk: diskCheck.valid,
      staleReason: diskCheck.reason,
      semanticCapability: cap,
      writeTargetSafe: defSafe,
    };
  });

  const verifiedOnDisk = definitions.length > 0 && definitions.every((d) => d.verifiedOnDisk);
  const firstStaleReason = definitions.find((d) => !d.verifiedOnDisk)?.staleReason ?? null;
  const primaryCap = definitions[0]?.semanticCapability ?? (fileHintNorm ? describeSemanticCapability(fileHintNorm) : undefined);
  const nonExhaustive = definitions.length === 0 || definitions.some((d) => !d.semanticCapability?.completeCallersGuaranteed);
  const confidence: NavigationConfidence = !verifiedOnDisk
    ? "low"
    : ambiguous || nonExhaustive
      ? "medium"
      : distinctDefFiles.length === 1
        ? "high"
        : "low";
  const readAt = new Date().toISOString();

  const allCallerRows = db
    .prepare(
      `SELECT caller_file, caller_symbol, line, snippet
       FROM call_refs
       WHERE symbol_name = ?
       ORDER BY caller_file ASC, line ASC
       LIMIT 400`
    )
    .all(shortName) as Array<Record<string, unknown>>;

  const singleDefFile = distinctDefFiles.length === 1 ? distinctDefFiles[0] : null;
  const filteredCallers = [];
  for (const r of allCallerRows) {
    const callerFile = String(r.caller_file);
    const matchingDefs: string[] = [];
    for (const [defFile, reachable] of reachableByDef.entries()) {
      if (reachable.has(callerFile)) {
        matchingDefs.push(defFile);
      }
    }
    if (singleDefFile) {
      const reachable = reachableByDef.get(singleDefFile);
      if (reachable && !reachable.has(callerFile)) {
        continue;
      }
    } else if (distinctDefFiles.length > 0 && matchingDefs.length === 0) {
      continue;
    }
    const targetDef = matchingDefs.length === 1 ? matchingDefs[0] : singleDefFile ?? undefined;
    const callerConfidence: NavigationConfidence =
      !ambiguous && !nonExhaustive && verifiedOnDisk && targetDef ? "high" : matchingDefs.length === 1 ? "medium" : "low";
    filteredCallers.push({
      callerFile,
      callerSymbol: String(r.caller_symbol),
      line: Number(r.line),
      snippet: String(r.snippet),
      source: "ast" as const,
      confidence: callerConfidence,
      contentHash: hashMap.get(callerFile) || undefined,
      writeTargetSafe: !ambiguous && verifiedOnDisk && !nonExhaustive && callerConfidence === "high",
      ...(targetDef ? { targetDefinitionFile: targetDef } : {}),
    });
  }

  return {
    ok: true,
    symbol: clean,
    source: "ast",
    confidence,
    ambiguous,
    clarificationRequired: ambiguous,
    ...(clarificationPrompt ? { clarificationPrompt } : {}),
    writeTargetSafe: !ambiguous && distinctDefFiles.length === 1 && verifiedOnDisk && !nonExhaustive,
    verifiedOnDisk,
    staleReason: firstStaleReason,
    nonExhaustive,
    ...(primaryCap ? { semanticCapability: primaryCap } : {}),
    readAt,
    reindexedAfterStale,
    filesRead: stats.indexedNow,
    definitions,
    callers: filteredCallers.slice(0, maxCallers),
    totalCallers: filteredCallers.length,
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
    forceSync?: boolean;
  }
): ReadSymbolResult {
  const clean = symbolName.trim();
  const root = path.resolve(cwd);
  let stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir, force: options?.forceSync });
  let opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);

  if (!clean || !opened || !stats.ok) {
    return {
      ok: false,
      symbol: clean,
      verifiedOnDisk: false,
      writeTargetSafe: false,
      readAt: new Date().toISOString(),
      error: !clean ? "Empty symbol name." : "SQLite code index unavailable.",
    };
  }

  let { db } = opened;
  const shortName = clean.includes(".") ? clean.split(".").pop() || clean : clean;
  const fileHintNorm = options?.fileHint?.trim().replace(/\\/g, "/").toLowerCase() || "";

  const queryRows = () => {
    const rawRows = lookupSymbolRows(db, clean, shortName, fileHintNorm, 15);
    const hintMatches = fileHintNorm
      ? rawRows.filter((r) => String(r.file_path).toLowerCase().includes(fileHintNorm))
      : [];
    return { rows: hintMatches.length > 0 ? hintMatches : rawRows, hashMap: getFileHashMap(db) };
  };

  let { rows, hashMap } = queryRows();
  let reindexedAfterStale = false;

  if (rows.length > 0 && !options?.forceSync) {
    const p0 = rows[0];
    const rel0 = String(p0.file_path);
    const preCheck = verifySymbolRangeAgainstDisk({
      cwd: root,
      file: rel0,
      startLine: Math.max(1, Number(p0.start_line)),
      endLine: Math.max(1, Number(p0.end_line)),
      expectedSymbol: shortName,
      expectedContentHash: hashMap.get(rel0) || undefined,
    });
    if (!preCheck.valid) {
      stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir, force: true });
      opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
      if (opened) {
        db = opened.db;
        ({ rows, hashMap } = queryRows());
        reindexedAfterStale = true;
      }
    }
  } else if (rows.length === 0 && !options?.forceSync) {
    // Retry once with forced sync in case an external rename happened inside throttle window
    stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir, force: true });
    opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
    if (opened) {
      db = opened.db;
      ({ rows, hashMap } = queryRows());
      reindexedAfterStale = true;
    }
  }

  if (rows.length === 0) {
    return {
      ok: false,
      symbol: clean,
      source: "ast",
      confidence: "low",
      writeTargetSafe: false,
      verifiedOnDisk: false,
      staleReason: "symbol_not_found",
      nonExhaustive: true,
      readAt: new Date().toISOString(),
      reindexedAfterStale,
      error: `Symbol "${clean}" not found in workspace index (${stats.totalFiles} files, ${stats.totalSymbols} symbols).`,
    };
  }

  const distinctFiles = Array.from(new Set(rows.map((r) => String(r.file_path))));
  const ambiguous = distinctFiles.length > 1;
  const primary = rows[0];
  const relFile = String(primary.file_path);
  const absFile = path.join(root, relFile);
  if (!fs.existsSync(absFile)) {
    return {
      ok: false,
      symbol: clean,
      source: "ast",
      confidence: "low",
      writeTargetSafe: false,
      verifiedOnDisk: false,
      staleReason: "file_missing",
      readAt: new Date().toISOString(),
      error: `Indexed file no longer exists: ${relFile}`,
    };
  }

  const startLine = Math.max(1, Number(primary.start_line));
  const rawEnd = Math.max(startLine, Number(primary.end_line));
  const maxLines = Math.min(Math.max(options?.maxLines ?? 240, 20), 600);
  const endLine = Math.min(rawEnd, startLine + maxLines - 1);
  const diskCheck = verifySymbolRangeAgainstDisk({
    cwd: root,
    file: relFile,
    startLine,
    endLine,
    expectedSymbol: shortName,
    expectedContentHash: hashMap.get(relFile) || undefined,
  });
  const content = fs.readFileSync(absFile, "utf8");
  const contentHash = (diskCheck.currentContentHash || hashContent(content)).slice(0, 16);
  const fullHash = diskCheck.currentContentHash || hashContent(content);
  const code = formatFileWithHashAnchors(content, startLine, endLine);
  const cap = describeSemanticCapability(relFile);
  const nonExhaustive = !cap.completeCallersGuaranteed;
  const canonical = buildCanonicalSymbolId({
    root,
    file: relFile,
    startLine,
    endLine,
    kind: String(primary.kind),
    versionHash: fullHash,
  });

  const otherMatches = rows.slice(1, 8).map((r) => {
    const otherFile = String(r.file_path);
    const oStart = Number(r.start_line);
    const oEnd = Number(r.end_line);
    const oKind = String(r.kind);
    const oHash = hashMap.get(otherFile) || "unknown";
    const oCanon = buildCanonicalSymbolId({
      root,
      file: otherFile,
      startLine: oStart,
      endLine: oEnd,
      kind: oKind,
      versionHash: oHash,
    });
    return {
      file: otherFile,
      qualifiedName: String(r.qualified_name),
      kind: oKind,
      startLine: oStart,
      endLine: oEnd,
      contentHash: hashMap.get(otherFile) || undefined,
      symbolId: oCanon.id,
      packageName: oCanon.packageName,
    };
  });

  const clarificationPrompt = ambiguous
    ? `Multiple definitions found for "${clean}" (${distinctFiles.slice(0, 5).join(", ")}). Provide file_hint before modifying.`
    : undefined;
  const confidence: NavigationConfidence = !diskCheck.valid
    ? "low"
    : ambiguous || nonExhaustive
      ? "medium"
      : "high";

  return {
    ok: true,
    symbol: clean,
    source: "ast",
    confidence,
    contentHash,
    symbolId: canonical.id,
    packageName: canonical.packageName,
    verifiedOnDisk: diskCheck.valid,
    staleReason: diskCheck.reason,
    nonExhaustive,
    semanticCapability: cap,
    readAt: new Date().toISOString(),
    reindexedAfterStale,
    ambiguous,
    clarificationRequired: ambiguous,
    ...(clarificationPrompt ? { clarificationPrompt } : {}),
    writeTargetSafe: !ambiguous && diskCheck.valid && !nonExhaustive,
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
