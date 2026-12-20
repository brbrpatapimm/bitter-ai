import "server-only";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { redactSecrets } from "@/lib/secret-mask";
import {
  type EpisodicMemoryCategory,
  type EpisodicMemoryRecord,
  buildFtsQuery,
  mapEpisodicRow,
  normalizeMemoryTopicKey,
  openMemoryIndexDb,
} from "@/lib/memory/db";

export interface UpsertEpisodicMemoryInput {
  scope?: string;
  category: EpisodicMemoryCategory;
  topicKey?: string;
  title: string;
  content: string;
  confidence?: number;
  sourceTurnId?: string;
  baseDataDir?: string;
}

export interface UpsertEpisodicMemoryResult {
  ok: boolean;
  action: "inserted" | "reinforced" | "superseded" | "rejected" | "unavailable";
  id?: number;
  supersededId?: number;
  reason?: string;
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

  const scope = (input.scope || "global").trim() || "global";
  const category = input.category;
  const topicKey = normalizeMemoryTopicKey(input.topicKey || title);
  const confidence = Math.min(1, Math.max(0.1, input.confidence ?? 0.8));
  const now = Date.now();

  const existingRows = db
    .prepare(
      `SELECT * FROM episodic_memories
       WHERE scope = ? AND category = ? AND topic_key = ? AND status = 'active'
       ORDER BY last_used_at DESC LIMIT 5`
    )
    .all(scope, category, topicKey)
    .map(mapEpisodicRow);

