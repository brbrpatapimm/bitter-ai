import "server-only";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { type EpisodicMemoryRecord, mapEpisodicRow, openMemoryIndexDb } from "@/lib/memory/db";
import { rebuildMemoryFtsIndex } from "@/lib/memory/episodic";
import {
  canonicalWorkspaceEpisodicScope,
  legacyDisplaySlug,
  normalizeWorkspaceIdentity,
  readLegacyOwnershipRegistry,
  recordAmbiguousLegacyOwnership,
  resolveLegacyOwnershipRecord,
} from "@/lib/memory/workspace-identity";

export interface LegacySqliteMigrationResult {
  status: "none" | "already_migrated" | "migrated" | "ambiguous" | "unavailable";
  targetScope: string;
  migratedCount: number;
  backupPath?: string;
  candidates?: string[];
}

function findAmbiguousSqliteCandidates(
  db: NonNullable<ReturnType<typeof openMemoryIndexDb>>,
  rawKey: string,
  legacySlug: string,
  targetScope: string,
  knownWorkspaceKeys?: string[]
): string[] | null {
  const allKeys = Array.from(
    new Set([rawKey, ...(knownWorkspaceKeys ?? [])].map((k) => k.trim()).filter(Boolean))
  );
  const colliding = allKeys.filter((k) => legacyDisplaySlug(k) === legacySlug);
  const identity = normalizeWorkspaceIdentity(rawKey);
  const siblingScopes = db
    .prepare(`SELECT DISTINCT scope FROM episodic_memories WHERE scope LIKE ? AND scope != ?`)
    .all(`ws:${identity.displaySlug}-%`, targetScope)
    .map((r) => String(r.scope || ""))
    .filter((s) => /^ws:.+-[0-9a-f]{16}$/.test(s));

  if (colliding.length > 1) return colliding;
  if (siblingScopes.length > 0) return [rawKey, ...siblingScopes];
  return null;
}

export function migrateLegacySqliteWorkspaceScope(params: {
  workspaceKey: string;
  knownWorkspaceKeys?: string[];
  chosenOwnerKey?: string;
  baseDataDir?: string;
}): LegacySqliteMigrationResult {
  const rawKey = (params.workspaceKey || "").trim();
  if (!rawKey || rawKey === "global") {
    return { status: "none", targetScope: rawKey || "global", migratedCount: 0 };
  }
  const targetScope = canonicalWorkspaceEpisodicScope(rawKey);
  const db = openMemoryIndexDb(params.baseDataDir);
  if (!db) {
    return { status: "unavailable", targetScope, migratedCount: 0 };
  }

  const legacySlug = legacyDisplaySlug(rawKey);
  const legacyScopes = Array.from(
    new Set([`ws:${legacySlug}`, `ws:${rawKey}`, rawKey].filter((s) => s && s !== targetScope && s !== "global"))
  );
  if (legacyScopes.length === 0) {
    return { status: "none", targetScope, migratedCount: 0 };
  }

  const placeholders = legacyScopes.map(() => "?").join(", ");
  const legacyRows = db
    .prepare(`SELECT * FROM episodic_memories WHERE scope IN (${placeholders})`)
    .all(...legacyScopes);
  const existingTarget = db
    .prepare(`SELECT COUNT(*) AS cnt FROM episodic_memories WHERE scope = ?`)
    .get(targetScope);

  if (legacyRows.length === 0) {
    return {
      status: Number(existingTarget?.cnt ?? 0) > 0 ? "already_migrated" : "none",
      targetScope,
      migratedCount: 0,
    };
  }

  const memoryRootDir = path.join(params.baseDataDir ?? getBitterDataDir(), "memory");
  const registry = readLegacyOwnershipRegistry(memoryRootDir);
  const recorded = registry[`sqlite:${legacySlug}`];
  const ambiguous = findAmbiguousSqliteCandidates(
    db,
    rawKey,
    legacySlug,
    targetScope,
    params.knownWorkspaceKeys
  );
  const explicitOwnerMatch = params.chosenOwnerKey?.trim() === rawKey;
  if ((recorded?.status === "needs_owner" || Boolean(ambiguous)) && !explicitOwnerMatch) {
    const candidates = ambiguous ?? Array.from(new Set([...(recorded?.candidates ?? []), rawKey]));
    const firstRow = legacyRows[0] as { title?: unknown; content?: unknown } | undefined;
    const preview = firstRow ? `${String(firstRow.title ?? "")}: ${String(firstRow.content ?? "")}`.trim() : undefined;
    recordAmbiguousLegacyOwnership(memoryRootDir, {
      kind: "sqlite",
      legacySlug,
      candidates,
      preview,
    });
    return {
      status: "ambiguous",
      targetScope,
      migratedCount: 0,
      candidates,
    };
  }

  const backupsDir = path.join(memoryRootDir, "backups");
  fs.mkdirSync(backupsDir, { recursive: true });
  const backupPath = path.join(backupsDir, `sqlite-${legacySlug}.${Date.now()}.bak.json`);
  fs.writeFileSync(backupPath, JSON.stringify({ targetScope, legacyScopes, rows: legacyRows }, null, 2), "utf8");

  db.exec("BEGIN IMMEDIATE;");
  try {
    const res = db
      .prepare(`UPDATE episodic_memories SET scope = ? WHERE scope IN (${placeholders})`)
      .run(targetScope, ...legacyScopes) as { changes?: number };
    db.exec("COMMIT;");
    rebuildMemoryFtsIndex(params.baseDataDir);
    resolveLegacyOwnershipRecord(memoryRootDir, "sqlite", legacySlug, rawKey);
    return {
      status: "migrated",
      targetScope,
      migratedCount: Number(res?.changes ?? legacyRows.length),
      backupPath,
    };
  } catch (err) {
    try { db.exec("ROLLBACK;"); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Lists legacy inferred global entries that may have been saved globally before
 * project-scoped correction isolation, so users can inspect or re-scope them.
 */
export function listReviewableLegacyGlobalMemories(
  options?: { baseDataDir?: string; nowMs?: number; limit?: number }
): EpisodicMemoryRecord[] {
  const db = openMemoryIndexDb(options?.baseDataDir);
  if (!db) return [];
  const now = options?.nowMs ?? Date.now();
  const limit = Math.min(Math.max(options?.limit ?? 100, 1), 250);
  try {
    return db
      .prepare(
        `SELECT * FROM episodic_memories
         WHERE scope = 'global'
           AND status = 'active'
           AND source_kind = 'inferred'
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY last_used_at DESC, id DESC
         LIMIT ?`
      )
      .all(now, limit)
      .map(mapEpisodicRow);
  } catch {
    return [];
  }
}
