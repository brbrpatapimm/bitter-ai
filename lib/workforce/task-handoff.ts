import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";

export type HandoffOfferStatus = "pending" | "accepted" | "declined" | "expired" | "cancelled";

export interface HandoffArtifactLink {
  artifactId: string;
  label: string;
  locatorPath?: string | null;
  expectedSha256: string;
}

export interface TaskAssignmentRecord {
  taskId: string;
  ownerId: string;
  workspaceKey: string;
  assigneeAgentId: string;
  revision: number;
  generation: number;
  planRevision: number;
  writeFrozen: boolean;
  stoppedAt: number | null;
  handoffCount: number;
  dependsOn: string[];
  updatedAt: number;
}

export interface TaskHandoffOfferRecord {
  offerId: string;
  taskId: string;
  ownerId: string;
  workspaceKey: string;
  fromAgentId: string;
  toAgentId: string;
  sourceRevision: number;
  sourceGeneration: number;
  planRevision: number;
  status: HandoffOfferStatus;
  goal: string;
  acceptanceCriteria: string;
  unappliedChanges: string[];
  artifactLinks: HandoffArtifactLink[];
  remainingBudgetUsd: number | null;
  expiresAt: number;
  reason: string | null;
  createdAt: number;
  resolvedAt: number | null;
}

export const DEFAULT_MAX_HANDOFFS = 4;

function ensureHandoffSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_assignments (
      task_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      assignee_agent_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      generation INTEGER NOT NULL DEFAULT 1,
      plan_revision INTEGER NOT NULL DEFAULT 1,
      write_frozen INTEGER NOT NULL DEFAULT 0,
      stopped_at INTEGER,
      handoff_count INTEGER NOT NULL DEFAULT 0,
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, task_id)
    );
    CREATE INDEX IF NOT EXISTS idx_task_assignments_scope
      ON task_assignments(owner_id, workspace_key, assignee_agent_id);

    CREATE TABLE IF NOT EXISTS task_handoff_offers (
      offer_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      from_agent_id TEXT NOT NULL,
      to_agent_id TEXT NOT NULL,
      source_revision INTEGER NOT NULL,
      source_generation INTEGER NOT NULL,
      plan_revision INTEGER NOT NULL,
      status TEXT NOT NULL,
      goal TEXT NOT NULL,
      acceptance_criteria TEXT NOT NULL,
      unapplied_changes_json TEXT NOT NULL,
      artifact_links_json TEXT NOT NULL,
      remaining_budget_usd REAL,
      expires_at INTEGER NOT NULL,
      reason TEXT,
      created_at INTEGER NOT NULL,
      resolved_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_handoff_offers_task
      ON task_handoff_offers(task_id, status, created_at DESC);
  `);
  const assignDef = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'task_assignments'")
    .get();
  if (assignDef && String(assignDef.sql ?? "").includes("task_id TEXT PRIMARY KEY")) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE task_assignments RENAME TO task_assignments_v1;
      CREATE TABLE task_assignments (
        task_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        assignee_agent_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        generation INTEGER NOT NULL DEFAULT 1,
        plan_revision INTEGER NOT NULL DEFAULT 1,
        write_frozen INTEGER NOT NULL DEFAULT 0,
        stopped_at INTEGER,
        handoff_count INTEGER NOT NULL DEFAULT 0,
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, workspace_key, task_id)
      );
      INSERT INTO task_assignments SELECT * FROM task_assignments_v1;
      DROP TABLE task_assignments_v1;
      COMMIT;
    `);
  }
  return db;
}

