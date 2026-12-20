import "server-only";

export const VECTOR_DIMS = 256;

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

export const CONCEPT_LOOKUP = new Map<string, string[]>();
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

    if (tok.length >= 4) {
      const padded = `^${tok}$`;
      const maxTrigrams = Math.min(padded.length - 2, 14);
      for (let i = 0; i < maxTrigrams; i++) {
        addFeature(`g:${padded.slice(i, i + 3)}`, tf * 0.45);
      }
    }

    if (expandConcepts) {
      const peers = CONCEPT_LOOKUP.get(tok);
      if (peers) {
        for (const p of peers.slice(0, 8)) {
          addFeature(`c:${p}`, tf * 0.55);
        }
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < VECTOR_DIMS; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm > 1e-9) {
    for (let i = 0; i < VECTOR_DIMS; i++) vec[i] /= norm;
  }
  return vec;
}

export function float32ToBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function dotProductBuffer(queryVec: Float32Array, blob: Uint8Array): number {
  if (!blob || blob.byteLength < VECTOR_DIMS * 4) return 0;
  const view = new Float32Array(blob.buffer, blob.byteOffset, VECTOR_DIMS);
  let sum = 0;
  for (let i = 0; i < VECTOR_DIMS; i++) {
    sum += queryVec[i] * view[i];
  }
  return sum;
}
