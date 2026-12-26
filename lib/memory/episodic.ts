import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { redactSecrets } from "@/lib/secret-mask";
import {
  type EpisodicMemoryCategory,
  type EpisodicMemoryKind,
  type EpisodicMemoryRecord,
  type EpisodicMemorySource,
  buildFtsQuery,
  mapEpisodicRow,
  normalizeMemoryTopicKey,
  openMemoryIndexDb,
} from "@/lib/memory/db";
import {
  MEMORY_DELETION_SCOPE_NOTICE,
  MEMORY_TTL_MS,
  buildRecallReason,
  computeMemoryExpiry,
  formatPromptMemoryTag,
  normalizeMemoryFilePath,
  resolveMemoryKind,
  resolveMemorySource,
} from "@/lib/memory/episodic-provenance";

export { MEMORY_DELETION_SCOPE_NOTICE, MEMORY_TTL_MS };

export interface UpsertEpisodicMemoryInput {
  scope?: string;
  category: EpisodicMemoryCategory;
  memoryKind?: EpisodicMemoryKind;
  sourceKind?: EpisodicMemorySource;
  topicKey?: string;
  title: string;
  content: string;
  confidence?: number;
  sourceTurnId?: string;
  confirmedAt?: number | null;
  ttlMs?: number | null;
  expiresAt?: number | null;
  filePath?: string | null;
  fileHash?: string | null;
  expectedScopeGeneration?: number;
  nowMs?: number;
  baseDataDir?: string;
}

