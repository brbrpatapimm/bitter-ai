import "server-only";

import fs from "node:fs";
import path from "node:path";
import { formatFileWithHashAnchors } from "@/lib/local-fs";
import { syncCodeGraph } from "@/lib/code-graph";
import {
  type SemanticCodeMatch,
  type SemanticCodeSearchResult,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
  loadNodeSqlite,
  openSemanticDb,
} from "@/lib/semantic-search/db";
import {
  CONCEPT_LOOKUP,
  computeHybridCodeVector,
  dotProductBuffer,
  float32ToBuffer,
  tokenizeCodeText,
} from "@/lib/semantic-search/vectorizer";

const MAX_SEMANTIC_FILES = 8_000;
const MAX_CHUNK_CHARS = 1_800;
const MAX_CHUNKS_PER_FILE = 60;

interface GraphSymbolInfo {
  name: string;
  kind: string;
  startLine: number;
  endLine: number;
  signature: string;
}

function readCodeGraphSnapshot(codeDbPath: string): {
  graphFiles: Array<{ path: string; mtime_ms: number; size: number }>;
  symbolsByFile: Map<string, GraphSymbolInfo[]>;
} | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !fs.existsSync(codeDbPath)) return null;
  let codeDb: SqliteDatabaseLike | null = null;
  try {
    codeDb = new sqlite.DatabaseSync(codeDbPath);
    codeDb.exec(`PRAGMA busy_timeout = 3000;`);
    const graphFiles = codeDb
      .prepare(
        `SELECT path, mtime_ms, size FROM files
         ORDER BY CASE WHEN LOWER(path) LIKE 'tests/%' OR LOWER(path) LIKE '%/tests/%' THEN 1 ELSE 0 END ASC, path ASC
         LIMIT ?`
      )
      .all(MAX_SEMANTIC_FILES)
      .map((r) => ({ path: String(r.path), mtime_ms: Number(r.mtime_ms), size: Number(r.size) }));

    const symRows = codeDb
      .prepare(`SELECT file_path, name, kind, start_line, end_line, signature FROM symbols ORDER BY file_path, start_line ASC`)
      .all();
    const symbolsByFile = new Map<string, GraphSymbolInfo[]>();
    for (const r of symRows) {
      const fp = String(r.file_path);
      const list = symbolsByFile.get(fp) ?? [];
      list.push({
        name: String(r.name),
        kind: String(r.kind),
        startLine: Number(r.start_line),
        endLine: Number(r.end_line),
        signature: String(r.signature || ""),
      });
      symbolsByFile.set(fp, list);
    }
    return { graphFiles, symbolsByFile };
  } catch {
    return null;
  } finally {
    try { codeDb?.close(); } catch { /* ignore */ }
  }
}

function insertChunksForFile(
  filePath: string,
  raw: string,
  syms: GraphSymbolInfo[],
  insChunkStmt: SqliteStatementLike
): void {
  const lines = raw.split(/\r?\n/);
  if (syms.length > 0) {
    for (const s of syms) {
      const sLine = Math.max(1, s.startLine);
      const eLine = Math.min(lines.length, Math.max(sLine, s.endLine));
      const docStart = Math.max(1, sLine - 3);
      const bodySlice = lines.slice(docStart - 1, Math.min(eLine, sLine + 45)).join("\n").slice(0, MAX_CHUNK_CHARS);
      const docText = [
        filePath, s.name, s.kind, s.signature,
        tokenizeCodeText(`${filePath} ${s.name} ${bodySlice}`).slice(0, 120).join(" "),
      ].join(" ");
      const vec = computeHybridCodeVector(`${filePath} ${s.name} ${s.signature} ${bodySlice}`, true);
      const preview = formatFileWithHashAnchors(raw, sLine, Math.min(eLine, sLine + 14));
      insChunkStmt.run(filePath, s.name, s.kind, sLine, eLine, docText, preview, float32ToBuffer(vec));
    }
    return;
  }

  let chunkCount = 0;
  for (let start = 1; start <= lines.length && chunkCount < 10; start += 45) {
    const end = Math.min(lines.length, start + 50);
    const bodySlice = lines.slice(start - 1, end).join("\n").slice(0, MAX_CHUNK_CHARS);
    if (!bodySlice.trim()) continue;
    const symName = `${path.basename(filePath)}:${start}-${end}`;
    const docText = `${filePath} ${tokenizeCodeText(`${filePath} ${bodySlice}`).slice(0, 120).join(" ")}`;
    const vec = computeHybridCodeVector(`${filePath} ${bodySlice}`, true);
    const preview = formatFileWithHashAnchors(raw, start, Math.min(end, start + 14));
    insChunkStmt.run(filePath, symName, "module", start, end, docText, preview, float32ToBuffer(vec));
    chunkCount++;
  }
}

