import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";

export type MessageReceiptStatus =
  | "queued"
  | "delivered"
  | "answered"
  | "expired"
  | "cancelled";

export interface TeamThreadRecord {
  threadId: string;
  ownerId: string;
  workspaceKey: string;
  taskId: string;
  planRevision: number;
  stoppedAt: number | null;
  createdAt: number;
}

export interface TeamThreadMember {
  threadId: string;
  agentId: string;
  role: string;
  joinedAt: number;
  revokedAt: number | null;
}

export interface AgentArtifactRef {
  artifactId: string;
  label: string;
  sha256: string;
  workspaceRelPath?: string;
}

export interface AgentMessageRecord {
  messageId: string;
  threadId: string;
  ownerId: string;
  workspaceKey: string;
  seq: number;
  senderId: string;
  recipientIds: string[];
  correlationId: string;
  replyTo: string | null;
  planRevision: number;
  evidenceDigest: string | null;
  content: string;
  artifactRefs: AgentArtifactRef[];
  isAutomated: boolean;
  historicalOnly: boolean;
  costUnits: number;
  expiresAt: number;
  createdAt: number;
}

export interface AgentMessageReceipt {
  receiptId: string;
  messageId: string;
  threadId: string;
  recipientId: string;
  status: MessageReceiptStatus;
  reason: string | null;
  deliveredAt: number | null;
  answeredAt: number | null;
  updatedAt: number;
}

export const DEFAULT_MAX_AUTO_MESSAGES = 8;
export const DEFAULT_MAX_MESSAGE_BYTES = 16_000;
export const DEFAULT_MAX_FANOUT = 8;

function ensureMailboxSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_threads (
      thread_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      task_id TEXT NOT NULL,
      plan_revision INTEGER NOT NULL DEFAULT 1,
      stopped_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_team_threads_scope
      ON team_threads(owner_id, workspace_key, task_id);

    CREATE TABLE IF NOT EXISTS team_thread_members (
      thread_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      role TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      revoked_at INTEGER,
      PRIMARY KEY (thread_id, agent_id)
    );

    CREATE TABLE IF NOT EXISTS agent_messages (
      message_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      seq INTEGER NOT NULL,
      sender_id TEXT NOT NULL,
      recipient_ids_json TEXT NOT NULL,
      correlation_id TEXT NOT NULL,
      reply_to TEXT,
      plan_revision INTEGER NOT NULL,
      evidence_digest TEXT,
      content TEXT NOT NULL,
      artifact_refs_json TEXT NOT NULL,
      is_automated INTEGER NOT NULL DEFAULT 0,
      historical_only INTEGER NOT NULL DEFAULT 0,
      cost_units INTEGER NOT NULL DEFAULT 1,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (thread_id, message_id),
      UNIQUE (thread_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_messages_thread
      ON agent_messages(thread_id, seq ASC);

    CREATE TABLE IF NOT EXISTS agent_message_receipts (
      receipt_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      recipient_id TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT,
      delivered_at INTEGER,
      answered_at INTEGER,
      updated_at INTEGER NOT NULL,
      UNIQUE (thread_id, message_id, recipient_id)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_receipts_recipient
      ON agent_message_receipts(thread_id, recipient_id, status);

    CREATE TABLE IF NOT EXISTS agent_outbox (
      outbox_id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      flushed_at INTEGER
    );
  `);
  // Migrate legacy single-column PK tables cleanly to thread-scoped composite PK
  const msgDef = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_messages'")
    .get();
  if (msgDef && String(msgDef.sql ?? "").includes("message_id TEXT PRIMARY KEY")) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE agent_messages RENAME TO agent_messages_v1;
      CREATE TABLE agent_messages (
        message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        seq INTEGER NOT NULL,
        sender_id TEXT NOT NULL,
        recipient_ids_json TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        reply_to TEXT,
        plan_revision INTEGER NOT NULL,
        evidence_digest TEXT,
        content TEXT NOT NULL,
        artifact_refs_json TEXT NOT NULL,
        is_automated INTEGER NOT NULL DEFAULT 0,
        historical_only INTEGER NOT NULL DEFAULT 0,
        cost_units INTEGER NOT NULL DEFAULT 1,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (thread_id, message_id),
        UNIQUE (thread_id, seq)
      );
      INSERT INTO agent_messages SELECT * FROM agent_messages_v1;
      DROP TABLE agent_messages_v1;
      ALTER TABLE agent_message_receipts RENAME TO agent_message_receipts_v1;
      CREATE TABLE agent_message_receipts (
        receipt_id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL,
        status TEXT NOT NULL,
        reason TEXT,
        delivered_at INTEGER,
        answered_at INTEGER,
        updated_at INTEGER NOT NULL,
        UNIQUE (thread_id, message_id, recipient_id)
      );
      INSERT INTO agent_message_receipts SELECT * FROM agent_message_receipts_v1;
      DROP TABLE agent_message_receipts_v1;
      COMMIT;
    `);
  }
  return db;
}

function mapThread(row: Record<string, unknown>): TeamThreadRecord {
  return {
    threadId: String(row.thread_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    taskId: String(row.task_id ?? ""),
    planRevision: Number(row.plan_revision ?? 1),
    stoppedAt:
      row.stopped_at !== null && row.stopped_at !== undefined ? Number(row.stopped_at) : null,
    createdAt: Number(row.created_at ?? 0),
  };
}

function mapMessage(row: Record<string, unknown>): AgentMessageRecord {
  return {
    messageId: String(row.message_id ?? ""),
    threadId: String(row.thread_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    seq: Number(row.seq ?? 0),
    senderId: String(row.sender_id ?? ""),
    recipientIds: JSON.parse(String(row.recipient_ids_json ?? "[]")) as string[],
    correlationId: String(row.correlation_id ?? ""),
    replyTo: row.reply_to ? String(row.reply_to) : null,
    planRevision: Number(row.plan_revision ?? 1),
    evidenceDigest: row.evidence_digest ? String(row.evidence_digest) : null,
    content: String(row.content ?? ""),
    artifactRefs: JSON.parse(String(row.artifact_refs_json ?? "[]")) as AgentArtifactRef[],
    isAutomated: Number(row.is_automated ?? 0) === 1,
    historicalOnly: Number(row.historical_only ?? 0) === 1,
    costUnits: Number(row.cost_units ?? 1),
    expiresAt: Number(row.expires_at ?? 0),
    createdAt: Number(row.created_at ?? 0),
  };
}

function mapReceipt(row: Record<string, unknown>): AgentMessageReceipt {
  return {
    receiptId: String(row.receipt_id ?? ""),
    messageId: String(row.message_id ?? ""),
    threadId: String(row.thread_id ?? ""),
    recipientId: String(row.recipient_id ?? ""),
    status: String(row.status ?? "queued") as MessageReceiptStatus,
    reason: row.reason ? String(row.reason) : null,
    deliveredAt:
      row.delivered_at !== null && row.delivered_at !== undefined
        ? Number(row.delivered_at)
        : null,
    answeredAt:
      row.answered_at !== null && row.answered_at !== undefined ? Number(row.answered_at) : null,
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function createTeamThread(params: {
  ownerId: string;
  workspaceRoot: string;
  taskId: string;
  planRevision?: number;
  members: Array<{ agentId: string; role: string }>;
  nowMs?: number;
  baseDataDir?: string;
}): TeamThreadRecord {
  const db = ensureMailboxSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const threadId = `thr_${crypto.randomBytes(6).toString("hex")}`;
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO team_threads (thread_id, owner_id, workspace_key, task_id, plan_revision, stopped_at, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?)`
    ).run(threadId, params.ownerId.trim(), workspaceKey, params.taskId.trim(), params.planRevision ?? 1, now);

    for (const m of params.members.slice(0, DEFAULT_MAX_FANOUT)) {
      db.prepare(
        `INSERT OR REPLACE INTO team_thread_members (thread_id, agent_id, role, joined_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL)`
      ).run(threadId, m.agentId.trim(), m.role.trim(), now);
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

  return mapThread(db.prepare("SELECT * FROM team_threads WHERE thread_id = ?").get(threadId)!);
}

export function getTeamThread(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): TeamThreadRecord | null {
  const db = ensureMailboxSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare("SELECT * FROM team_threads WHERE thread_id = ? AND owner_id = ? AND workspace_key = ?")
    .get(params.threadId, params.ownerId.trim(), workspaceKey);
  return row ? mapThread(row) : null;
}

export function isActiveThreadMember(params: {
  threadId: string;
  agentId: string;
  baseDataDir?: string;
}): boolean {
  const db = ensureMailboxSchema(params.baseDataDir);
  const row = db
    .prepare(
      "SELECT 1 AS ok FROM team_thread_members WHERE thread_id = ? AND agent_id = ? AND revoked_at IS NULL"
    )
    .get(params.threadId, params.agentId.trim());
  return Boolean(row);
}

export function revokeThreadMember(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  agentId: string;
  nowMs?: number;
  baseDataDir?: string;
}): boolean {
  const thread = getTeamThread(params);
  if (!thread) return false;
  const db = ensureMailboxSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const res = db
      .prepare(
        "UPDATE team_thread_members SET revoked_at = ? WHERE thread_id = ? AND agent_id = ? AND revoked_at IS NULL"
      )
      .run(now, thread.threadId, params.agentId.trim());
    db.prepare(
      `UPDATE agent_message_receipts
       SET status = 'cancelled', reason = 'member_revoked', updated_at = ?
       WHERE thread_id = ? AND recipient_id = ? AND status = 'queued'`
    ).run(now, thread.threadId, params.agentId.trim());
    db.exec("COMMIT");
    return Number(res.changes ?? 0) > 0;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function bumpThreadPlanRevision(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): number | null {
  const thread = getTeamThread(params);
  if (!thread) return null;
  const db = ensureMailboxSchema(params.baseDataDir);
  const next = thread.planRevision + 1;
  db.prepare("UPDATE team_threads SET plan_revision = ? WHERE thread_id = ?").run(
    next,
    thread.threadId
  );
  return next;
}

export function stopThreadQueue(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): { stopped: boolean; cancelledReceipts: number } {
  const thread = getTeamThread(params);
  if (!thread) return { stopped: false, cancelledReceipts: 0 };
  const db = ensureMailboxSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE team_threads SET stopped_at = ? WHERE thread_id = ?").run(
      now,
      thread.threadId
    );
    const rcpt = db
      .prepare(
        `UPDATE agent_message_receipts
         SET status = 'cancelled', reason = 'thread_stopped', updated_at = ?
         WHERE thread_id = ? AND status = 'queued'`
      )
      .run(now, thread.threadId);
    db.prepare(
      "UPDATE agent_outbox SET status = 'cancelled', flushed_at = ? WHERE thread_id = ? AND status = 'queued'"
    ).run(now, thread.threadId);
    db.exec("COMMIT");
    return { stopped: true, cancelledReceipts: Number(rcpt.changes ?? 0) };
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
 * Sends a persistent cross-agent message + outbox entry + per-recipient receipts in ONE SQLite transaction.
 * - Dedupes by stable `messageId` (survives restarts cleanly with 1 receipt per recipient).
 * - Treats all text as strictly data-only (`grantedPermissions: []`, never transfers ownership).
 * - Detects A -> B -> A no-progress reply loops and enforces `maxAutoMessages` (default 8).
 */
export function sendAgentMessage(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  messageId?: string;
  runtimeSenderId: string;
  recipientIds: string[];
  correlationId?: string;
  replyTo?: string | null;
  planRevision?: number;
  evidenceDigest?: string | null;
  content: string;
  artifactRefs?: AgentArtifactRef[];
  isAutomated?: boolean;
  maxAutoMessages?: number;
  ttlMs?: number;
  nowMs?: number;
  baseDataDir?: string;
}):
  | {
      ok: true;
      deduplicated: boolean;
      message: AgentMessageRecord;
      receipts: AgentMessageReceipt[];
      grantedPermissions: [];
      ownershipTransferred: false;
    }
  | {
      ok: false;
      code: string;
      error: string;
      totalCostUnits?: number;
    } {
  const thread = getTeamThread(params);
  if (!thread) {
    return { ok: false, code: "thread_not_found", error: "Team thread not found in workspace scope." };
  }
  if (thread.stoppedAt !== null) {
    return { ok: false, code: "thread_stopped", error: "Thread queue is stopped; no new messages accepted." };
  }
  if (!isActiveThreadMember({ threadId: thread.threadId, agentId: params.runtimeSenderId, baseDataDir: params.baseDataDir })) {
    return { ok: false, code: "sender_not_member", error: "Sender is not an active member of this thread." };
  }

  const db = ensureMailboxSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const messageId = (params.messageId?.trim() || `amsg_${crypto.randomBytes(6).toString("hex")}`);

  // Stable ID deduplication across transport retries & process restarts
  const existing = db
    .prepare("SELECT * FROM agent_messages WHERE message_id = ? AND thread_id = ?")
    .get(messageId, thread.threadId);
  if (existing) {
    const receipts = db
      .prepare(
        "SELECT * FROM agent_message_receipts WHERE thread_id = ? AND message_id = ? ORDER BY recipient_id ASC"
      )
      .all(thread.threadId, messageId)
      .map(mapReceipt);
    return {
      ok: true,
      deduplicated: true,
      message: mapMessage(existing),
      receipts,
      grantedPermissions: [],
      ownershipTransferred: false,
    };
  }

  const correlationId = params.correlationId?.trim() || `corr_${crypto.randomBytes(4).toString("hex")}`;
  const isAutomated = Boolean(params.isAutomated);
  const maxAuto = params.maxAutoMessages ?? DEFAULT_MAX_AUTO_MESSAGES;

  if (isAutomated) {
    const chainRows = db
      .prepare(
        "SELECT sender_id, evidence_digest, cost_units FROM agent_messages WHERE thread_id = ? AND correlation_id = ? ORDER BY seq ASC"
      )
      .all(thread.threadId, correlationId);
    const totalCostUnits = chainRows.reduce((sum, r) => sum + Number(r.cost_units ?? 1), 0);
    if (chainRows.length >= maxAuto) {
      return {
        ok: false,
        code: "auto_message_cap_reached",
        error: `Automated message cap (${maxAuto}) reached for correlation ${correlationId}.`,
        totalCostUnits,
      };
    }
    // Detect A -> B -> A repeated loop with no new evidence digest
    if (chainRows.length >= 2) {
      const last = chainRows[chainRows.length - 1];
      const prev = chainRows[chainRows.length - 2];
      const curEvidence = params.evidenceDigest ?? null;
      const lastEv = last.evidence_digest ? String(last.evidence_digest) : null;
      const prevEv = prev.evidence_digest ? String(prev.evidence_digest) : null;
      if (
        String(prev.sender_id) === params.runtimeSenderId.trim() &&
        String(last.sender_id) !== params.runtimeSenderId.trim() &&
        curEvidence === lastEv &&
        lastEv === prevEv
      ) {
        return {
          ok: false,
          code: "loop_stopped_no_progress",
          error: "Repeated A->B->A ping-pong detected without new evidence; stopped loop.",
          totalCostUnits,
        };
      }
    }
  }

  // Filter fan-out to active members only (never deliver to revoked or unknown agents)
  const uniqueRecipients = Array.from(new Set(params.recipientIds.map((r) => r.trim()).filter(Boolean)))
    .slice(0, DEFAULT_MAX_FANOUT)
    .filter((rid) =>
      isActiveThreadMember({ threadId: thread.threadId, agentId: rid, baseDataDir: params.baseDataDir })
    );

  if (uniqueRecipients.length === 0) {
    return {
      ok: false,
      code: "no_active_recipients",
      error: "No active thread recipients remain for this message.",
    };
  }

  const msgPlanRevision = params.planRevision ?? thread.planRevision;
  const historicalOnly = msgPlanRevision < thread.planRevision;
  const safeContent = redactSecrets(params.content).slice(0, DEFAULT_MAX_MESSAGE_BYTES);
  const costUnits = Math.max(1, Math.ceil(safeContent.length / 400));
  const expiresAt = now + Math.max(5_000, params.ttlMs ?? 30 * 60_000);
  const artifactRefs = (params.artifactRefs ?? []).slice(0, 8);

  db.exec("BEGIN IMMEDIATE");
  try {
    const seqRow = db
      .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM agent_messages WHERE thread_id = ?")
      .get(thread.threadId);
    const seq = Number(seqRow?.next_seq ?? 1);

    db.prepare(
      `INSERT INTO agent_messages
       (message_id, thread_id, owner_id, workspace_key, seq, sender_id, recipient_ids_json, correlation_id, reply_to, plan_revision, evidence_digest, content, artifact_refs_json, is_automated, historical_only, cost_units, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      messageId,
      thread.threadId,
      thread.ownerId,
      thread.workspaceKey,
      seq,
      params.runtimeSenderId.trim(),
      JSON.stringify(uniqueRecipients),
      correlationId,
      params.replyTo ?? null,
      msgPlanRevision,
      params.evidenceDigest ?? null,
      safeContent,
      JSON.stringify(artifactRefs),
      isAutomated ? 1 : 0,
      historicalOnly ? 1 : 0,
      costUnits,
      expiresAt,
      now
    );

    if (!historicalOnly) {
      db.prepare(
        `INSERT INTO agent_outbox (outbox_id, message_id, thread_id, status, created_at, flushed_at)
         VALUES (?, ?, ?, 'queued', ?, NULL)`
      ).run(`out_${crypto.randomBytes(6).toString("hex")}`, messageId, thread.threadId, now);

      for (const rid of uniqueRecipients) {
        db.prepare(
          `INSERT INTO agent_message_receipts
           (receipt_id, message_id, thread_id, recipient_id, status, reason, delivered_at, answered_at, updated_at)
           VALUES (?, ?, ?, ?, 'queued', NULL, NULL, NULL, ?)`
        ).run(`rcpt_${crypto.randomBytes(6).toString("hex")}`, messageId, thread.threadId, rid, now);
      }
    }

    if (params.replyTo && !historicalOnly) {
      db.prepare(
        `UPDATE agent_message_receipts
         SET status = 'answered', answered_at = ?, updated_at = ?
         WHERE thread_id = ? AND message_id = ? AND recipient_id = ? AND status IN ('queued', 'delivered')`
      ).run(now, now, thread.threadId, params.replyTo, params.runtimeSenderId.trim());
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

  const msgRow = db
    .prepare("SELECT * FROM agent_messages WHERE thread_id = ? AND message_id = ?")
    .get(thread.threadId, messageId)!;
  const receipts = db
    .prepare(
      "SELECT * FROM agent_message_receipts WHERE thread_id = ? AND message_id = ? ORDER BY recipient_id ASC"
    )
    .all(thread.threadId, messageId)
    .map(mapReceipt);

  return {
    ok: true,
    deduplicated: false,
    message: mapMessage(msgRow),
    receipts,
    grantedPermissions: [],
    ownershipTransferred: false,
  };
}

/**
 * Flushes queued outbox deliveries for a recipient, re-checking active membership,
 * Stop state, and message expiry at delivery time.
 */
export function deliverQueuedMessages(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  recipientId: string;
  nowMs?: number;
  baseDataDir?: string;
}): { delivered: AgentMessageRecord[]; skippedReason?: string } {
  const thread = getTeamThread(params);
  if (!thread) return { delivered: [], skippedReason: "thread_not_found" };
  if (thread.stoppedAt !== null) return { delivered: [], skippedReason: "thread_stopped" };

  const db = ensureMailboxSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const active = isActiveThreadMember({
    threadId: thread.threadId,
    agentId: params.recipientId,
    baseDataDir: params.baseDataDir,
  });

  if (!active) {
    db.prepare(
      `UPDATE agent_message_receipts
       SET status = 'cancelled', reason = 'member_revoked', updated_at = ?
       WHERE thread_id = ? AND recipient_id = ? AND status = 'queued'`
    ).run(now, thread.threadId, params.recipientId.trim());
    return { delivered: [], skippedReason: "member_revoked" };
  }

  const queuedRows = db
    .prepare(
      `SELECT m.*, r.receipt_id
       FROM agent_message_receipts r
       JOIN agent_messages m ON m.thread_id = r.thread_id AND m.message_id = r.message_id
       WHERE r.thread_id = ? AND r.recipient_id = ? AND r.status = 'queued'
       ORDER BY m.seq ASC`
    )
    .all(thread.threadId, params.recipientId.trim());

  const delivered: AgentMessageRecord[] = [];
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of queuedRows) {
      const msg = mapMessage(row);
      const rcptId = String(row.receipt_id ?? "");
      if (now > msg.expiresAt) {
        db.prepare(
          "UPDATE agent_message_receipts SET status = 'expired', reason = 'ttl_expired', updated_at = ? WHERE receipt_id = ?"
        ).run(now, rcptId);
        continue;
      }
      db.prepare(
        "UPDATE agent_message_receipts SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE receipt_id = ?"
      ).run(now, now, rcptId);
      db.prepare(
        "UPDATE agent_outbox SET status = 'flushed', flushed_at = ? WHERE thread_id = ? AND message_id = ? AND status = 'queued'"
      ).run(now, thread.threadId, msg.messageId);
      delivered.push(msg);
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

  return { delivered };
}

export function readThreadMessages(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  requesterAgentId?: string;
  afterSeq?: number;
  limit?: number;
  baseDataDir?: string;
}): { ok: true; messages: AgentMessageRecord[]; receipts: AgentMessageReceipt[] } | { ok: false; error: string } {
  const thread = getTeamThread(params);
  if (!thread) return { ok: false, error: "Thread not found in workspace scope." };
  if (
    params.requesterAgentId &&
    !isActiveThreadMember({
      threadId: thread.threadId,
      agentId: params.requesterAgentId,
      baseDataDir: params.baseDataDir,
    })
  ) {
    return { ok: false, error: "Requester is not an active member of this thread." };
  }
  const db = ensureMailboxSchema(params.baseDataDir);
  const afterSeq = Math.max(0, params.afterSeq ?? 0);
  const limit = Math.max(1, Math.min(200, params.limit ?? 50));
  const messages = db
    .prepare("SELECT * FROM agent_messages WHERE thread_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?")
    .all(thread.threadId, afterSeq, limit)
    .map(mapMessage);
  const receipts = db
    .prepare("SELECT * FROM agent_message_receipts WHERE thread_id = ? ORDER BY updated_at ASC")
    .all(thread.threadId)
    .map(mapReceipt);
  return { ok: true, messages, receipts };
}

export function verifyArtifactAccessForMember(params: {
  threadId: string;
  ownerId: string;
  workspaceRoot: string;
  requesterAgentId: string;
  artifactId: string;
  baseDataDir?: string;
}): { ok: true; artifact: AgentArtifactRef } | { ok: false; error: string } {
  const thread = getTeamThread(params);
  if (!thread) return { ok: false, error: "Thread not found in workspace scope." };
  if (
    !isActiveThreadMember({
      threadId: thread.threadId,
      agentId: params.requesterAgentId,
      baseDataDir: params.baseDataDir,
    })
  ) {
    return { ok: false, error: "Revoked or non-member cannot open thread artifacts." };
  }
  const db = ensureMailboxSchema(params.baseDataDir);
  const rows = db
    .prepare("SELECT artifact_refs_json FROM agent_messages WHERE thread_id = ?")
    .all(thread.threadId);
  for (const r of rows) {
    const refs = JSON.parse(String(r.artifact_refs_json ?? "[]")) as AgentArtifactRef[];
    const match = refs.find((a) => a.artifactId === params.artifactId);
    if (match) return { ok: true, artifact: match };
  }
  return { ok: false, error: "Artifact not found in thread." };
}