function mapAssignment(row: Record<string, unknown>): TaskAssignmentRecord {
  return {
    taskId: String(row.task_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    assigneeAgentId: String(row.assignee_agent_id ?? ""),
    revision: Number(row.revision ?? 1),
    generation: Number(row.generation ?? 1),
    planRevision: Number(row.plan_revision ?? 1),
    writeFrozen: Number(row.write_frozen ?? 0) === 1,
    stoppedAt:
      row.stopped_at !== null && row.stopped_at !== undefined ? Number(row.stopped_at) : null,
    handoffCount: Number(row.handoff_count ?? 0),
    dependsOn: JSON.parse(String(row.depends_on_json ?? "[]")) as string[],
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function mapOffer(row: Record<string, unknown>): TaskHandoffOfferRecord {
  return {
    offerId: String(row.offer_id ?? ""),
    taskId: String(row.task_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    fromAgentId: String(row.from_agent_id ?? ""),
    toAgentId: String(row.to_agent_id ?? ""),
    sourceRevision: Number(row.source_revision ?? 1),
    sourceGeneration: Number(row.source_generation ?? 1),
    planRevision: Number(row.plan_revision ?? 1),
    status: String(row.status ?? "pending") as HandoffOfferStatus,
    goal: String(row.goal ?? ""),
    acceptanceCriteria: String(row.acceptance_criteria ?? ""),
    unappliedChanges: JSON.parse(String(row.unapplied_changes_json ?? "[]")) as string[],
    artifactLinks: JSON.parse(String(row.artifact_links_json ?? "[]")) as HandoffArtifactLink[],
    remainingBudgetUsd:
      row.remaining_budget_usd !== null && row.remaining_budget_usd !== undefined
        ? Number(row.remaining_budget_usd)
        : null,
    expiresAt: Number(row.expires_at ?? 0),
    reason: row.reason ? String(row.reason) : null,
    createdAt: Number(row.created_at ?? 0),
    resolvedAt:
      row.resolved_at !== null && row.resolved_at !== undefined ? Number(row.resolved_at) : null,
  };
}

export function createTaskAssignment(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  assigneeAgentId: string;
  planRevision?: number;
  dependsOn?: string[];
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; assignment: TaskAssignmentRecord } | { ok: false; code: string; error: string } {
  const db = ensureHandoffSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const deps = Array.from(new Set((params.dependsOn ?? []).map((d) => d.trim()).filter(Boolean)));

  // Cycle detection before adding dependencies
  if (deps.includes(params.taskId.trim())) {
    return { ok: false, code: "dependency_cycle", error: "Task cannot depend on itself." };
  }
  const existingRows = db
    .prepare("SELECT task_id, depends_on_json FROM task_assignments WHERE owner_id = ? AND workspace_key = ?")
    .all(params.ownerId.trim(), workspaceKey);
  const graph = new Map<string, string[]>();
  for (const r of existingRows) {
    graph.set(String(r.task_id), JSON.parse(String(r.depends_on_json ?? "[]")) as string[]);
  }
  graph.set(params.taskId.trim(), deps);
  const visited = new Set<string>();
  const stack = [...deps];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === params.taskId.trim()) {
      return { ok: false, code: "dependency_cycle", error: "Circular task dependency detected." };
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const next of graph.get(cur) ?? []) stack.push(next);
  }

  db.prepare(
    `INSERT OR REPLACE INTO task_assignments
     (task_id, owner_id, workspace_key, assignee_agent_id, revision, generation, plan_revision, write_frozen, stopped_at, handoff_count, depends_on_json, updated_at)
     VALUES (?, ?, ?, ?, 1, 1, ?, 0, NULL, 0, ?, ?)`
  ).run(
    params.taskId.trim(),
    params.ownerId.trim(),
    workspaceKey,
    params.assigneeAgentId.trim(),
    params.planRevision ?? 1,
    JSON.stringify(deps),
    now
  );

  const row = db
    .prepare(
      "SELECT * FROM task_assignments WHERE owner_id = ? AND workspace_key = ? AND task_id = ?"
    )
    .get(params.ownerId.trim(), workspaceKey, params.taskId.trim())!;
  return { ok: true, assignment: mapAssignment(row) };
}

export function getTaskAssignment(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): TaskAssignmentRecord | null {
  const db = ensureHandoffSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare("SELECT * FROM task_assignments WHERE task_id = ? AND owner_id = ? AND workspace_key = ?")
    .get(params.taskId.trim(), params.ownerId.trim(), workspaceKey);
  return row ? mapAssignment(row) : null;
}

/**
 * Checks whether an agent holds the live active write fence for a task.
 * Blocks stale generation, non-owners, stopped tasks, and write-frozen owners with a pending handoff.
 */
export function assertTaskWriteOwnership(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  agentId: string;
  expectedGeneration: number;
  baseDataDir?: string;
}): { ok: true; assignment: TaskAssignmentRecord } | { ok: false; code: string; error: string } {
  const task = getTaskAssignment(params);
  if (!task) return { ok: false, code: "task_not_found", error: "Task not found." };
  if (task.stoppedAt !== null) {
    return { ok: false, code: "task_stopped", error: "Task stopped by parent; writes blocked." };
  }
  if (task.assigneeAgentId !== params.agentId.trim()) {
    return {
      ok: false,
      code: "not_active_owner",
      error: `Agent "${params.agentId}" is not the active owner (current: "${task.assigneeAgentId}").`,
    };
  }
  if (task.generation !== params.expectedGeneration) {
    return {
      ok: false,
      code: "stale_generation_fenced",
      error: `Stale generation ${params.expectedGeneration} rejected (active generation ${task.generation}).`,
    };
  }
  if (task.writeFrozen) {
    return {
      ok: false,
      code: "owner_write_frozen_pending_handoff",
      error: "Owner writes are frozen while a handoff offer is pending.",
    };
  }
  return { ok: true, assignment: task };
}

/**
 * Offers atomic ownership transfer from current owner to target recipient.
 * Freezes old owner writes while pending; never transfers one-time grants or private worktree creds.
 */
export function offerTaskHandoff(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  fromAgentId: string;
  toAgentId: string;
  goal: string;
  acceptanceCriteria: string;
  unappliedChanges?: string[];
  artifactLinks?: HandoffArtifactLink[];
  remainingBudgetUsd?: number | null;
  ttlMs?: number;
  maxHandoffs?: number;
  nowMs?: number;
  baseDataDir?: string;
}):
  | {
      ok: true;
      offer: TaskHandoffOfferRecord;
      transferredGrants: [];
      transferredPrivateWorktree: false;
      autoMergeAllowed: false;
    }
  | { ok: false; code: string; error: string } {
  const task = getTaskAssignment(params);
  if (!task) return { ok: false, code: "task_not_found", error: "Task not found." };
  if (task.stoppedAt !== null) {
    return { ok: false, code: "task_stopped", error: "Task is stopped; cannot offer handoff." };
  }
  if (task.assigneeAgentId !== params.fromAgentId.trim()) {
    return { ok: false, code: "not_active_owner", error: "Only the active owner can offer handoff." };
  }
  const maxH = params.maxHandoffs ?? DEFAULT_MAX_HANDOFFS;
  if (task.handoffCount >= maxH) {
    return {
      ok: false,
      code: "max_handoffs_reached",
      error: `Max handoff limit (${maxH}) reached; return task to parent coordinator.`,
    };
  }

  const db = ensureHandoffSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const offerId = `hoff_${crypto.randomBytes(6).toString("hex")}`;
  const expiresAt = now + Math.max(1_000, params.ttlMs ?? 5 * 60_000);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "UPDATE task_assignments SET write_frozen = 1, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND task_id = ? AND generation = ?"
    ).run(now, task.ownerId, task.workspaceKey, task.taskId, task.generation);

    db.prepare(
      `INSERT INTO task_handoff_offers
       (offer_id, task_id, owner_id, workspace_key, from_agent_id, to_agent_id, source_revision, source_generation, plan_revision, status, goal, acceptance_criteria, unapplied_changes_json, artifact_links_json, remaining_budget_usd, expires_at, reason, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`
    ).run(
      offerId,
      task.taskId,
      task.ownerId,
      task.workspaceKey,
      task.assigneeAgentId,
      params.toAgentId.trim(),
      task.revision,
      task.generation,
      task.planRevision,
      redactSecrets(params.goal).slice(0, 500),
      redactSecrets(params.acceptanceCriteria).slice(0, 500),
      JSON.stringify(params.unappliedChanges ?? []),
      JSON.stringify(params.artifactLinks ?? []),
      params.remainingBudgetUsd ?? null,
      expiresAt,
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

  const row = db.prepare("SELECT * FROM task_handoff_offers WHERE offer_id = ?").get(offerId)!;
  return {
    ok: true,
    offer: mapOffer(row),
    transferredGrants: [],
    transferredPrivateWorktree: false,
    autoMergeAllowed: false,
  };
}