export interface UpsertEpisodicMemoryResult {
  ok: boolean;
  action: "inserted" | "reinforced" | "superseded" | "rejected" | "unavailable";
  id?: number;
  supersededId?: number;
  conflict?: boolean;
  versionHash?: string;
  reason?: string;
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export function computeMemoryVersionHash(rec: Pick<
  EpisodicMemoryRecord,
  "id" | "scope" | "title" | "content" | "status" | "lastUsedAt"
>): string {
  return sha256Hex(
    `${rec.id}|${rec.scope}|${rec.title}|${rec.content}|${rec.status}|${rec.lastUsedAt}`
  ).slice(0, 16);
}

export function getMemoryScopeGeneration(scope: string, baseDataDir?: string): number {
  const cleanScope = (scope || "").trim();
  if (!cleanScope) return 1;
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return 1;
  try {
    const row = db
      .prepare(`SELECT generation FROM episodic_scope_generations WHERE scope = ?`)
      .get(cleanScope);
    return Number(row?.generation ?? 1);
  } catch {
    return 1;
  }
}

function bumpScopeGeneration(
  db: NonNullable<ReturnType<typeof openMemoryIndexDb>>,
  scope: string,
  now: number
): number {
  const currentRow = db
    .prepare(`SELECT generation FROM episodic_scope_generations WHERE scope = ?`)
    .get(scope);
  const nextGen = Number(currentRow?.generation ?? 1) + 1;
  db.prepare(
    `INSERT INTO episodic_scope_generations (scope, generation, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(scope) DO UPDATE SET generation = excluded.generation, updated_at = excluded.updated_at`
  ).run(scope, nextGen, now);
  return nextGen;
}

function recordDeletionTombstone(
  db: NonNullable<ReturnType<typeof openMemoryIndexDb>>,
  scope: string,
  topicKey: string,
  content: string,
  generation: number,
  now: number
): void {
  const normTopic = topicKey.trim().toLowerCase();
  const normContent = content.trim().toLowerCase().replace(/\s+/g, " ");
  // Store ONLY SHA-256 hashes — NEVER persist raw deleted memory content in tombstones.
  db.prepare(
    `INSERT INTO episodic_deletion_tombstones (scope, topic_hash, content_hash, scope_generation, deleted_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(scope, sha256Hex(normTopic), sha256Hex(normContent), generation, now);
}

function isBlockedByDeletionTombstone(
  db: NonNullable<ReturnType<typeof openMemoryIndexDb>>,
  scope: string,
  topicKey: string,
  content: string
): boolean {
  const topicHash = sha256Hex(topicKey.trim().toLowerCase());
  const contentHash = sha256Hex(content.trim().toLowerCase().replace(/\s+/g, " "));
  const row = db
    .prepare(
      `SELECT id FROM episodic_deletion_tombstones
       WHERE scope = ? AND (topic_hash = ? OR content_hash = ?)
       LIMIT 1`
    )
    .get(scope, topicHash, contentHash);
  return Boolean(row);
}

function computeNeedsReview(rec: EpisodicMemoryRecord, nowMs: number): boolean {
  if (rec.memoryKind === "hypothesis" && !rec.confirmedAt) return true;
  if (rec.expiresAt !== null && rec.expiresAt - nowMs <= 7 * 24 * 60 * 60 * 1000) return true;
  const ageDays = (nowMs - rec.createdAt) / (24 * 60 * 60 * 1000);
  return !rec.confirmedAt && ageDays >= 30;
}

const SUPERSEDE_CATEGORIES = new Set<EpisodicMemoryCategory>([
  "preference",
  "decision",
  "fact",
  "pitfall",
]);

function archiveOldEpisodesIfNeeded(db: NonNullable<ReturnType<typeof openMemoryIndexDb>>): void {
  const countRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM episodic_memories WHERE status = 'active'")
    .get();
  if (Number(countRow?.cnt ?? 0) <= 300) return;
  db.prepare(
    `UPDATE episodic_memories SET status = 'archived'
     WHERE id IN (
       SELECT id FROM episodic_memories
       WHERE status = 'active' AND category = 'episode'
       ORDER BY hit_count ASC, last_used_at ASC
       LIMIT 40
     )`
  ).run();
}

export function upsertEpisodicMemory(
  input: UpsertEpisodicMemoryInput
): UpsertEpisodicMemoryResult {
  const title = (input.title || "").trim().slice(0, 140);
  const content = (input.content || "").trim().slice(0, 1200);
  if (!title || !content) {
    return { ok: false, action: "rejected", reason: "Title and content are required." };
  }
  const combined = `${title}\n${content}`;
  const safety = scanMemorySafety(combined);
  if (!safety.safe) {
    return { ok: false, action: "rejected", reason: redactSecrets(safety.reason || "Unsafe memory content rejected.") };
  }
  if (redactSecrets(combined) !== combined) {
    return { ok: false, action: "rejected", reason: "Sensitive credential or secret detected and blocked from memory." };
  }

  const db = openMemoryIndexDb(input.baseDataDir);
  if (!db) {
    return { ok: false, action: "unavailable", reason: "node:sqlite unavailable" };
  }

  if (typeof input.scope === "string" && !input.scope.trim()) {
    return { ok: false, action: "rejected", reason: "Workspace scope cannot be empty." };
  }

  const scope = (input.scope || "global").trim();
  const category = input.category;
  const memoryKind = resolveMemoryKind(category, input.memoryKind);
  const sourceKind = resolveMemorySource(input.sourceKind);
  const topicKey = normalizeMemoryTopicKey(input.topicKey || title);
  const confidence = Math.min(1, Math.max(0.1, input.confidence ?? 0.8));
  const now = input.nowMs ?? Date.now();
  const confirmedAt = sourceKind === "user_confirmed" ? (input.confirmedAt ?? now) : null;
  const expiresAt = computeMemoryExpiry({
    memoryKind,
    nowMs: now,
    ttlMs: input.ttlMs,
    expiresAt: input.expiresAt,
  });
  const filePath = normalizeMemoryFilePath(input.filePath);
  const fileHash = (input.fileHash || "").trim() || null;

  // Guard against delayed background writes racing with a deletion or workspace wipe
  if (typeof input.expectedScopeGeneration === "number") {
    const curGenRow = db
      .prepare(`SELECT generation FROM episodic_scope_generations WHERE scope = ?`)
      .get(scope);
    const curGen = Number(curGenRow?.generation ?? 1);
    if (input.expectedScopeGeneration < curGen) {
      return {
        ok: false,
        action: "rejected",
        reason: "Skipped delayed write from stale scope generation after delete or wipe.",
      };
    }
  }
  if (sourceKind !== "user_confirmed" && isBlockedByDeletionTombstone(db, scope, topicKey, content)) {
    return {
      ok: false,
      action: "rejected",
      reason: "Blocked delayed automatic write matching a deleted memory tombstone.",
    };
  }
  if (sourceKind === "user_confirmed") {
    // Explicit user re-addition clears matching tombstone for this topic/content
    const topicHash = sha256Hex(topicKey.trim().toLowerCase());
    const contentHash = sha256Hex(content.trim().toLowerCase().replace(/\s+/g, " "));
    db.prepare(
      `DELETE FROM episodic_deletion_tombstones WHERE scope = ? AND (topic_hash = ? OR content_hash = ?)`
    ).run(scope, topicHash, contentHash);
  }

  // Only match unexpired active rows so expired revisions are never revived by matching text
  const existingRows = db
    .prepare(
      `SELECT * FROM episodic_memories
       WHERE scope = ? AND category = ? AND topic_key = ? AND status = 'active'
         AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY last_used_at DESC LIMIT 5`
    )
    .all(scope, category, topicKey, now)
    .map(mapEpisodicRow);

  const normContent = content.toLowerCase().replace(/\s+/g, " ");
  const exact = existingRows.find(
    (r) => r.content.toLowerCase().replace(/\s+/g, " ") === normContent
  );
  if (exact) {
    const nextConfidence = Math.min(1, Math.max(exact.confidence, confidence) + 0.03);
    const nextSource = sourceKind === "user_confirmed" ? "user_confirmed" : exact.sourceKind;
    const nextConfirmedAt =
      sourceKind === "user_confirmed" ? (confirmedAt ?? now) : exact.confirmedAt;
    db.prepare(
      `UPDATE episodic_memories
       SET hit_count = hit_count + 1,
           confidence = ?,
           last_used_at = ?,
           source_kind = ?,
           confirmed_at = ?,
           expires_at = ?,
           file_path = COALESCE(?, file_path),
           file_hash = COALESCE(?, file_hash)
       WHERE id = ?`
    ).run(nextConfidence, now, nextSource, nextConfirmedAt, expiresAt, filePath, fileHash, exact.id);
    return { ok: true, action: "reinforced", id: exact.id };
  }

  let supersededId: number | undefined;
  const shouldSupersede = SUPERSEDE_CATEGORIES.has(category) || topicKey.startsWith("repo-rule-");
  if (existingRows.length > 0 && shouldSupersede) {
    supersededId = existingRows[0].id;
    db.prepare("UPDATE episodic_memories SET status = 'superseded' WHERE id = ?").run(supersededId);
  }

  const res = db
    .prepare(
      `INSERT INTO episodic_memories
        (scope, category, memory_kind, source_kind, topic_key, title, content, confidence, hit_count, status, supersedes_id, source_turn_id, created_at, last_used_at, confirmed_at, expires_at, file_path, file_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      scope, category, memoryKind, sourceKind, topicKey, title, content, confidence,
      supersededId ?? null, input.sourceTurnId ?? null, now, now, confirmedAt, expiresAt, filePath, fileHash
    );

  archiveOldEpisodesIfNeeded(db);

  return {
    ok: true,
    action: supersededId ? "superseded" : "inserted",
    id: Number(res.lastInsertRowid),
    ...(supersededId ? { supersededId } : {}),
  };
}

function checkCodeFactVerification(
  rec: EpisodicMemoryRecord,
  workspaceRoot?: string
): "verified" | "withhold_unverifiable" | "stale_on_disk" {
  if (!rec.filePath || !rec.fileHash) return "verified";
  // Without a workspace root we cannot prove file state right now -> withhold without permanently superseding.
  if (!workspaceRoot) return "withhold_unverifiable";
  const rootResolved = path.resolve(workspaceRoot);
  const fullPath = path.resolve(rootResolved, rec.filePath);
  const rel = path.relative(rootResolved, fullPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return "withhold_unverifiable";
  try {
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      return "stale_on_disk";
    }
    const bytes = fs.readFileSync(fullPath);
    const currentHash = crypto.createHash("sha256").update(bytes).digest("hex");
    return currentHash === rec.fileHash ? "verified" : "stale_on_disk";
  } catch {
    return "withhold_unverifiable";
  }
}

function isCodeFactStaleOnDisk(
  rec: EpisodicMemoryRecord,
  workspaceRoot?: string
): boolean {
  return checkCodeFactVerification(rec, workspaceRoot) === "stale_on_disk";
}

export function recallRelevantMemories(
  query: string,
  options?: {
    workspaceScope?: string;
    workspaceRoot?: string;
    limit?: number;
    minScore?: number;
    baseDataDir?: string;
    touchHits?: boolean;
    nowMs?: number;
  }
): EpisodicMemoryRecord[] {
  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];

  const limit = Math.min(Math.max(options?.limit ?? 5, 1), 15);
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return [];

  const wsScope = options?.workspaceScope?.trim() || "";
  const now = options?.nowMs ?? Date.now();

  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = db
      .prepare(
        `SELECT m.*, bm25(episodic_memories_fts) AS bm25_rank
         FROM episodic_memories_fts f
         JOIN episodic_memories m ON m.id = f.rowid
         WHERE episodic_memories_fts MATCH ?
           AND m.status = 'active'
           AND (m.expires_at IS NULL OR m.expires_at > ?)
           AND (m.scope = 'global' OR m.scope = ?)
         ORDER BY bm25_rank ASC
         LIMIT ?`
      )
      .all(ftsQuery, now, wsScope || "global", limit * 3);
  } catch {
    return [];
  }

