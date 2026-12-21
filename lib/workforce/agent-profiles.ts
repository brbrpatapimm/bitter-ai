import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { getBitterDataDir } from "@/lib/mcp-store";
import { canonicalWorkspaceEpisodicScope } from "@/lib/memory/workspace-identity";
import { redactSecrets } from "@/lib/secret-mask";
import type { SubagentPreset } from "@/lib/subagents/types";
import {
  resolveChildPermissions,
  type DelegationRole,
  type EffectiveChildPermissions,
  type ParentDelegationPolicy,
} from "@/lib/subagents/delegation";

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

export type AgentProfileState = "active" | "archived" | "deleted";
export type AgentMemoryKind = "project_rule" | "confirmed_preference" | "inferred_note" | "file_fact";
export type AgentMemorySource = "manual" | "auto_learning" | "summary";

export interface AgentProfileRecord {
  agentId: string;
  ownerId: string;
  workspaceKey: string;
  workspaceRoot: string;
  displayName: string;
  preset: SubagentPreset;
  personaVersion: number;
  state: AgentProfileState;
  policyRef: string;
  revision: number;
  autoMemoryEnabled: boolean;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface AgentMemoryRecord {
  memoryId: string;
  agentId: string;
  ownerId: string;
  workspaceKey: string;
  kind: AgentMemoryKind;
  source: AgentMemorySource;
  topicKey: string;
  content: string;
  filePath: string | null;
  fileHash: string | null;
  supersededBy: string | null;
  confirmed: boolean;
  revision: number;
  createdAt: number;
  updatedAt: number;
}

export interface AgentChatTurnRecord {
  turnId: string;
  agentId: string;
  ownerId: string;
  workspaceKey: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
}

export interface AgentContextBundle {
  profile: AgentProfileRecord;
  effectivePermissions: EffectiveChildPermissions;
  orderedBlocks: Array<{
    tier:
      | "product_policy"
      | "active_user_instruction"
      | "project_rule"
      | "confirmed_preference"
      | "older_note_needs_review";
    content: string;
    memoryId?: string;
    source?: AgentMemorySource;
  }>;
  staleInvalidatedMemoryIds: string[];
  promptText: string;
}

const VALID_PRESETS = new Set<SubagentPreset>([
  "researcher",
  "coder",
  "reviewer",
  "planner",
  "verifier",
  "custom",
]);

const gWfDb = globalThis as unknown as {
  __bitterWorkforceDbs?: Map<string, SqliteDatabaseLike>;
};
if (!gWfDb.__bitterWorkforceDbs) {
  gWfDb.__bitterWorkforceDbs = new Map();
}

let cachedSqlite: SqliteModuleLike | null | undefined;

function loadSqlite(): SqliteModuleLike | null {
  if (cachedSqlite !== undefined) return cachedSqlite;
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
      .getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (mod && typeof mod.DatabaseSync === "function") {
        cachedSqlite = mod;
        return mod;
      }
    }
  } catch {
    // Fallback
  }
  try {
    const req = createRequire(import.meta.url);
    const mod = req(["node", "sqlite"].join(":")) as SqliteModuleLike;
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedSqlite = mod;
      return mod;
    }
  } catch {
    // Unavailable
  }
  cachedSqlite = null;
  return null;
}

export function getWorkforceDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "workforce");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "workforce.db");
}

export function computeCanonicalWorkspaceKey(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  const hash = crypto
    .createHash("sha256")
    .update(process.platform === "win32" ? resolved.toLowerCase() : resolved)
    .digest("hex")
    .slice(0, 16);
  return `${canonicalWorkspaceEpisodicScope(path.basename(resolved))}:${hash}`;
}