/**
 * Accepts a pending handoff inside ONE conditional SQLite transaction keyed on
 * `(task_id, assignee, revision, generation, plan_revision)`.
 * Only ONE concurrent acceptor can win; losing acceptors receive HTTP 409 conflict.
 */
export function acceptTaskHandoff(params: {
  offerId: string;
  ownerId: string;
  workspaceRoot: string;
  acceptingAgentId: string;
  expectedRevision: number;
  nowMs?: number;
  baseDataDir?: string;
}):
  | { ok: true; assignment: TaskAssignmentRecord; offer: TaskHandoffOfferRecord; autoMergeAllowed: false }
  | { ok: false; status: number; code: string; error: string } {
  const db = ensureHandoffSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();

  db.exec("BEGIN IMMEDIATE");
  try {
    const offerRow = db
      .prepare(
        "SELECT * FROM task_handoff_offers WHERE offer_id = ? AND owner_id = ? AND workspace_key = ?"
      )
      .get(params.offerId, params.ownerId.trim(), workspaceKey);
    if (!offerRow) {
      db.exec("ROLLBACK");
      return { ok: false, status: 404, code: "offer_not_found", error: "Handoff offer not found." };
    }
    const offer = mapOffer(offerRow);
    if (offer.status !== "pending") {
      db.exec("ROLLBACK");
      return {
        ok: false,
        status: 409,
        code: "offer_not_pending",
        error: `Handoff offer is already ${offer.status}.`,
      };
    }
    if (offer.toAgentId !== params.acceptingAgentId.trim()) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        status: 403,
        code: "recipient_mismatch",
        error: "Offer is addressed to a different recipient.",
      };
    }
    if (now > offer.expiresAt) {
      db.prepare(
        "UPDATE task_handoff_offers SET status = 'expired', reason = 'offer_expired', resolved_at = ? WHERE offer_id = ?"
      ).run(now, offer.offerId);
      db.prepare(
        "UPDATE task_assignments SET write_frozen = 0, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND task_id = ? AND assignee_agent_id = ? AND generation = ?"
      ).run(now, offer.ownerId, offer.workspaceKey, offer.taskId, offer.fromAgentId, offer.sourceGeneration);
      db.exec("COMMIT");
      return { ok: false, status: 409, code: "offer_expired", error: "Handoff offer expired." };
    }

    const taskRow = db
      .prepare(
        "SELECT * FROM task_assignments WHERE owner_id = ? AND workspace_key = ? AND task_id = ?"
      )
      .get(offer.ownerId, offer.workspaceKey, offer.taskId);
    if (!taskRow) {
      db.exec("ROLLBACK");
      return { ok: false, status: 404, code: "task_not_found", error: "Task not found." };
    }
    const task = mapAssignment(taskRow);
    if (task.stoppedAt !== null) {
      db.prepare(
        "UPDATE task_handoff_offers SET status = 'cancelled', reason = 'parent_stopped', resolved_at = ? WHERE offer_id = ?"
      ).run(now, offer.offerId);
      db.exec("COMMIT");
      return { ok: false, status: 409, code: "parent_stopped", error: "Task stopped by parent." };
    }
    if (task.planRevision !== offer.planRevision) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        status: 409,
        code: "plan_revision_changed",
        error: "Plan revision changed before accept.",
      };
    }

    // Conditional ownership swap: ONLY succeeds if owner, revision, and generation still match!
    const upd = db
      .prepare(
        `UPDATE task_assignments
         SET assignee_agent_id = ?,
             revision = revision + 1,
             generation = generation + 1,
             write_frozen = 0,
             handoff_count = handoff_count + 1,
             updated_at = ?
         WHERE owner_id = ?
           AND workspace_key = ?
           AND task_id = ?
           AND assignee_agent_id = ?
           AND revision = ?
           AND generation = ?
           AND stopped_at IS NULL`
      )
      .run(
        offer.toAgentId,
        now,
        offer.ownerId,
        offer.workspaceKey,
        offer.taskId,
        offer.fromAgentId,
        params.expectedRevision,
        offer.sourceGeneration
      );

    if (Number(upd.changes ?? 0) !== 1) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        status: 409,
        code: "revision_conflict",
        error: "Concurrent handoff or revision conflict: ownership already moved.",
      };
    }

    db.prepare(
      "UPDATE task_handoff_offers SET status = 'accepted', resolved_at = ? WHERE offer_id = ?"
    ).run(now, offer.offerId);

    // Cancel any sibling pending offers for the same old revision within this workspace so only 1 wins!
    db.prepare(
      `UPDATE task_handoff_offers
       SET status = 'cancelled', reason = 'superseded_by_accepted_offer', resolved_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND task_id = ? AND status = 'pending' AND offer_id != ?`
    ).run(now, offer.ownerId, offer.workspaceKey, offer.taskId, offer.offerId);

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }

  const finalOffer = mapOffer(
    db.prepare("SELECT * FROM task_handoff_offers WHERE offer_id = ?").get(params.offerId)!
  );
  const finalTask = mapAssignment(
    db
      .prepare(
        "SELECT * FROM task_assignments WHERE owner_id = ? AND workspace_key = ? AND task_id = ?"
      )
      .get(finalOffer.ownerId, finalOffer.workspaceKey, finalOffer.taskId)!
  );
  return { ok: true, assignment: finalTask, offer: finalOffer, autoMergeAllowed: false };
}