  if (rows.length === 0) return [];

  const staleIds: number[] = [];
  const scored: EpisodicMemoryRecord[] = [];
  for (const r of rows) {
    const rec = mapEpisodicRow(r);
    const codeVerdict = checkCodeFactVerification(rec, options?.workspaceRoot);
    if (codeVerdict === "stale_on_disk") {
      staleIds.push(rec.id);
      continue;
    }
    if (codeVerdict === "withhold_unverifiable") {
      continue;
    }
    const bm25Norm = Math.min(1, Math.abs(Number(r.bm25_rank ?? 0)) / 10);
    const ageDays = Math.max(0, (now - rec.lastUsedAt) / (1000 * 60 * 60 * 24));
    const recencyBoost = 1 / (1 + ageDays / 14);
    const scopeBoost = wsScope && rec.scope === wsScope ? 1 : 0.4;
    const categoryBoost = rec.category === "preference" || rec.category === "pitfall" ? 0.12 : 0;
    const trustBoost =
      rec.sourceKind === "user_confirmed" ? 0.08 : rec.memoryKind === "hypothesis" ? -0.06 : 0;
    const score =
      bm25Norm * 0.5 +
      rec.confidence * 0.22 +
      recencyBoost * 0.16 +
      scopeBoost * 0.12 +
      categoryBoost +
      trustBoost;
    if (options?.minScore !== undefined && score < options.minScore) {
      continue;
    }
    scored.push({ ...rec, score, recallReason: buildRecallReason(rec, wsScope) });
  }

