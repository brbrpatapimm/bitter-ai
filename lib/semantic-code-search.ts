import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { formatFileWithHashAnchors } from "@/lib/local-fs";
import { getBitterDataDir } from "@/lib/mcp-store";
import { syncCodeGraph } from "@/lib/code-graph";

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

const VECTOR_DIMS = 256;
const MAX_SEMANTIC_FILES = 8_000;
const MAX_CHUNK_CHARS = 1_800;
const MAX_CHUNKS_PER_FILE = 60;

const gSem = globalThis as unknown as {
  __bitterSemanticDbs?: Map<string, SqliteDatabaseLike>;
};
if (!gSem.__bitterSemanticDbs) {
  gSem.__bitterSemanticDbs = new Map<string, SqliteDatabaseLike>();
}

let cachedSqlite: SqliteModuleLike | null | undefined;
function loadNodeSqlite(): SqliteModuleLike | null {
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

const MAX_OPEN_SEMANTIC_DBS = 8;

function openSemanticDb(rootDir: string, baseDataDir?: string): SqliteDatabaseLike | null {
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
    db.exec(`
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
    `);

    if (pool) {
      while (pool.size >= MAX_OPEN_SEMANTIC_DBS) {
        const oldestKey = pool.keys().next().value;
        if (!oldestKey) break;
        const oldestDb = pool.get(oldestKey);
        pool.delete(oldestKey);
        try {
          oldestDb?.exec?.("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {
          // Ignore checkpoint failure
        }
        try {
          oldestDb?.close?.();
        } catch {
          // Ignore close failure
        }
      }
      pool.set(dbPath, db);
    }
    return db;
  } catch {
    try {
      db?.close();
    } catch {
      // Ignore close failure
    }
    return null;
  }
}

export function closeSemanticSearchDb(rootDir?: string, baseDataDir?: string): void {
  if (!rootDir) {
    if (gSem.__bitterSemanticDbs) {
      for (const [key, db] of gSem.__bitterSemanticDbs.entries()) {
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {
          // Ignore checkpoint failure
        }
        try {
          db.close();
        } catch {
          // Ignore
        }
        gSem.__bitterSemanticDbs.delete(key);
      }
    }
    return;
  }
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "code-index");
  const dbPath = path.join(dir, `semantic_${getRepoHash(rootDir)}.db`);
  const existing = gSem.__bitterSemanticDbs?.get(dbPath);
  if (existing) {
    try {
      existing.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch {
      // Ignore checkpoint failure
    }
    try {
      existing.close();
    } catch {
      // Ignore
    }
    gSem.__bitterSemanticDbs?.delete(dbPath);
  }
}

// Bilingual (Indonesian + English) software-engineering concept equivalence groups
// so conceptual queries ("pembayaran gagal", "race condition login", "kebocoran token")
// recall matching code even without exact identifier names.
const CONCEPT_GROUPS: string[][] = [
  ["payment", "billing", "invoice", "charge", "checkout", "proration", "subscription", "credit", "discount", "money", "cents", "pembayaran", "tagihan", "bayar", "transaksi"],
  ["auth", "login", "session", "jwt", "token", "oauth", "rbac", "permission", "tenant", "role", "verify", "sign", "otentikasi", "sesi", "izin", "akses"],
  ["race", "concurrent", "concurrency", "lock", "mutex", "semaphore", "singleflight", "stampede", "inflight", "atomic", "deadlock", "async", "parallel", "queue", "balapan", "paralel", "antrian"],
  ["cache", "lru", "ttl", "evict", "expire", "memo", "stale", "invalidate", "penyimpanan", "kadaluarsa"],
  ["security", "sqli", "injection", "sanitize", "redact", "secret", "escape", "traversal", "sandbox", "allowlist", "keamanan", "injeksi", "rahasia", "bocor"],
  ["database", "sqlite", "fts", "fts5", "wal", "sql", "query", "cursor", "paginate", "pagination", "mvcc", "snapshot", "transaction", "commit", "rollback", "index"],
  ["parser", "lexer", "tokenize", "ast", "compiler", "bytecode", "vm", "eval", "evaluator", "closure", "scope", "precedence", "syntax", "typecheck"],
  ["network", "http", "proxy", "stream", "sse", "chunk", "retry", "failover", "circuit", "breaker", "rate", "limit", "limiter", "bucket", "timeout", "watchdog", "socket"],
  ["graph", "dag", "cycle", "topological", "caller", "callers", "symbol", "dependency", "rank", "hub", "tree", "quadtree", "crdt", "raft", "consensus"],
  ["ui", "html", "dom", "canvas", "filter", "render", "script", "button", "state", "component", "tampilan", "layar"],
  ["memory", "recall", "episodic", "skill", "distill", "learning", "rule", "pitfall", "trace", "ingatan", "belajar"],
  ["git", "worktree", "diff", "patch", "anchor", "hash", "tournament", "checkpoint", "branch"],
];

const CONCEPT_LOOKUP = new Map<string, string[]>();
for (const group of CONCEPT_GROUPS) {
  for (const term of group) {
    const existing = CONCEPT_LOOKUP.get(term) ?? [];
    for (const peer of group) {
      if (peer !== term && !existing.includes(peer)) existing.push(peer);
    }
    CONCEPT_LOOKUP.set(term, existing);
  }
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "where", "how", "what", "why",
  "are", "was", "were", "can", "will", "not", "all", "any", "but", "use", "get", "set",
  "yang", "dan", "untuk", "dari", "dengan", "pada", "atau", "tidak", "bisa", "ada", "di", "ke",
  "ini", "itu", "bagian", "fungsi", "kode", "file", "bug", "error", "fix", "perbaiki", "cari",
]);