function syncSemanticIndex(
  rootDir: string,
  semDb: SqliteDatabaseLike,
  codeDbPath: string | null
): { totalChunks: number; indexedNow: number } {
  const snapshot = codeDbPath ? readCodeGraphSnapshot(codeDbPath) : null;
  if (!snapshot) {
    const cnt = semDb.prepare(`SELECT COUNT(*) AS cnt FROM sem_chunks`).get();
    return { totalChunks: Number(cnt?.cnt ?? 0), indexedNow: 0 };
  }

  const { graphFiles, symbolsByFile } = snapshot;
  const existingMap = new Map<string, { mtime_ms: number; size: number }>();
  for (const r of semDb.prepare(`SELECT path, mtime_ms, size FROM sem_files`).all()) {
    existingMap.set(String(r.path), { mtime_ms: Number(r.mtime_ms), size: Number(r.size) });
  }

  const currentSet = new Set(graphFiles.map((f) => f.path));
  const delChunksStmt = semDb.prepare(`DELETE FROM sem_chunks WHERE file_path = ?`);
  const delFileStmt = semDb.prepare(`DELETE FROM sem_files WHERE path = ?`);
  const upsertFileStmt = semDb.prepare(`INSERT OR REPLACE INTO sem_files (path, mtime_ms, size) VALUES (?, ?, ?)`);
  const insChunkStmt = semDb.prepare(
    `INSERT INTO sem_chunks (file_path, symbol_name, kind, start_line, end_line, doc_text, preview, vec)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let indexedNow = 0;
  let inTx = false;
  try {
    semDb.exec("BEGIN IMMEDIATE");
    inTx = true;

    for (const oldPath of existingMap.keys()) {
      if (!currentSet.has(oldPath)) {
        delChunksStmt.run(oldPath);
        delFileStmt.run(oldPath);
      }
    }

    for (const f of graphFiles) {
      const prev = existingMap.get(f.path);
      if (prev && prev.mtime_ms === f.mtime_ms && prev.size === f.size) continue;
      let raw: string;
      try {
        raw = fs.readFileSync(path.resolve(rootDir, f.path), "utf8");
      } catch {
        continue;
      }
      delChunksStmt.run(f.path);
      insertChunksForFile(f.path, raw, (symbolsByFile.get(f.path) ?? []).slice(0, MAX_CHUNKS_PER_FILE), insChunkStmt);
      upsertFileStmt.run(f.path, f.mtime_ms, f.size);
      indexedNow++;
    }

    semDb.exec("COMMIT");
    inTx = false;
  } catch {
    if (inTx) {
      try { semDb.exec("ROLLBACK"); } catch { /* ignore */ }
    }
  }

  const cnt = semDb.prepare(`SELECT COUNT(*) AS cnt FROM sem_chunks`).get();
  return { totalChunks: Number(cnt?.cnt ?? 0), indexedNow };
}

function queryBm25Ranks(
  semDb: SqliteDatabaseLike,
  expandedConcepts: string[],
  subpathNorm: string
): Map<number, number> {
  const bm25RankById = new Map<number, number>();
  const ftsTerms = expandedConcepts.map((t) => `"${t.replace(/"/g, "")}"*`).slice(0, 14).join(" OR ");
  if (!ftsTerms) return bm25RankById;
  try {
    const ftsRows = semDb
      .prepare(
        `SELECT c.id, c.file_path, bm25(sem_chunks_fts) AS rank
         FROM sem_chunks_fts f JOIN sem_chunks c ON c.id = f.rowid
         WHERE sem_chunks_fts MATCH ? ORDER BY rank ASC LIMIT 80`
      )
      .all(ftsTerms);
    let pos = 1;
    for (const r of ftsRows) {
      if (subpathNorm && !String(r.file_path).toLowerCase().startsWith(subpathNorm)) continue;
      bm25RankById.set(Number(r.id), pos++);
    }
  } catch {
    // Continue with vector pass
  }
  return bm25RankById;
}