  const normContent = content.toLowerCase().replace(/\s+/g, " ");
  const exact = existingRows.find(
    (r) => r.content.toLowerCase().replace(/\s+/g, " ") === normContent
  );
  if (exact) {
    const nextConfidence = Math.min(1, Math.max(exact.confidence, confidence) + 0.03);
    db.prepare(
      `UPDATE episodic_memories
       SET hit_count = hit_count + 1, confidence = ?, last_used_at = ?
       WHERE id = ?`
    ).run(nextConfidence, now, exact.id);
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
        (scope, category, topic_key, title, content, confidence, hit_count, status, supersedes_id, source_turn_id, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?)`
    )
    .run(
      scope, category, topicKey, title, content, confidence,
      supersededId ?? null, input.sourceTurnId ?? null, now, now
    );

  archiveOldEpisodesIfNeeded(db);

  return {
    ok: true,
    action: supersededId ? "superseded" : "inserted",
    id: Number(res.lastInsertRowid),
    ...(supersededId ? { supersededId } : {}),
  };
}

export function recallRelevantMemories(
  query: string,
  options?: {
    workspaceScope?: string;
    limit?: number;
    baseDataDir?: string;
    touchHits?: boolean;
  }
): EpisodicMemoryRecord[] {
  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];

  const limit = Math.min(Math.max(options?.limit ?? 5, 1), 15);
  const ftsQuery = buildFtsQuery(query);
  if (!ftsQuery) return [];

  const wsScope = options?.workspaceScope?.trim() || "";
  const now = Date.now();

  let rows: Array<Record<string, unknown>> = [];
  try {
    rows = db
      .prepare(
        `SELECT m.*, bm25(episodic_memories_fts) AS bm25_rank
         FROM episodic_memories_fts f
         JOIN episodic_memories m ON m.id = f.rowid
         WHERE episodic_memories_fts MATCH ?
           AND m.status = 'active'
           AND (m.scope = 'global' OR m.scope = ?)
         ORDER BY bm25_rank ASC
         LIMIT ?`
      )
      .all(ftsQuery, wsScope || "global", limit * 3);
  } catch {
    return [];
  }

  if (rows.length === 0) return [];

  const scored = rows.map((r) => {
    const rec = mapEpisodicRow(r);
    const bm25Norm = Math.min(1, Math.abs(Number(r.bm25_rank ?? 0)) / 10);
    const ageDays = Math.max(0, (now - rec.lastUsedAt) / (1000 * 60 * 60 * 24));
    const recencyBoost = 1 / (1 + ageDays / 14);
    const scopeBoost = wsScope && rec.scope === wsScope ? 1 : 0.4;
    const categoryBoost = rec.category === "preference" || rec.category === "pitfall" ? 0.12 : 0;
    const score =
      bm25Norm * 0.5 + rec.confidence * 0.22 + recencyBoost * 0.16 + scopeBoost * 0.12 + categoryBoost;
    return { ...rec, score };
  });

  scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const top = scored.slice(0, limit);

  if (options?.touchHits !== false && top.length > 0) {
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
  options?: { limit?: number; baseDataDir?: string }
): EpisodicMemoryRecord[] {
  const cleanScope = (scope || "").trim();
  const cleanPrefix = (topicPrefix || "").trim();
  if (!cleanScope || !cleanPrefix) return [];

  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];

  const limit = Math.min(Math.max(options?.limit ?? 12, 1), 50);
  const escapedPrefix = cleanPrefix.replace(/[\\%_]/g, "\\$&");
  try {
    const rows = db
      .prepare(
        `SELECT * FROM episodic_memories
         WHERE scope = ?
           AND status = 'active'
           AND topic_key LIKE ? ESCAPE '\\'
         ORDER BY hit_count DESC, confidence DESC, last_used_at DESC
         LIMIT ?`
      )
      .all(cleanScope, `${escapedPrefix}%`, limit);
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

export function correctEpisodicMemory(params: {
  id: number;
  scope: string;
  newContent: string;
  newTitle?: string;
  baseDataDir?: string;
}): UpsertEpisodicMemoryResult {
  const cleanScope = (params.scope || "").trim();
  const content = (params.newContent || "").trim().slice(0, 1200);
  if (!cleanScope || !content) {
    return { ok: false, action: "rejected", reason: "Scope and replacement content are required." };
  }
  const safety = scanMemorySafety(`${params.newTitle ?? ""}\n${content}`);
  if (!safety.safe || redactSecrets(content) !== content) {
    return { ok: false, action: "rejected", reason: "Sensitive or unsafe content rejected." };
  }
  const db = openMemoryIndexDb(params.baseDataDir);
  if (!db) return { ok: false, action: "unavailable", reason: "node:sqlite unavailable" };

  const existingRow = db
    .prepare(`SELECT * FROM episodic_memories WHERE id = ? AND scope = ? AND status = 'active'`)
    .get(Math.floor(params.id), cleanScope);
  if (!existingRow) {
    return { ok: false, action: "rejected", reason: "Memory entry not found in the specified scope." };
  }
  const existing = mapEpisodicRow(existingRow);
  const now = Date.now();
  db.prepare(`UPDATE episodic_memories SET status = 'superseded', last_used_at = ? WHERE id = ?`).run(now, existing.id);
  const nextTitle = (params.newTitle || existing.title).trim().slice(0, 140);
  const res = db
    .prepare(
      `INSERT INTO episodic_memories
        (scope, category, topic_key, title, content, confidence, hit_count, status, supersedes_id, source_turn_id, created_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, ?)`
    )
    .run(
      existing.scope,
      existing.category,
      existing.topicKey,
      nextTitle,
      content,
      Math.max(existing.confidence, 0.9),
      existing.id,
      existing.sourceTurnId,
      now,
      now
    );
  return { ok: true, action: "superseded", id: Number(res.lastInsertRowid), supersededId: existing.id };
}

export function exportScopedMemories(scope: string, baseDataDir?: string): EpisodicMemoryRecord[] {
  const cleanScope = (scope || "").trim();
  if (!cleanScope) return [];
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return [];
  try {
    return db
      .prepare(`SELECT * FROM episodic_memories WHERE scope = ? AND status = 'active' ORDER BY last_used_at DESC`)
      .all(cleanScope)
      .map(mapEpisodicRow)
      .map((rec) => ({
        ...rec,
        title: redactSecrets(rec.title),
        content: redactSecrets(rec.content),
      }));
  } catch {
    return [];
  }
}

export function buildEpisodicMemoryPromptBlock(
  query: string,
  workspaceScope?: string,
  baseDataDir?: string
): { block: string; count: number } {
  const recalled = recallRelevantMemories(query, {
    workspaceScope,
    limit: 5,
    baseDataDir,
    touchHits: true,
  });
  if (recalled.length === 0) return { block: "", count: 0 };

  const lines: string[] = [];
  let totalChars = 0;
  for (const m of recalled) {
    const scopeTag = m.scope === "global" ? "global" : "workspace";
    const line = `- [${m.category}/${scopeTag}] ${m.title}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 260)}`;
    if (totalChars + line.length > 1500) break;
    lines.push(line);
    totalChars += line.length;
  }
  if (lines.length === 0) return { block: "", count: 0 };

  return {
    block: [
      "<recalled_episodic_memory>",
      "Verified relevant memories recalled from prior sessions (apply preferences/pitfalls automatically):",
      ...lines,
      "</recalled_episodic_memory>",
    ].join("\n"),
    count: lines.length,
  };
}