  if (staleIds.length > 0) {
    const supersedeStmt = db.prepare(`UPDATE episodic_memories SET status = 'superseded' WHERE id = ?`);
    for (const staleId of staleIds) supersedeStmt.run(staleId);
  }

  if (scored.length === 0) return [];

  scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const top = scored.slice(0, limit);

  if (options?.touchHits !== false && top.length > 0) {
    // Reading never updates confirmed_at; it only records hit count and last_used_at.
    const stmt = db.prepare(
      `UPDATE episodic_memories SET hit_count = hit_count + 1, last_used_at = ? WHERE id = ?`
    );
    for (const item of top) stmt.run(now, item.id);
  }

  return top;
}

export function listScopedMemoriesByTopicPrefix(
  scope: string,
  topicPrefix: string,
  options?: { limit?: number; baseDataDir?: string; nowMs?: number }
): EpisodicMemoryRecord[] {
  const cleanScope = (scope || "").trim();
  const cleanPrefix = (topicPrefix || "").trim();
  if (!cleanScope || !cleanPrefix) return [];

  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];

  const limit = Math.min(Math.max(options?.limit ?? 12, 1), 50);
  const escapedPrefix = cleanPrefix.replace(/[\\%_]/g, "\\$&");
  const now = options?.nowMs ?? Date.now();
  try {
    const rows = db
      .prepare(
        `SELECT * FROM episodic_memories
         WHERE scope = ?
           AND status = 'active'
           AND (expires_at IS NULL OR expires_at > ?)
           AND topic_key LIKE ? ESCAPE '\\'
         ORDER BY hit_count DESC, confidence DESC, last_used_at DESC
         LIMIT ?`
      )
      .all(cleanScope, now, `${escapedPrefix}%`, limit);
    return rows.map(mapEpisodicRow);
  } catch {
    return [];
  }
}