export function semanticCodeSearch(
  cwd: string,
  query: string,
  options?: { subpath?: string; limit?: number; baseDataDir?: string }
): SemanticCodeSearchResult {
  const startedAt = Date.now();
  const cleanQuery = (query || "").trim();
  const failResult = (error: string): SemanticCodeSearchResult => ({
    ok: false,
    query: cleanQuery,
    expandedConcepts: [],
    matches: [],
    stats: { totalChunks: 0, indexedNow: 0, durationMs: Date.now() - startedAt },
    error,
  });

  if (!cleanQuery) return failResult("Query cannot be empty.");

  const syncStats = syncCodeGraph(cwd, { baseDataDir: options?.baseDataDir });
  const semDb = openSemanticDb(cwd, options?.baseDataDir);
  if (!semDb) return failResult("SQLite unavailable for semantic code search.");

  const { totalChunks, indexedNow } = syncSemanticIndex(cwd, semDb, syncStats.dbPath);

  const queryTokens = Array.from(new Set(tokenizeCodeText(cleanQuery)));
  const expandedSet = new Set<string>(queryTokens);
  for (const tok of queryTokens) {
    for (const p of (CONCEPT_LOOKUP.get(tok) ?? []).slice(0, 6)) expandedSet.add(p);
  }
  const expandedConcepts = Array.from(expandedSet).slice(0, 18);

  const subpathNorm = (options?.subpath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  const limit = Math.max(1, Math.min(options?.limit ?? 8, 20));
  const bm25RankById = queryBm25Ranks(semDb, expandedConcepts, subpathNorm);

  const queryVec = computeHybridCodeVector(cleanQuery, true);
  const allRows = subpathNorm
    ? semDb
        .prepare(`SELECT id, file_path, symbol_name, kind, start_line, end_line, preview, vec FROM sem_chunks WHERE LOWER(file_path) LIKE ?`)
        .all(`${subpathNorm}%`)
    : semDb
        .prepare(`SELECT id, file_path, symbol_name, kind, start_line, end_line, preview, vec FROM sem_chunks`)
        .all();

  const vectorScored = allRows
    .map((r) => {
      const id = Number(r.id);
      const vectorScore = dotProductBuffer(queryVec, r.vec as Uint8Array);
      const bm25Rank = bm25RankById.get(id) ?? null;
      return {
        id,
        file: String(r.file_path),
        symbol: String(r.symbol_name),
        kind: String(r.kind),
        startLine: Number(r.start_line),
        endLine: Number(r.end_line),
        preview: String(r.preview),
        vectorScore,
        bm25Rank,
        rrfScore: 0,
      };
    })
    .filter((item) => item.vectorScore >= 0.08 || item.bm25Rank !== null);

  vectorScored.sort((a, b) => b.vectorScore - a.vectorScore);
  const RRF_K = 30;
  for (let i = 0; i < vectorScored.length; i++) {
    const item = vectorScored[i];
    const vecPart = 1 / (RRF_K + i + 1);
    const bm25Part = item.bm25Rank !== null ? 1.15 / (RRF_K + item.bm25Rank) : 0;
    const isTestFile = /(?:^|\/)(?:tests?|__tests__)\/|\.test\.|\.spec\./i.test(item.file);
    item.rrfScore = (vecPart + bm25Part + Math.max(0, item.vectorScore) * 0.025) * (isTestFile ? 0.85 : 1.0);
  }

  vectorScored.sort((a, b) => b.rrfScore - a.rrfScore);
  const matches: SemanticCodeMatch[] = vectorScored.slice(0, limit).map((m) => ({
    file: m.file,
    symbol: m.symbol,
    kind: m.kind,
    startLine: m.startLine,
    endLine: m.endLine,
    score: Math.round(m.rrfScore * 10000) / 10000,
    bm25Rank: m.bm25Rank,
    vectorScore: Math.round(m.vectorScore * 1000) / 1000,
    snippet: m.preview,
  }));

  return {
    ok: true,
    query: cleanQuery,
    expandedConcepts,
    matches,
    stats: { totalChunks, indexedNow, durationMs: Date.now() - startedAt },
  };
}