/**
 * Splits camelCase, PascalCase, snake_case, kebab-case, and paths into clean lowercase terms.
 */
export function tokenizeCodeText(raw: string): string[] {
  const spaced = String(raw || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .toLowerCase();

  return spaced
    .split(/\s+/)
    .filter((t) => t.length >= 2 && t.length <= 36 && !STOPWORDS.has(t));
}

function fnv1aHash(str: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Computes a deterministic 256-dim L2-normalized dense embedding combining
 * full tokens, character 3-gram subwords (captures morphological variants like
 * `prorate`/`proration`, `auth`/`authenticate`), and software concept clusters.
 */
export function computeHybridCodeVector(text: string, expandConcepts = true): Float32Array {
  const vec = new Float32Array(VECTOR_DIMS);
  const tokens = tokenizeCodeText(text);
  if (tokens.length === 0) return vec;

  const addFeature = (feat: string, weight: number) => {
    const h = fnv1aHash(feat);
    const idx = h % VECTOR_DIMS;
    const sign = (h & 0x80000000) !== 0 ? -1 : 1;
    vec[idx] += sign * weight;
  };

  const seenTokens = new Map<string, number>();
  for (const tok of tokens) {
    seenTokens.set(tok, (seenTokens.get(tok) ?? 0) + 1);
  }

  for (const [tok, count] of seenTokens.entries()) {
    const tf = 1 + Math.log1p(count);
    addFeature(`w:${tok}`, tf * 1.6);

    // Character 3-grams for morphological similarity
    if (tok.length >= 4) {
      const padded = `^${tok}$`;
      const maxTrigrams = Math.min(padded.length - 2, 14);
      for (let i = 0; i < maxTrigrams; i++) {
        addFeature(`g:${padded.slice(i, i + 3)}`, tf * 0.45);
      }
    }

    // Domain concept projection
    if (expandConcepts) {
      const peers = CONCEPT_LOOKUP.get(tok);
      if (peers) {
        for (const p of peers.slice(0, 8)) {
          addFeature(`c:${p}`, tf * 0.55);
        }
      }
    }
  }

  // L2 normalize
  let normSq = 0;
  for (let i = 0; i < VECTOR_DIMS; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm > 1e-9) {
    for (let i = 0; i < VECTOR_DIMS; i++) vec[i] /= norm;
  }
  return vec;
}

function float32ToBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

function dotProductBuffer(queryVec: Float32Array, blob: Uint8Array): number {
  if (!blob || blob.byteLength < VECTOR_DIMS * 4) return 0;
  const view = new Float32Array(blob.buffer, blob.byteOffset, VECTOR_DIMS);
  let sum = 0;
  for (let i = 0; i < VECTOR_DIMS; i++) {
    sum += queryVec[i] * view[i];
  }
  return sum;
}

function syncSemanticIndex(
  rootDir: string,
  semDb: SqliteDatabaseLike,
  codeDbPath: string | null,
  baseDataDir?: string
): { totalChunks: number; indexedNow: number } {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !codeDbPath || !fs.existsSync(codeDbPath)) {
    const cnt = semDb.prepare(`SELECT COUNT(*) AS cnt FROM sem_chunks`).get();
    return { totalChunks: Number(cnt?.cnt ?? 0), indexedNow: 0 };
  }

  // Read file & symbol metadata cleanly from the existing Code Graph SQLite DB
  let codeDb: SqliteDatabaseLike | null = null;
  let graphFiles: Array<{ path: string; mtime_ms: number; size: number }> = [];
  let symbolsByFile = new Map<
    string,
    Array<{ name: string; kind: string; startLine: number; endLine: number; signature: string }>
  >();

  try {
    codeDb = new sqlite.DatabaseSync(codeDbPath);
    codeDb.exec(`PRAGMA busy_timeout = 3000;`);
    // Prioritize non-test core source files ahead of test suites so giant repos (e.g. 6,000-file Django)
    // always index 100% of core source code first before test fixtures.
    graphFiles = codeDb
      .prepare(
        `SELECT path, mtime_ms, size FROM files
         ORDER BY CASE WHEN LOWER(path) LIKE 'tests/%' OR LOWER(path) LIKE '%/tests/%' THEN 1 ELSE 0 END ASC, path ASC
         LIMIT ?`
      )
      .all(MAX_SEMANTIC_FILES)
      .map((r) => ({
        path: String(r.path),
        mtime_ms: Number(r.mtime_ms),
        size: Number(r.size),
      }));

    const symRows = codeDb
      .prepare(
        `SELECT file_path, name, kind, start_line, end_line, signature
         FROM symbols
         ORDER BY file_path, start_line ASC`
      )
      .all();

    symbolsByFile = new Map();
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
  } catch {
    const cnt = semDb.prepare(`SELECT COUNT(*) AS cnt FROM sem_chunks`).get();
    return { totalChunks: Number(cnt?.cnt ?? 0), indexedNow: 0 };
  } finally {
    try {
      codeDb?.close();
    } catch {
      // Ignore
    }
  }

  void baseDataDir;
  const existingRows = semDb.prepare(`SELECT path, mtime_ms, size FROM sem_files`).all();
  const existingMap = new Map<string, { mtime_ms: number; size: number }>();
  for (const r of existingRows) {
    existingMap.set(String(r.path), { mtime_ms: Number(r.mtime_ms), size: Number(r.size) });
  }

  const currentSet = new Set(graphFiles.map((f) => f.path));
  const delChunksStmt = semDb.prepare(`DELETE FROM sem_chunks WHERE file_path = ?`);
  const delFileStmt = semDb.prepare(`DELETE FROM sem_files WHERE path = ?`);
  const upsertFileStmt = semDb.prepare(
    `INSERT OR REPLACE INTO sem_files (path, mtime_ms, size) VALUES (?, ?, ?)`
  );
  const insChunkStmt = semDb.prepare(
    `INSERT INTO sem_chunks (file_path, symbol_name, kind, start_line, end_line, doc_text, preview, vec)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let indexedNow = 0;
  let inTx = false;
  try {
    semDb.exec("BEGIN IMMEDIATE");
    inTx = true;

    // Remove deleted files
    for (const oldPath of existingMap.keys()) {
      if (!currentSet.has(oldPath)) {
        delChunksStmt.run(oldPath);
        delFileStmt.run(oldPath);
      }
    }

    for (const f of graphFiles) {
      const prev = existingMap.get(f.path);
      if (prev && prev.mtime_ms === f.mtime_ms && prev.size === f.size) continue;

      const abs = path.resolve(rootDir, f.path);
      let raw: string;
      try {
        raw = fs.readFileSync(abs, "utf8");
      } catch {
        continue;
      }

      delChunksStmt.run(f.path);
      const lines = raw.split(/\r?\n/);
      const syms = (symbolsByFile.get(f.path) ?? []).slice(0, MAX_CHUNKS_PER_FILE);

      if (syms.length > 0) {
        for (const s of syms) {
          const sLine = Math.max(1, s.startLine);
          const eLine = Math.min(lines.length, Math.max(sLine, s.endLine));
          // Include up to 3 comment lines immediately above declaration for semantic doc context
          const docStart = Math.max(1, sLine - 3);
          const bodySlice = lines.slice(docStart - 1, Math.min(eLine, sLine + 45)).join("\n").slice(0, MAX_CHUNK_CHARS);
          const docText = [
            f.path,
            s.name,
            s.kind,
            s.signature,
            tokenizeCodeText(`${f.path} ${s.name} ${bodySlice}`).slice(0, 120).join(" "),
          ].join(" ");
          const vec = computeHybridCodeVector(`${f.path} ${s.name} ${s.signature} ${bodySlice}`, true);
          const preview = formatFileWithHashAnchors(raw, sLine, Math.min(eLine, sLine + 14));
          insChunkStmt.run(f.path, s.name, s.kind, sLine, eLine, docText, preview, float32ToBuffer(vec));
        }
      } else {
        // File without parsed functions/classes: chunk into overlapping 50-line windows
        const step = 45;
        let chunkCount = 0;
        for (let start = 1; start <= lines.length && chunkCount < 10; start += step) {
          const end = Math.min(lines.length, start + 50);
          const bodySlice = lines.slice(start - 1, end).join("\n").slice(0, MAX_CHUNK_CHARS);
          if (!bodySlice.trim()) continue;
          const symName = `${path.basename(f.path)}:${start}-${end}`;
          const docText = `${f.path} ${tokenizeCodeText(`${f.path} ${bodySlice}`).slice(0, 120).join(" ")}`;
          const vec = computeHybridCodeVector(`${f.path} ${bodySlice}`, true);
          const preview = formatFileWithHashAnchors(raw, start, Math.min(end, start + 14));
          insChunkStmt.run(f.path, symName, "module", start, end, docText, preview, float32ToBuffer(vec));
          chunkCount++;
        }
      }

      upsertFileStmt.run(f.path, f.mtime_ms, f.size);
      indexedNow++;
    }

    semDb.exec("COMMIT");
    inTx = false;
  } catch {
    if (inTx) {
      try {
        semDb.exec("ROLLBACK");
      } catch {
        // Ignore rollback failure
      }
    }
  }

  const cnt = semDb.prepare(`SELECT COUNT(*) AS cnt FROM sem_chunks`).get();
  return { totalChunks: Number(cnt?.cnt ?? 0), indexedNow };
}

/**
 * Hybrid Semantic Vector + SQLite FTS5 BM25 + AST Chunk Search fused with
 * Reciprocal Rank Fusion (RRF). Works 100% locally in <60ms with zero external API keys,
 * handling both exact symbols and bilingual conceptual queries ("pembayaran gagal", "race condition").
 */
export function semanticCodeSearch(
  cwd: string,
  query: string,
  options?: {
    subpath?: string;
    limit?: number;
    baseDataDir?: string;
  }
): SemanticCodeSearchResult {
  const startedAt = Date.now();
  const cleanQuery = (query || "").trim();
  if (!cleanQuery) {
    return {
      ok: false,
      query: cleanQuery,
      expandedConcepts: [],
      matches: [],
      stats: { totalChunks: 0, indexedNow: 0, durationMs: Date.now() - startedAt },
      error: "Query cannot be empty.",
    };
  }

  const syncStats = syncCodeGraph(cwd, { baseDataDir: options?.baseDataDir });
  const semDb = openSemanticDb(cwd, options?.baseDataDir);
  if (!semDb) {
    return {
      ok: false,
      query: cleanQuery,
      expandedConcepts: [],
      matches: [],
      stats: { totalChunks: 0, indexedNow: 0, durationMs: Date.now() - startedAt },
      error: "SQLite unavailable for semantic code search.",
    };
  }

  const { totalChunks, indexedNow } = syncSemanticIndex(
    cwd,
    semDb,
    syncStats.dbPath,
    options?.baseDataDir
  );

  const queryTokens = Array.from(new Set(tokenizeCodeText(cleanQuery)));
  const expandedSet = new Set<string>(queryTokens);
  for (const tok of queryTokens) {
    const peers = CONCEPT_LOOKUP.get(tok);
    if (peers) {
      for (const p of peers.slice(0, 6)) expandedSet.add(p);
    }
  }
  const expandedConcepts = Array.from(expandedSet).slice(0, 18);

  const subpathNorm = (options?.subpath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
  const limit = Math.max(1, Math.min(options?.limit ?? 8, 20));

  // Signal 1: FTS5 BM25 Lexical + Expanded-Concept Recall
  const bm25RankById = new Map<number, number>();
  const ftsTerms = expandedConcepts
    .map((t) => `"${t.replace(/"/g, "")}"*`)
    .slice(0, 14)
    .join(" OR ");

  if (ftsTerms) {
    try {
      const ftsRows = semDb
        .prepare(
          `SELECT c.id, c.file_path, bm25(sem_chunks_fts) AS rank
           FROM sem_chunks_fts f
           JOIN sem_chunks c ON c.id = f.rowid
           WHERE sem_chunks_fts MATCH ?
           ORDER BY rank ASC
           LIMIT 80`
        )
        .all(ftsTerms);
      let pos = 1;
      for (const r of ftsRows) {
        const fp = String(r.file_path).toLowerCase();
        if (subpathNorm && !fp.startsWith(subpathNorm)) continue;
        bm25RankById.set(Number(r.id), pos++);
      }
    } catch {
      // Continue with vector pass
    }
  }

  // Signal 2: Dense Cosine Vector Similarity over AST chunks
  const queryVec = computeHybridCodeVector(cleanQuery, true);
  const allRows = subpathNorm
    ? semDb
        .prepare(
          `SELECT id, file_path, symbol_name, kind, start_line, end_line, preview, vec
           FROM sem_chunks
           WHERE LOWER(file_path) LIKE ?`
        )
        .all(`${subpathNorm}%`)
    : semDb
        .prepare(
          `SELECT id, file_path, symbol_name, kind, start_line, end_line, preview, vec
           FROM sem_chunks`
        )
        .all();

  interface ScoredChunk {
    id: number;
    file: string;
    symbol: string;
    kind: string;
    startLine: number;
    endLine: number;
    preview: string;
    vectorScore: number;
    bm25Rank: number | null;
    rrfScore: number;
  }

  const vectorScored: ScoredChunk[] = [];
  for (const r of allRows) {
    const vecBlob = r.vec as Uint8Array;
    const vectorScore = dotProductBuffer(queryVec, vecBlob);
    const id = Number(r.id);
    const bm25Rank = bm25RankById.get(id) ?? null;
    if (vectorScore < 0.08 && bm25Rank === null) continue;
    vectorScored.push({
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
    });
  }

  // Assign Vector rank and fuse with BM25 rank via Reciprocal Rank Fusion (RRF, k = 30)
  vectorScored.sort((a, b) => b.vectorScore - a.vectorScore);
  const RRF_K = 30;
  for (let i = 0; i < vectorScored.length; i++) {
    const item = vectorScored[i];
    const vecRank = i + 1;
    const vecPart = 1 / (RRF_K + vecRank);
    const bm25Part = item.bm25Rank !== null ? 1.15 / (RRF_K + item.bm25Rank) : 0;
    // Slight tie-breaker boost for raw cosine alignment and exported/non-test source files
    const isTestFile = /(?:^|\/)(?:tests?|__tests__)\/|\.test\.|\.spec\./i.test(item.file);
    const testPenalty = isTestFile ? 0.85 : 1.0;
    item.rrfScore = (vecPart + bm25Part + Math.max(0, item.vectorScore) * 0.025) * testPenalty;
  }

  vectorScored.sort((a, b) => b.rrfScore - a.rrfScore);
  const topMatches: SemanticCodeMatch[] = vectorScored.slice(0, limit).map((m) => ({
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
    matches: topMatches,
    stats: {
      totalChunks,
      indexedNow,
      durationMs: Date.now() - startedAt,
    },
  };
}
