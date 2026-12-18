import "server-only";

import path from "node:path";
import { getOrOpenCodeGraphDb } from "./db";
import { syncCodeGraph } from "./indexer";
import { buildFtsQuery } from "./queries";
import type { RepoMapResult, SqliteDatabaseLike } from "./types";

function buildTopDirectories(
  allFileRows: Array<{ path: string }>
): Array<{ dir: string; files: number }> {
  const dirCounts = new Map<string, number>();
  for (const r of allFileRows) {
    const segs = r.path.split("/");
    const cluster = segs.length >= 3 ? `${segs[0]}/${segs[1]}` : segs.length === 2 ? segs[0] : ".";
    dirCounts.set(cluster, (dirCounts.get(cluster) ?? 0) + 1);
  }
  return Array.from(dirCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([dir, files]) => ({ dir, files }));
}

function computeFocusBoost(
  db: SqliteDatabaseLike,
  focusQuery: string,
  allFileRows: Array<{ path: string }>
): Map<string, number> {
  const focusBoost = new Map<string, number>();
  const ftsQ = buildFtsQuery(focusQuery);
  if (ftsQ) {
    try {
      const ftsHits = db
        .prepare(
          `SELECT s.file_path as f, COUNT(*) as hits
           FROM symbols_fts fts
           JOIN symbols s ON s.id = fts.rowid
           WHERE symbols_fts MATCH ?
           GROUP BY s.file_path
           ORDER BY hits DESC
           LIMIT 40`
        )
        .all(ftsQ) as Array<{ f: string; hits: number }>;
      for (const h of ftsHits) {
        focusBoost.set(h.f, Math.min(Number(h.hits) * 12, 60));
      }
    } catch {
      // Ignore malformed FTS syntax
    }
  }
  const qTokens = focusQuery
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 3);
  for (const r of allFileRows) {
    const lower = r.path.toLowerCase();
    let pathHits = 0;
    for (const tok of qTokens) {
      if (lower.includes(tok)) pathHits++;
    }
    if (pathHits > 0) {
      focusBoost.set(r.path, (focusBoost.get(r.path) ?? 0) + pathHits * 15);
    }
  }
  return focusBoost;
}

/**
 * Generates a token-budgeted structural Repo Map ranked by import centrality
 * + optional FTS5 relevance to `focusQuery`.
 */
export function generateRepoMap(
  cwd: string,
  options?: {
    focusQuery?: string;
    subpath?: string;
    maxTokens?: number;
    baseDataDir?: string;
  }
): RepoMapResult {
  const root = path.resolve(cwd);
  const stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir });
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
  if (!opened || !stats.ok) {
    return {
      ok: false,
      root,
      stats,
      topDirectories: [],
      rankedFiles: [],
      formattedMap: "SQLite code index unavailable.",
    };
  }

  const { db } = opened;
  const normSubpath = options?.subpath
    ? options.subpath.trim().replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+$/, "")
    : "";
  const subpathPrefix = normSubpath ? `${normSubpath}/` : "";
  const maxChars = Math.min(Math.max((options?.maxTokens ?? 1100) * 4, 1200), 14_000);

  const allFileRows = (
    subpathPrefix
      ? db.prepare("SELECT path FROM files WHERE path LIKE ?").all(`${subpathPrefix}%`)
      : db.prepare("SELECT path FROM files").all()
  ) as Array<{ path: string }>;

  const topDirectories = buildTopDirectories(allFileRows);

  const inDegRows = db
    .prepare("SELECT dst_file as f, COUNT(*) as c FROM edges GROUP BY dst_file")
    .all() as Array<{ f: string; c: number }>;
  const outDegRows = db
    .prepare("SELECT src_file as f, COUNT(*) as c FROM edges GROUP BY src_file")
    .all() as Array<{ f: string; c: number }>;
  const expRows = db
    .prepare("SELECT file_path as f, COUNT(*) as c FROM symbols WHERE exported = 1 GROUP BY file_path")
    .all() as Array<{ f: string; c: number }>;

  const inDeg = new Map(inDegRows.map((r) => [r.f, Number(r.c)]));
  const outDeg = new Map(outDegRows.map((r) => [r.f, Number(r.c)]));
  const expCount = new Map(expRows.map((r) => [r.f, Number(r.c)]));
  const focusBoost = options?.focusQuery?.trim()
    ? computeFocusBoost(db, options.focusQuery, allFileRows)
    : new Map<string, number>();

  const scored = allFileRows
    .map((r) => {
      const ib = inDeg.get(r.path) ?? 0;
      const ob = outDeg.get(r.path) ?? 0;
      const ex = expCount.get(r.path) ?? 0;
      const fb = focusBoost.get(r.path) ?? 0;
      const score = fb + ib * 4 + Math.min(ex, 12) * 1.2 + Math.min(ob, 8) * 0.4;
      return { file: r.path, importedBy: ib, imports: ob, score };
    })
    .sort((a, b) => b.score - a.score || a.file.localeCompare(b.file))
    .slice(0, 32);

  const symByFileStmt = db.prepare(`
    SELECT name, qualified_name, kind, signature, start_line, end_line, exported
    FROM symbols
    WHERE file_path = ?
    ORDER BY exported DESC, CASE kind WHEN 'class' THEN 0 WHEN 'interface' THEN 1 WHEN 'function' THEN 2 WHEN 'type' THEN 3 ELSE 4 END, start_line ASC
    LIMIT 10
  `);

  const rankedFiles: RepoMapResult["rankedFiles"] = [];
  const linesOut: string[] = [
    `# Repo Map (${stats.totalFiles} files · ${stats.totalSymbols} symbols · ${stats.totalEdges} import edges · sync ${stats.durationMs}ms${stats.truncated ? " [capped]" : ""})`,
  ];
  if (topDirectories.length > 0) {
    linesOut.push(
      `Modules: ${topDirectories.slice(0, 10).map((d) => `${d.dir} (${d.files})`).join(", ")}`
    );
  }
  linesOut.push("");

  let usedChars = linesOut.join("\n").length;
  for (const item of scored) {
    const syms = (symByFileStmt.all(item.file) as Array<Record<string, unknown>>).map((s) => ({
      name: String(s.qualified_name || s.name),
      kind: String(s.kind),
      lines: `L${Number(s.start_line)}-${Number(s.end_line)}`,
      signature: String(s.signature).slice(0, 100),
    }));

    const blockLines = [
      `${item.file} [in:${item.importedBy} out:${item.imports}]`,
      ...syms.slice(0, 8).map((s) => `  - ${s.kind} ${s.name} (${s.lines}): ${s.signature}`),
    ];
    const blockText = blockLines.join("\n") + "\n";
    if (usedChars + blockText.length > maxChars && rankedFiles.length >= 6) break;
    usedChars += blockText.length;
    linesOut.push(blockText.trimEnd());
    rankedFiles.push({ ...item, symbols: syms });
  }

  return {
    ok: true,
    root,
    stats,
    topDirectories,
    rankedFiles,
    formattedMap: linesOut.join("\n"),
  };
}