export function expirePendingHandoffs(params: {
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): { expiredOfferIds: string[] } {
  const db = ensureHandoffSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const expired = db
    .prepare(
      "SELECT * FROM task_handoff_offers WHERE owner_id = ? AND workspace_key = ? AND status = 'pending' AND expires_at < ?"
    )
    .all(params.ownerId.trim(), workspaceKey, now)
    .map(mapOffer);

  const expiredOfferIds: string[] = [];
  if (expired.length === 0) return { expiredOfferIds };

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const offer of expired) {
      db.prepare(
        "UPDATE task_handoff_offers SET status = 'expired', reason = 'recipient_offline_timeout', resolved_at = ? WHERE offer_id = ?"
      ).run(now, offer.offerId);
      // Unfreeze old owner only if still active and not stopped
      db.prepare(
        "UPDATE task_assignments SET write_frozen = 0, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND task_id = ? AND assignee_agent_id = ? AND generation = ? AND stopped_at IS NULL"
      ).run(now, offer.ownerId, offer.workspaceKey, offer.taskId, offer.fromAgentId, offer.sourceGeneration);
      expiredOfferIds.push(offer.offerId);
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
  return { expiredOfferIds };
}

export function stopTaskAndCancelHandoffs(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): { stopped: boolean; cancelledOffers: number } {
  const task = getTaskAssignment(params);
  if (!task) return { stopped: false, cancelledOffers: 0 };
  const db = ensureHandoffSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "UPDATE task_assignments SET stopped_at = ?, write_frozen = 1, generation = generation + 1, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND task_id = ?"
    ).run(now, now, task.ownerId, task.workspaceKey, task.taskId);
    const res = db
      .prepare(
        "UPDATE task_handoff_offers SET status = 'cancelled', reason = 'parent_stopped', resolved_at = ? WHERE owner_id = ? AND workspace_key = ? AND task_id = ? AND status = 'pending'"
      )
      .run(now, task.ownerId, task.workspaceKey, task.taskId);
    db.exec("COMMIT");
    return { stopped: true, cancelledOffers: Number(res.changes ?? 0) };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function verifyHandoffArtifactIntegrity(link: HandoffArtifactLink): {
  valid: boolean;
  requiresReverification: boolean;
  reason?: string;
} {
  if (!link.locatorPath) return { valid: true, requiresReverification: false };
  if (!fs.existsSync(link.locatorPath)) {
    return {
      valid: false,
      requiresReverification: true,
      reason: "Referenced handoff artifact is missing on disk.",
    };
  }
  const actualSha = crypto
    .createHash("sha256")
    .update(fs.readFileSync(link.locatorPath))
    .digest("hex");
  if (actualSha !== link.expectedSha256) {
    return {
      valid: false,
      requiresReverification: true,
      reason: "Artifact digest changed since handoff; re-verification required.",
    };
  }
  return { valid: true, requiresReverification: false };
}
