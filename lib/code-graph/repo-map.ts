import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getOrOpenCodeGraphDb } from "./db";
import { syncCodeGraph } from "./indexer";
import { buildFtsQuery } from "./queries";
import {
  isIgnoredGeneratedPath,
  type RepoMapResult,
  type SqliteDatabaseLike,
} from "./types";

const VENDOR_OR_BUILD_RE =
  /(?:^|\/)(?:dist|build|out|vendor|node_modules|\.next|coverage|target|__pycache__)(?:\/|$)/i;

function isExcludedFromRepoMap(relPath: string): boolean {
  return isIgnoredGeneratedPath(relPath) || VENDOR_OR_BUILD_RE.test(relPath);
}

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
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 14)
    .map(([dir, files]) => ({ dir, files }));
}

function computeFocusSignals(
  db: SqliteDatabaseLike,
  focusQuery: string,
  allFileRows: Array<{ path: string }>,
  activeFiles: ReadonlyArray<string>,
  strategy: "baseline" | "task_adaptive"
): { boosts: Map<string, number>; reasons: Map<string, string[]> } {
  const boosts = new Map<string, number>();
  const reasons = new Map<string, string[]>();
  const addBoost = (file: string, amount: number, reason: string) => {
    boosts.set(file, (boosts.get(file) ?? 0) + amount);
    const list = reasons.get(file) ?? [];
    if (!list.includes(reason)) list.push(reason);
    reasons.set(file, list);
  };

  const validPaths = new Set(allFileRows.map((r) => r.path));
  const ftsMatchedFiles = new Set<string>();
  const ftsQ = focusQuery.trim() ? buildFtsQuery(focusQuery) : null;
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
        if (!validPaths.has(h.f)) continue;
        ftsMatchedFiles.add(h.f);
        addBoost(h.f, Math.min(Number(h.hits) * 12, 60), "fts_match");
      }
    } catch {
      // Ignore malformed FTS syntax
    }
  }

  const qTokens = Array.from(
    new Set(
      focusQuery
        .toLowerCase()
        .split(/[^a-z0-9_]+/)
        .filter((t) => t.length >= 3)
    )
  );
  const pathMatchedFiles = new Set<string>();
  if (qTokens.length > 0) {
    for (const r of allFileRows) {
      const lower = r.path.toLowerCase();
      let pathHits = 0;
      for (const tok of qTokens) {
        if (lower.includes(tok)) pathHits++;
      }
      if (pathHits > 0) {
        pathMatchedFiles.add(r.path);
        addBoost(r.path, pathHits * 15, "path_match");
      }
    }
  }

  if (strategy === "task_adaptive") {
    const activeSet = new Set(
      activeFiles.map((f) => f.trim().replace(/\\/g, "/").replace(/^\.?\//, "")).filter(Boolean)
    );
    for (const f of activeSet) {
      if (validPaths.has(f)) {
        addBoost(f, 45, "active_file");
      }
    }

    // Pull direct 1-hop callers/importers of focused definition files into context
    // Keep boost strictly below primary definition boost so the definition always ranks #1.
    const seedFiles = new Set([...ftsMatchedFiles, ...pathMatchedFiles, ...activeSet]);
    if (seedFiles.size > 0) {
      const importerStmt = db.prepare("SELECT src_file as f FROM edges WHERE dst_file = ? LIMIT 25");
      for (const seed of seedFiles) {
        if (!validPaths.has(seed)) continue;
        try {
          const callers = importerStmt.all(seed) as Array<{ f: string }>;
          for (const c of callers) {
            if (validPaths.has(c.f) && c.f !== seed) {
              addBoost(c.f, 10, "caller_of_focus");
            }
          }
        } catch {
          // Ignore edge lookup failure
        }
      }
    }
  }

  return { boosts, reasons };
}

/**
 * Generates a token-budgeted structural Repo Map ranked by import centrality,
 * FTS5 symbol focus, active files, and 1-hop callers. Excludes build/vendor
 * artifacts and marks reduced coverage when SQLite indexing is unavailable.
 */
export function generateRepoMap(
  cwd: string,
  options?: {
    focusQuery?: string;
    activeFiles?: string[];
    subpath?: string;
    maxTokens?: number;
    strategy?: "baseline" | "task_adaptive";
    baseDataDir?: string;
  }
): RepoMapResult {
  const root = path.resolve(cwd);
  const strategy = options?.strategy ?? "task_adaptive";
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return {
      ok: false,
      root,
      stats: {
        ok: false,
        dbPath: null,
        totalFiles: 0,
        totalSymbols: 0,
        totalEdges: 0,
        totalCallRefs: 0,
        indexedNow: 0,
        removedNow: 0,
        durationMs: 0,
        usedGitDiscovery: false,
        truncated: false,
      },
      reducedCoverage: true,
      fallbackReason: "workspace_unavailable",
      topDirectories: [],
      rankedFiles: [],
      formattedMap:
        "Reduced coverage: workspace directory unavailable. Use targeted search_code or list_files fallback.",
    };
  }
  const stats = syncCodeGraph(root, { baseDataDir: options?.baseDataDir });
  const opened = getOrOpenCodeGraphDb(root, options?.baseDataDir);
  if (!opened || !stats.ok) {
    return {
      ok: false,
      root,
      stats,
      reducedCoverage: true,
      fallbackReason: "sqlite_index_unavailable",
      topDirectories: [],
      rankedFiles: [],
      formattedMap:
        "Reduced coverage: SQLite code index unavailable. Use targeted search_code or list_files fallback.",
    };
  }

  const { db } = opened;
  const normSubpath = options?.subpath
    ? options.subpath.trim().replace(/\\/g, "/").replace(/^\.?\//, "").replace(/\/+$/, "")
    : "";
  const subpathPrefix = normSubpath ? `${normSubpath}/` : "";
  const maxChars = Math.min(Math.max((options?.maxTokens ?? 1100) * 4, 1200), 14_000);

  const rawFileRows = (
    subpathPrefix
      ? db.prepare("SELECT path FROM files WHERE path LIKE ?").all(`${subpathPrefix}%`)
      : db.prepare("SELECT path FROM files").all()
  ) as Array<{ path: string }>;
  const allFileRows = rawFileRows.filter((r) => !isExcludedFromRepoMap(r.path));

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
  const focusSignals = computeFocusSignals(
    db,
    options?.focusQuery ?? "",
    allFileRows,
    options?.activeFiles ?? [],
    strategy
  );

  const hasFocus = Boolean(
    options?.focusQuery?.trim() || (options?.activeFiles && options.activeFiles.length > 0)
  );
  const scored = allFileRows
    .map((r) => {
      const ib = inDeg.get(r.path) ?? 0;
      const ob = outDeg.get(r.path) ?? 0;
      const ex = expCount.get(r.path) ?? 0;
      const fb = focusSignals.boosts.get(r.path) ?? 0;
      const inDegScore =
        strategy === "task_adaptive" && hasFocus ? Math.min(ib * 2, 8) : ib * 4;
      const score = fb + inDegScore + Math.min(ex, 12) * 1.2 + Math.min(ob, 8) * 0.4;
      const reasons = focusSignals.reasons.get(r.path) ?? [];
      if (reasons.length === 0 && ib > 0) reasons.push("import_hub");
      return { file: r.path, importedBy: ib, imports: ob, score, selectionReasons: reasons };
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

    const reasonTag = item.selectionReasons.length > 0 ? ` (${item.selectionReasons.join(",")})` : "";
    const blockLines = [
      `${item.file} [in:${item.importedBy} out:${item.imports}]${reasonTag}`,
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
    reducedCoverage: false,
    topDirectories,
    rankedFiles,
    formattedMap: linesOut.join("\n"),
  };
}