export function openWorkforceDb(baseDataDir?: string): SqliteDatabaseLike {
  const sqlite = loadSqlite();
  if (!sqlite) {
    throw new Error("SQLite workforce store unavailable in this runtime.");
  }
  const dbPath = getWorkforceDbPath(baseDataDir);
  const pool = gWfDb.__bitterWorkforceDbs!;
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 2500;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS workforce_schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_profiles (
      agent_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      display_name TEXT NOT NULL,
      preset TEXT NOT NULL,
      persona_version INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'active',
      policy_ref TEXT NOT NULL DEFAULT 'default',
      revision INTEGER NOT NULL DEFAULT 1,
      auto_memory_enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      archived_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_agent_profiles_scope
      ON agent_profiles(owner_id, workspace_key, state, updated_at DESC);

    CREATE TABLE IF NOT EXISTS agent_memories (
      memory_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      topic_key TEXT NOT NULL,
      content TEXT NOT NULL,
      file_path TEXT,
      file_hash TEXT,
      superseded_by TEXT,
      confirmed INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_memories_scope
      ON agent_memories(owner_id, workspace_key, agent_id, superseded_by, updated_at DESC);

    CREATE TABLE IF NOT EXISTS agent_chat_turns (
      turn_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_chat_turns_scope
      ON agent_chat_turns(owner_id, workspace_key, agent_id, created_at ASC);
  `);

  db.prepare(
    "INSERT OR IGNORE INTO workforce_schema_migrations (version, applied_at) VALUES (1, ?)"
  ).run(Date.now());

  pool.set(dbPath, db);
  return db;
}

export function closeWorkforceDb(baseDataDir?: string): void {
  const pool = gWfDb.__bitterWorkforceDbs;
  if (!pool) return;
  if (!baseDataDir) {
    for (const [key, db] of pool.entries()) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // ignore
      }
      try {
        db.close();
      } catch {
        // ignore
      }
      pool.delete(key);
    }
    return;
  }
  const dbPath = getWorkforceDbPath(baseDataDir);
  const existing = pool.get(dbPath);
  if (!existing) return;
  try {
    existing.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // ignore
  }
  try {
    existing.close();
  } catch {
    // ignore
  }
  pool.delete(dbPath);
}

function mapProfileRow(row: Record<string, unknown>): AgentProfileRecord {
  return {
    agentId: String(row.agent_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    workspaceRoot: String(row.workspace_root ?? ""),
    displayName: String(row.display_name ?? ""),
    preset: String(row.preset ?? "researcher") as SubagentPreset,
    personaVersion: Number(row.persona_version ?? 1),
    state: String(row.state ?? "active") as AgentProfileState,
    policyRef: String(row.policy_ref ?? "default"),
    revision: Number(row.revision ?? 1),
    autoMemoryEnabled: Number(row.auto_memory_enabled ?? 1) === 1,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    archivedAt:
      row.archived_at !== null && row.archived_at !== undefined ? Number(row.archived_at) : null,
  };
}

function mapMemoryRow(row: Record<string, unknown>): AgentMemoryRecord {
  return {
    memoryId: String(row.memory_id ?? ""),
    agentId: String(row.agent_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    kind: String(row.kind ?? "confirmed_preference") as AgentMemoryKind,
    source: String(row.source ?? "manual") as AgentMemorySource,
    topicKey: String(row.topic_key ?? ""),
    content: String(row.content ?? ""),
    filePath: row.file_path ? String(row.file_path) : null,
    fileHash: row.file_hash ? String(row.file_hash) : null,
    supersededBy: row.superseded_by ? String(row.superseded_by) : null,
    confirmed: Number(row.confirmed ?? 0) === 1,
    revision: Number(row.revision ?? 1),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function presetToDelegationRole(preset: SubagentPreset): DelegationRole {
  if (preset === "reviewer") return "reviewer";
  if (preset === "verifier") return "verifier";
  if (preset === "coder") return "implementer";
  return "explorer";
}

function computeFileHashIfExists(workspaceRoot: string, relPath: string): string | null {
  try {
    const abs = path.resolve(workspaceRoot, relPath);
    const rel = path.relative(path.resolve(workspaceRoot), abs);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
    if (!fs.existsSync(abs)) return null;
    return crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
  } catch {
    return null;
  }
}

export function createAgentProfile(params: {
  ownerId: string;
  workspaceRoot: string;
  displayName: string;
  preset: SubagentPreset;
  policyRef?: string;
  autoMemoryEnabled?: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): AgentProfileRecord {
  const preset = VALID_PRESETS.has(params.preset) ? params.preset : "researcher";
  const db = openWorkforceDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const workspaceRoot = path.resolve(params.workspaceRoot);
  const workspaceKey = computeCanonicalWorkspaceKey(workspaceRoot);
  const agentId = `ag_${crypto.randomBytes(6).toString("hex")}`;

  db.prepare(
    `INSERT INTO agent_profiles
     (agent_id, owner_id, workspace_key, workspace_root, display_name, preset, persona_version, state, policy_ref, revision, auto_memory_enabled, created_at, updated_at, archived_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, 1, ?, ?, ?, NULL)`
  ).run(
    agentId,
    params.ownerId.trim(),
    workspaceKey,
    workspaceRoot,
    params.displayName.trim().slice(0, 80) || "Agent",
    preset,
    (params.policyRef || "default").trim(),
    params.autoMemoryEnabled === false ? 0 : 1,
    now,
    now
  );

  return getAgentProfile({
    agentId,
    ownerId: params.ownerId,
    workspaceRoot,
    baseDataDir: params.baseDataDir,
  })!;
}

export function getAgentProfile(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): AgentProfileRecord | null {
  const db = openWorkforceDb(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const row = db
    .prepare(
      "SELECT * FROM agent_profiles WHERE agent_id = ? AND owner_id = ? AND workspace_key = ? AND state != 'deleted'"
    )
    .get(params.agentId, params.ownerId.trim(), workspaceKey);
  return row ? mapProfileRow(row) : null;
}

export function listAgentProfiles(params: {
  ownerId: string;
  workspaceRoot: string;
  includeArchived?: boolean;
  baseDataDir?: string;
}): AgentProfileRecord[] {
  const db = openWorkforceDb(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const sql = params.includeArchived
    ? "SELECT * FROM agent_profiles WHERE owner_id = ? AND workspace_key = ? AND state != 'deleted' ORDER BY updated_at DESC"
    : "SELECT * FROM agent_profiles WHERE owner_id = ? AND workspace_key = ? AND state = 'active' ORDER BY updated_at DESC";
  return db.prepare(sql).all(params.ownerId.trim(), workspaceKey).map(mapProfileRow);
}

export function updateAgentProfile(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  expectedRevision?: number;
  patch: Partial<{
    displayName: string;
    preset: SubagentPreset;
    policyRef: string;
    autoMemoryEnabled: boolean;
  }>;
  nowMs?: number;
  baseDataDir?: string;
}):
  | { ok: true; profile: AgentProfileRecord }
  | { ok: false; status: 404 | 409; error: string; current?: AgentProfileRecord } {
  const current = getAgentProfile(params);
  if (!current) {
    return { ok: false, status: 404, error: "Agent profile not found in this workspace scope." };
  }
  if (typeof params.expectedRevision === "number" && current.revision !== params.expectedRevision) {
    return {
      ok: false,
      status: 409,
      error: `Revision conflict: expected ${params.expectedRevision}, current is ${current.revision}. Reload profile.`,
      current,
    };
  }
  const db = openWorkforceDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const nextPreset =
    params.patch.preset && VALID_PRESETS.has(params.patch.preset)
      ? params.patch.preset
      : current.preset;
  const nextPersonaVersion =
    nextPreset !== current.preset ? current.personaVersion + 1 : current.personaVersion;

  db.prepare(
    `UPDATE agent_profiles
     SET display_name = ?,
         preset = ?,
         persona_version = ?,
         policy_ref = ?,
         auto_memory_enabled = ?,
         revision = revision + 1,
         updated_at = ?
     WHERE agent_id = ? AND owner_id = ? AND workspace_key = ? AND revision = ?`
  ).run(
    params.patch.displayName?.trim().slice(0, 80) || current.displayName,
    nextPreset,
    nextPersonaVersion,
    params.patch.policyRef?.trim() || current.policyRef,
    typeof params.patch.autoMemoryEnabled === "boolean"
      ? params.patch.autoMemoryEnabled
        ? 1
        : 0
      : current.autoMemoryEnabled
        ? 1
        : 0,
    now,
    current.agentId,
    current.ownerId,
    current.workspaceKey,
    current.revision
  );

  const updated = getAgentProfile(params)!;
  return { ok: true, profile: updated };
}

export function archiveAgentProfile(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): AgentProfileRecord | null {
  const current = getAgentProfile(params);
  if (!current) return null;
  const db = openWorkforceDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.prepare(
    `UPDATE agent_profiles
     SET state = 'archived', archived_at = ?, revision = revision + 1, updated_at = ?
     WHERE agent_id = ? AND owner_id = ? AND workspace_key = ?`
  ).run(now, now, current.agentId, current.ownerId, current.workspaceKey);
  return getAgentProfile(params);
}

export function restoreAgentProfile(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): AgentProfileRecord | null {
  const current = getAgentProfile(params);
  if (!current) return null;
  const db = openWorkforceDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.prepare(
    `UPDATE agent_profiles
     SET state = 'active', archived_at = NULL, revision = revision + 1, updated_at = ?
     WHERE agent_id = ? AND owner_id = ? AND workspace_key = ?`
  ).run(now, current.agentId, current.ownerId, current.workspaceKey);
  return getAgentProfile(params);
}

export function deleteAgentProfile(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): boolean {
  const current = getAgentProfile(params);
  if (!current) return false;
  const db = openWorkforceDb(params.baseDataDir);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "DELETE FROM agent_memories WHERE agent_id = ? AND owner_id = ? AND workspace_key = ?"
    ).run(current.agentId, current.ownerId, current.workspaceKey);
    db.prepare(
      "DELETE FROM agent_chat_turns WHERE agent_id = ? AND owner_id = ? AND workspace_key = ?"
    ).run(current.agentId, current.ownerId, current.workspaceKey);
    db.prepare(
      "UPDATE agent_profiles SET state = 'deleted', updated_at = ? WHERE agent_id = ? AND owner_id = ? AND workspace_key = ?"
    ).run(Date.now(), current.agentId, current.ownerId, current.workspaceKey);
    db.exec("COMMIT");
    return true;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Saves an agent-scoped memory record.
 * - Blocks automatic writes (`auto_learning` / `summary`) when `autoMemoryEnabled === false`.
 * - Supersedes older entries with the same `topicKey` so newer corrections always win.
 * - Redacts secrets before persisting.
 */
export function saveAgentMemory(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  kind: AgentMemoryKind;
  source: AgentMemorySource;
  topicKey: string;
  content: string;
  filePath?: string | null;
  confirmed?: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; memory: AgentMemoryRecord } | { ok: false; reason: string } {
  const profile = getAgentProfile(params);
  if (!profile) {
    return { ok: false, reason: "Agent profile not found in this workspace scope." };
  }
  if (profile.state !== "active") {
    return { ok: false, reason: `Cannot write memory to ${profile.state} agent profile.` };
  }
  if (!profile.autoMemoryEnabled && params.source !== "manual") {
    return {
      ok: false,
      reason: "Auto-memory is disabled for this agent; automatic learning/summary writes are blocked.",
    };
  }

  const db = openWorkforceDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const memoryId = `amem_${crypto.randomBytes(6).toString("hex")}`;
  const cleanTopic = params.topicKey.trim().toLowerCase().slice(0, 80) || "general";
  const redactedContent = redactSecrets(params.content.trim()).slice(0, 2000);
  const fileHash = params.filePath
    ? computeFileHashIfExists(profile.workspaceRoot, params.filePath)
    : null;

  db.exec("BEGIN IMMEDIATE");
  try {
    // Supersede previous active memories for this topic so newer corrections defeat older summaries
    db.prepare(
      `UPDATE agent_memories
       SET superseded_by = ?, updated_at = ?
       WHERE agent_id = ? AND owner_id = ? AND workspace_key = ? AND topic_key = ? AND superseded_by IS NULL`
    ).run(memoryId, now, profile.agentId, profile.ownerId, profile.workspaceKey, cleanTopic);

    db.prepare(
      `INSERT INTO agent_memories
       (memory_id, agent_id, owner_id, workspace_key, kind, source, topic_key, content, file_path, file_hash, superseded_by, confirmed, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1, ?, ?)`
    ).run(
      memoryId,
      profile.agentId,
      profile.ownerId,
      profile.workspaceKey,
      params.kind,
      params.source,
      cleanTopic,
      redactedContent,
      params.filePath ?? null,
      fileHash,
      params.confirmed || params.source === "manual" ? 1 : 0,
      now,
      now
    );
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }

  const row = db.prepare("SELECT * FROM agent_memories WHERE memory_id = ?").get(memoryId)!;
  return { ok: true, memory: mapMemoryRow(row) };
}

export function listAgentMemories(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  includeSuperseded?: boolean;
  baseDataDir?: string;
}): AgentMemoryRecord[] {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  const sql = params.includeSuperseded
    ? "SELECT * FROM agent_memories WHERE agent_id = ? AND owner_id = ? AND workspace_key = ? ORDER BY updated_at DESC"
    : "SELECT * FROM agent_memories WHERE agent_id = ? AND owner_id = ? AND workspace_key = ? AND superseded_by IS NULL ORDER BY updated_at DESC";
  return db
    .prepare(sql)
    .all(params.agentId, params.ownerId.trim(), workspaceKey)
    .map(mapMemoryRow);
}

/** Corrects an existing scoped memory by creating a newer confirmed version that supersedes it. */
export function correctAgentMemory(params: {
  memoryId: string;
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  newContent: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; memory: AgentMemoryRecord } | { ok: false; reason: string } {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  const existing = db
    .prepare(
      "SELECT * FROM agent_memories WHERE memory_id = ? AND agent_id = ? AND owner_id = ? AND workspace_key = ? AND superseded_by IS NULL"
    )
    .get(params.memoryId, params.agentId, params.ownerId.trim(), workspaceKey);
  if (!existing) {
    return { ok: false, reason: "Memory record not found in this workspace scope." };
  }
  const prev = mapMemoryRow(existing);
  return saveAgentMemory({
    agentId: prev.agentId,
    ownerId: prev.ownerId,
    workspaceRoot: params.workspaceRoot,
    kind: prev.kind,
    source: "manual",
    topicKey: prev.topicKey,
    content: params.newContent,
    filePath: prev.filePath,
    confirmed: true,
    nowMs: params.nowMs,
    baseDataDir: params.baseDataDir,
  });
}

/** Deletes a single scoped agent memory immediately. */
export function deleteAgentMemory(params: {
  memoryId: string;
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): boolean {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  const res = db
    .prepare(
      "DELETE FROM agent_memories WHERE memory_id = ? AND agent_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .run(params.memoryId, params.agentId, params.ownerId.trim(), workspaceKey);
  return Number(res.changes ?? 0) > 0;
}

export function appendAgentChatTurn(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  role: "user" | "assistant";
  content: string;
  nowMs?: number;
  baseDataDir?: string;
}): AgentChatTurnRecord {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const turnId = `aturn_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    `INSERT INTO agent_chat_turns (turn_id, agent_id, owner_id, workspace_key, role, content, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(turnId, params.agentId, params.ownerId.trim(), workspaceKey, params.role, params.content, now);
  return {
    turnId,
    agentId: params.agentId,
    ownerId: params.ownerId.trim(),
    workspaceKey,
    role: params.role,
    content: params.content,
    createdAt: now,
  };
}

export function listAgentChatTurns(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): AgentChatTurnRecord[] {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  return db
    .prepare(
      "SELECT * FROM agent_chat_turns WHERE agent_id = ? AND owner_id = ? AND workspace_key = ? ORDER BY created_at ASC"
    )
    .all(params.agentId, params.ownerId.trim(), workspaceKey)
    .map((r) => ({
      turnId: String(r.turn_id ?? ""),
      agentId: String(r.agent_id ?? ""),
      ownerId: String(r.owner_id ?? ""),
      workspaceKey: String(r.workspace_key ?? ""),
      role: String(r.role ?? "user") as "user" | "assistant",
      content: String(r.content ?? ""),
      createdAt: Number(r.created_at ?? 0),
    }));
}

/** Clears chat conversation turns ONLY — confirmed manual preferences remain intact. */
export function resetAgentChatSession(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): number {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  const res = db
    .prepare(
      "DELETE FROM agent_chat_turns WHERE agent_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .run(params.agentId, params.ownerId.trim(), workspaceKey);
  return Number(res.changes ?? 0);
}

/** Wipes agent-scoped memories for ONE (owner, workspace, agent) without touching other projects. */
export function wipeAgentMemories(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): number {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  const res = db
    .prepare(
      "DELETE FROM agent_memories WHERE agent_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .run(params.agentId, params.ownerId.trim(), workspaceKey);
  return Number(res.changes ?? 0);
}

/**
 * Re-loads profile, role, live permissions, Plan Mode, and workspace-verified memories
 * on every spawn or resume. Rejects archived/deleted/foreign profiles and invalidates
 * file-based memories when disk hashes drift.
 */
export function resolveAgentSpawnContext(params: {
  agentId: string;
  ownerId: string;
  workspaceRoot: string;
  activeUserInstruction: string;
  parentPolicy: ParentDelegationPolicy;
  requestedTargets?: string[];
  promptBudgetChars?: number;
  baseDataDir?: string;
}): { ok: true; bundle: AgentContextBundle } | { ok: false; error: string } {
  const profile = getAgentProfile(params);
  if (!profile) {
    return { ok: false, error: "Agent profile not found in this workspace scope." };
  }
  if (profile.state !== "active") {
    return {
      ok: false,
      error: `Dispatch rejected: agent "${profile.displayName}" is ${profile.state}.`,
    };
  }

  const effectivePermissions = resolveChildPermissions({
    role: presetToDelegationRole(profile.preset),
    parent: params.parentPolicy,
    requestedTargets: params.requestedTargets,
  });

  const activeMemories = listAgentMemories({
    agentId: profile.agentId,
    ownerId: profile.ownerId,
    workspaceRoot: profile.workspaceRoot,
    includeSuperseded: false,
    baseDataDir: params.baseDataDir,
  });

  const db = openWorkforceDb(params.baseDataDir);
  const staleInvalidatedMemoryIds: string[] = [];
  const validMemories: AgentMemoryRecord[] = [];

  for (const mem of activeMemories) {
    if (mem.kind === "file_fact" && mem.filePath && mem.fileHash) {
      const liveHash = computeFileHashIfExists(profile.workspaceRoot, mem.filePath);
      if (!liveHash || liveHash !== mem.fileHash) {
        staleInvalidatedMemoryIds.push(mem.memoryId);
        db.prepare(
          "UPDATE agent_memories SET superseded_by = 'stale_file_hash', updated_at = ? WHERE memory_id = ?"
        ).run(Date.now(), mem.memoryId);
        continue;
      }
    }
    validMemories.push(mem);
  }

  const orderedBlocks: AgentContextBundle["orderedBlocks"] = [
    {
      tier: "product_policy",
      content: `Role=${profile.preset} (v${profile.personaVersion}) | canWrite=${effectivePermissions.canWrite} | canVerify=${effectivePermissions.canVerify} | canRunShell=${effectivePermissions.canRunShell} | planLocked=${Boolean(params.parentPolicy.isPlanOnly)}`,
    },
    {
      tier: "active_user_instruction",
      content: params.activeUserInstruction.trim(),
    },
    ...validMemories
      .filter((m) => m.kind === "project_rule")
      .map((m) => ({
        tier: "project_rule" as const,
        content: m.content,
        memoryId: m.memoryId,
        source: m.source,
      })),
    ...validMemories
      .filter((m) => m.kind === "confirmed_preference" && m.confirmed)
      .map((m) => ({
        tier: "confirmed_preference" as const,
        content: m.content,
        memoryId: m.memoryId,
        source: m.source,
      })),
    ...validMemories
      .filter((m) => m.kind === "inferred_note" || (m.kind === "file_fact" && !m.confirmed))
      .map((m) => ({
        tier: "older_note_needs_review" as const,
        content: `[needs_review] ${m.content}`,
        memoryId: m.memoryId,
        source: m.source,
      })),
  ];

  const budget = Math.max(256, params.promptBudgetChars ?? 16_000);
  const fittedBlocks: AgentContextBundle["orderedBlocks"] = [];
  let usedChars = 0;
  for (const block of orderedBlocks) {
    const line = `[${block.tier}] ${block.content}`;
    const mandatory =
      block.tier === "product_policy" || block.tier === "active_user_instruction";
    if (!mandatory && usedChars + line.length + 1 > budget) {
      continue;
    }
    fittedBlocks.push(block);
    usedChars += line.length + 1;
  }

  const promptText = fittedBlocks.map((b) => `[${b.tier}] ${b.content}`).join("\n");

  return {
    ok: true,
    bundle: {
      profile,
      effectivePermissions,
      orderedBlocks: fittedBlocks,
      staleInvalidatedMemoryIds,
      promptText,
    },
  };
}

export function exportScopedAgentData(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): {
  workspaceKey: string;
  profiles: AgentProfileRecord[];
  memories: AgentMemoryRecord[];
} {
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const db = openWorkforceDb(params.baseDataDir);
  const profiles = listAgentProfiles({
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    includeArchived: true,
    baseDataDir: params.baseDataDir,
  });
  const memories = db
    .prepare(
      "SELECT * FROM agent_memories WHERE owner_id = ? AND workspace_key = ? AND superseded_by IS NULL ORDER BY updated_at DESC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapMemoryRow);

  return { workspaceKey, profiles, memories };
}