export function deleteEpisodicMemoryById(id: string | number, baseDataDir?: string): boolean {
  const numId = typeof id === "number" ? id : Number(String(id || "").trim());
  if (!Number.isFinite(numId) || numId <= 0) return false;
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return false;
  try {
    const res = db
      .prepare(`DELETE FROM episodic_memories WHERE id = ?`)
      .run(Math.floor(numId)) as { changes?: number };
    return (res?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

export function deleteScopedMemoryById(
  id: string | number,
  scope: string,
  baseDataDir?: string
): boolean {
  const numId = typeof id === "number" ? id : Number(String(id || "").trim());
  const cleanScope = (scope || "").trim();
  if (!Number.isFinite(numId) || numId <= 0 || !cleanScope) return false;
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return false;
  try {
    const existing = db
      .prepare(`SELECT topic_key, content FROM episodic_memories WHERE id = ? AND scope = ?`)
      .get(Math.floor(numId), cleanScope);
    if (!existing) return false;
    const now = Date.now();
    const nextGen = bumpScopeGeneration(db, cleanScope, now);
    recordDeletionTombstone(
      db,
      cleanScope,
      String(existing.topic_key ?? ""),
      String(existing.content ?? ""),
      nextGen,
      now
    );
    const res = db
      .prepare(`DELETE FROM episodic_memories WHERE id = ? AND scope = ?`)
      .run(Math.floor(numId), cleanScope) as { changes?: number };
    return (res?.changes ?? 0) > 0;
  } catch {
    return false;
  }
}

export function deleteMemoriesByWorkspaceScope(
  scope: string,
  baseDataDir?: string
): { deletedCount: number; ok: boolean } {
  const cleanScope = (scope || "").trim();
  if (!cleanScope || cleanScope === "global") {
    return { deletedCount: 0, ok: false };
  }
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return { deletedCount: 0, ok: false };
  try {
    const res = db
      .prepare(`DELETE FROM episodic_memories WHERE scope = ?`)
      .run(cleanScope) as { changes?: number };
    return { deletedCount: Number(res?.changes ?? 0), ok: true };
  } catch {
    return { deletedCount: 0, ok: false };
  }
}

export function deleteMemoriesByWorkspaceScopeConfirmed(params: {
  scope: string;
  expectedActiveCount: number;
  baseDataDir?: string;
  nowMs?: number;
}): {
  ok: boolean;
  mismatch: boolean;
  actualActiveCount: number;
  deletedActiveCount: number;
  purgedRows: number;
  scopeGeneration?: number;
  remainingSummary?: {
    globalActiveCount: number;
    otherWorkspacesActiveCount: number;
    historyPreserved: boolean;
    backupsPreserved: boolean;
  };
} {
  const cleanScope = (params.scope || "").trim();
  if (!cleanScope || cleanScope === "global") {
    return { ok: false, mismatch: false, actualActiveCount: 0, deletedActiveCount: 0, purgedRows: 0 };
  }
  const db = openMemoryIndexDb(params.baseDataDir);
  if (!db) {
    return { ok: false, mismatch: false, actualActiveCount: 0, deletedActiveCount: 0, purgedRows: 0 };
  }
  const now = params.nowMs ?? Date.now();
  db.exec("BEGIN IMMEDIATE;");
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM episodic_memories
         WHERE scope = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`
      )
      .get(cleanScope, now);
    const actualActiveCount = Number(row?.cnt ?? 0);
    if (actualActiveCount !== params.expectedActiveCount) {
      db.exec("ROLLBACK;");
      return {
        ok: false,
        mismatch: true,
        actualActiveCount,
        deletedActiveCount: 0,
        purgedRows: 0,
      };
    }
    const doomedRows = db
      .prepare(`SELECT topic_key, content FROM episodic_memories WHERE scope = ?`)
      .all(cleanScope);
    const nextGen = bumpScopeGeneration(db, cleanScope, now);
    for (const doomed of doomedRows) {
      recordDeletionTombstone(
        db,
        cleanScope,
        String(doomed.topic_key ?? ""),
        String(doomed.content ?? ""),
        nextGen,
        now
      );
    }
    const res = db
      .prepare(`DELETE FROM episodic_memories WHERE scope = ?`)
      .run(cleanScope) as { changes?: number };
    const globalRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM episodic_memories
         WHERE scope = 'global' AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`
      )
      .get(now);
    const otherRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM episodic_memories
         WHERE scope != 'global' AND scope != ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)`
      )
      .get(cleanScope, now);
    db.exec("COMMIT;");
    return {
      ok: true,
      mismatch: false,
      actualActiveCount,
      deletedActiveCount: actualActiveCount,
      purgedRows: Number(res?.changes ?? 0),
      scopeGeneration: nextGen,
      remainingSummary: {
        globalActiveCount: Number(globalRow?.cnt ?? 0),
        otherWorkspacesActiveCount: Number(otherRow?.cnt ?? 0),
        historyPreserved: true,
        backupsPreserved: true,
      },
    };
  } catch {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    return { ok: false, mismatch: false, actualActiveCount: 0, deletedActiveCount: 0, purgedRows: 0 };
  }
}

export function correctEpisodicMemory(params: {
  id: number;
  scope: string;
  newContent: string;
  newTitle?: string;
  newMemoryKind?: EpisodicMemoryKind;
  filePath?: string | null;
  fileHash?: string | null;
  expectedVersionHash?: string;
  nowMs?: number;
  baseDataDir?: string;
}): UpsertEpisodicMemoryResult {
  const cleanScope = (params.scope || "").trim();
  const content = (params.newContent || "").trim().slice(0, 1200);
  if (!cleanScope || !content) {
    return { ok: false, action: "rejected", reason: "Scope and replacement content are required." };
  }
  const combined = `${params.newTitle ?? ""}\n${content}`;
  const safety = scanMemorySafety(combined);
  if (!safety.safe || redactSecrets(combined) !== combined) {
    return { ok: false, action: "rejected", reason: "Sensitive or unsafe content rejected." };
  }
  const db = openMemoryIndexDb(params.baseDataDir);
  if (!db) return { ok: false, action: "unavailable", reason: "node:sqlite unavailable" };

  const anyRow = db
    .prepare(`SELECT * FROM episodic_memories WHERE id = ? AND scope = ?`)
    .get(Math.floor(params.id), cleanScope);
  if (!anyRow) {
    return { ok: false, action: "rejected", reason: "Memory entry not found in the specified scope." };
  }
  const existing = mapEpisodicRow(anyRow);
  if (existing.status !== "active") {
    return {
      ok: false,
      action: "rejected",
      conflict: true,
      reason: "Revision conflict: memory entry was already updated or superseded in another tab. Refresh to load the latest revision.",
    };
  }
  if (
    params.expectedVersionHash &&
    computeMemoryVersionHash(existing) !== params.expectedVersionHash
  ) {
    return {
      ok: false,
      action: "rejected",
      conflict: true,
      reason: "Revision conflict: memory entry changed since you opened it. Refresh to load the latest revision.",
    };
  }
  const now = params.nowMs ?? Date.now();
  const nextKind = params.newMemoryKind ?? existing.memoryKind;
  const nextExpiresAt = computeMemoryExpiry({ memoryKind: nextKind, nowMs: now });
  const nextFilePath =
    params.filePath !== undefined ? normalizeMemoryFilePath(params.filePath) : existing.filePath;
  const nextFileHash =
    params.fileHash !== undefined ? (params.fileHash || "").trim() || null : existing.fileHash;

  db.prepare(`UPDATE episodic_memories SET status = 'superseded', last_used_at = ? WHERE id = ?`).run(now, existing.id);
  const nextTitle = (params.newTitle || existing.title).trim().slice(0, 140);
  const res = db
    .prepare(
      `INSERT INTO episodic_memories
        (scope, category, memory_kind, source_kind, topic_key, title, content, confidence, hit_count, status, supersedes_id, source_turn_id, created_at, last_used_at, confirmed_at, expires_at, file_path, file_hash)
       VALUES (?, ?, ?, 'user_confirmed', ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      existing.scope,
      existing.category,
      nextKind,
      existing.topicKey,
      nextTitle,
      content,
      Math.max(existing.confidence, 0.9),
      existing.id,
      existing.sourceTurnId,
      now,
      now,
      now,
      nextExpiresAt,
      nextFilePath,
      nextFileHash
    );
  const newId = Number(res.lastInsertRowid);
  const versionHash = computeMemoryVersionHash({
    id: newId,
    scope: existing.scope,
    title: nextTitle,
    content,
    status: "active",
    lastUsedAt: now,
  });
  return { ok: true, action: "superseded", id: newId, supersededId: existing.id, versionHash };
}

export function countScopedActiveMemories(
  scope: string,
  options?: { baseDataDir?: string; nowMs?: number }
): number {
  const cleanScope = (scope || "").trim();
  if (!cleanScope) return 0;
  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return 0;
  const now = options?.nowMs ?? Date.now();
  try {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM episodic_memories
         WHERE scope = ?
           AND status = 'active'
           AND (expires_at IS NULL OR expires_at > ?)`
      )
      .get(cleanScope, now);
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

function mapRedactedScopedRow(
  row: Record<string, unknown>,
  cleanScope: string,
  nowMs = Date.now()
): EpisodicMemoryRecord {
  const rec = mapEpisodicRow(row);
  return {
    ...rec,
    title: redactSecrets(rec.title),
    content: redactSecrets(rec.content),
    versionHash: computeMemoryVersionHash(rec),
    needsReview: computeNeedsReview(rec, nowMs),
    recallReason: buildRecallReason(rec, cleanScope),
  };
}

export function listScopedEpisodicMemories(
  scope: string,
  options?: { limit?: number; offset?: number; baseDataDir?: string; nowMs?: number }
): EpisodicMemoryRecord[] {
  const cleanScope = (scope || "").trim();
  if (!cleanScope) return [];
  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];
  const now = options?.nowMs ?? Date.now();
  const hasLimit = typeof options?.limit === "number" && Number.isFinite(options.limit);
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  try {
    const rows = hasLimit
      ? db
          .prepare(
            `SELECT * FROM episodic_memories
             WHERE scope = ?
               AND status = 'active'
               AND (expires_at IS NULL OR expires_at > ?)
             ORDER BY last_used_at DESC, id DESC
             LIMIT ? OFFSET ?`
          )
          .all(cleanScope, now, Math.max(1, Math.floor(options!.limit!)), offset)
      : db
          .prepare(
            `SELECT * FROM episodic_memories
             WHERE scope = ?
               AND status = 'active'
               AND (expires_at IS NULL OR expires_at > ?)
             ORDER BY last_used_at DESC, id DESC`
          )
          .all(cleanScope, now);
    return rows.map((row) => mapRedactedScopedRow(row, cleanScope));
  } catch {
    return [];
  }
}

export interface EpisodicCursorPayload {
  scope: string;
  lastUsedAt: number;
  id: number;
}

export function encodeEpisodicCursor(payload: EpisodicCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeEpisodicCursor(
  raw: string | undefined | null,
  expectedScope: string
): { ok: true; cursor: EpisodicCursorPayload } | { ok: false; error: string } {
  const token = (raw || "").trim();
  if (!token) return { ok: false, error: "Empty pagination cursor." };
  try {
    const parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as Partial<EpisodicCursorPayload>;
    if (
      !parsed ||
      typeof parsed.scope !== "string" ||
      typeof parsed.lastUsedAt !== "number" ||
      !Number.isFinite(parsed.lastUsedAt) ||
      typeof parsed.id !== "number" ||
      !Number.isInteger(parsed.id) ||
      parsed.id <= 0
    ) {
      return { ok: false, error: "Invalid pagination cursor format." };
    }
    if (parsed.scope !== expectedScope) {
      return { ok: false, error: "Pagination cursor does not belong to this scope." };
    }
    return {
      ok: true,
      cursor: { scope: parsed.scope, lastUsedAt: parsed.lastUsedAt, id: parsed.id },
    };
  } catch {
    return { ok: false, error: "Malformed pagination cursor." };
  }
}

export function listScopedEpisodicMemoriesPage(
  scope: string,
  options?: {
    limit?: number;
    offset?: number;
    cursor?: string;
    baseDataDir?: string;
    nowMs?: number;
  }
): {
  items: EpisodicMemoryRecord[];
  totalCount: number;
  hasMore: boolean;
  limit: number;
  offset: number;
  nextOffset: number | null;
  nextCursor: string | null;
  cursorError?: string;
} {
  const cleanScope = (scope || "").trim();
  const limit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 100)));
  const offset = Math.max(0, Math.floor(options?.offset ?? 0));
  const now = options?.nowMs ?? Date.now();
  const totalCount = countScopedActiveMemories(cleanScope, {
    baseDataDir: options?.baseDataDir,
    nowMs: now,
  });

  if (options?.cursor) {
    const decoded = decodeEpisodicCursor(options.cursor, cleanScope);
    if (!decoded.ok) {
      return {
        items: [],
        totalCount,
        hasMore: false,
        limit,
        offset,
        nextOffset: null,
        nextCursor: null,
        cursorError: decoded.error,
      };
    }
    const db = openMemoryIndexDb(options?.baseDataDir);
    if (!db) {
      return {
        items: [],
        totalCount,
        hasMore: false,
        limit,
        offset,
        nextOffset: null,
        nextCursor: null,
      };
    }
    const rows = db
      .prepare(
        `SELECT * FROM episodic_memories
         WHERE scope = ?
           AND status = 'active'
           AND (expires_at IS NULL OR expires_at > ?)
           AND (last_used_at < ? OR (last_used_at = ? AND id < ?))
         ORDER BY last_used_at DESC, id DESC
         LIMIT ?`
      )
      .all(
        cleanScope,
        now,
        decoded.cursor.lastUsedAt,
        decoded.cursor.lastUsedAt,
        decoded.cursor.id,
        limit + 1
      );
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const items = pageRows.map((row) => mapRedactedScopedRow(row, cleanScope));
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeEpisodicCursor({ scope: cleanScope, lastUsedAt: last.lastUsedAt, id: last.id })
        : null;
    const nextOffset = hasMore ? offset + items.length : null;
    return { items, totalCount, hasMore, limit, offset, nextOffset, nextCursor };
  }

  const items = listScopedEpisodicMemories(cleanScope, {
    baseDataDir: options?.baseDataDir,
    nowMs: now,
    limit,
    offset,
  });
  const hasMore = offset + items.length < totalCount;
  const last = items[items.length - 1];
  const nextOffset = hasMore ? offset + items.length : null;
  const nextCursor =
    hasMore && last
      ? encodeEpisodicCursor({ scope: cleanScope, lastUsedAt: last.lastUsedAt, id: last.id })
      : null;
  return {
    items,
    totalCount,
    hasMore,
    limit,
    offset,
    nextOffset,
    nextCursor,
  };
}

export function exportScopedMemories(
  scope: string,
  baseDataDir?: string,
  options?: { nowMs?: number; pageSize?: number }
): EpisodicMemoryRecord[] {
  const cleanScope = (scope || "").trim();
  if (!cleanScope) return [];
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return [];
  const pageSize = Math.max(1, Math.floor(options?.pageSize ?? 200));
  const now = options?.nowMs ?? Date.now();
  const all: EpisodicMemoryRecord[] = [];
  let lastId = 0;
  try {
    const stmt = db.prepare(
      `SELECT * FROM episodic_memories
       WHERE scope = ?
         AND status = 'active'
         AND (expires_at IS NULL OR expires_at > ?)
         AND id > ?
       ORDER BY id ASC
       LIMIT ?`
    );
    for (;;) {
      const batch = stmt.all(cleanScope, now, lastId, pageSize);
      if (batch.length === 0) break;
      for (const row of batch) {
        const mapped = mapRedactedScopedRow(row, cleanScope);
        all.push(mapped);
        lastId = mapped.id;
      }
      if (batch.length < pageSize) break;
    }
    return all;
  } catch {
    return [];
  }
}

export function invalidateStaleCodeFacts(params: {
  scope: string;
  filePath: string;
  currentFileHash: string;
  baseDataDir?: string;
}): number {
  const cleanScope = (params.scope || "").trim();
  const cleanPath = normalizeMemoryFilePath(params.filePath);
  const cleanHash = (params.currentFileHash || "").trim();
  if (!cleanScope || !cleanPath || !cleanHash) return 0;
  const db = openMemoryIndexDb(params.baseDataDir);
  if (!db) return 0;
  try {
    const res = db
      .prepare(
        `UPDATE episodic_memories
         SET status = 'superseded'
         WHERE scope = ?
           AND file_path = ?
           AND status = 'active'
           AND file_hash IS NOT NULL
           AND file_hash != ?`
      )
      .run(cleanScope, cleanPath, cleanHash) as { changes?: number };
    return Number(res?.changes ?? 0);
  } catch {
    return 0;
  }
}

export function rebuildMemoryFtsIndex(baseDataDir?: string): boolean {
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return false;
  try {
    db.exec(`INSERT INTO episodic_memories_fts(episodic_memories_fts) VALUES('rebuild')`);
    return true;
  } catch {
    return false;
  }
}

export function buildEpisodicMemoryPromptBlock(
  query: string,
  workspaceScope?: string,
  baseDataDir?: string,
  workspaceRoot?: string
): { block: string; count: number } {
  const recalled = recallRelevantMemories(query, {
    workspaceScope,
    workspaceRoot,
    limit: 5,
    baseDataDir,
    touchHits: true,
  });
  if (recalled.length === 0) return { block: "", count: 0 };

  const lines: string[] = [];
  let totalChars = 0;
  for (const m of recalled) {
    const tag = formatPromptMemoryTag(m);
    const line = `- [${tag}] ${m.title}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 240)}`;
    if (totalChars + line.length > 1450) break;
    lines.push(line);
    totalChars += line.length;
  }
  if (lines.length === 0) return { block: "", count: 0 };

  return {
    block: [
      "<recalled_episodic_memory>",
      "Recalled memories from prior sessions (apply confirmed preferences; verify project facts and hypotheses against current code):",
      ...lines,
      "</recalled_episodic_memory>",
    ].join("\n"),
    count: lines.length,
  };
}
