import "server-only";

import crypto from "node:crypto";
import { openWorkforceDb, computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";
import type { PermissionCapability, WorkspaceTrustLevel } from "@/lib/permissions/policy";

export type ActionOrigin =
  | "chat"
  | "subagent"
  | "resume"
  | "routine"
  | "workflow"
  | "mcp"
  | "desktop";

export type ActionDecision = "allow" | "ask" | "deny";

export interface ActionProposalInput {
  ownerId: string;
  workspaceRoot: string;
  origin: ActionOrigin;
  actorId: string;
  tool: string;
  capability: PermissionCapability;
  targetPath?: string | null;
  args: Record<string, unknown>;
  targetSha: string;
  impactSummary: string;
  trustLevel?: WorkspaceTrustLevel;
  policyVersion?: string;
  proposerModelId?: string;
  allowedTargets?: string[];
  forbiddenTargets?: string[];
  deniedTools?: string[];
  ttlMs?: number;
  nowMs?: number;
  baseDataDir?: string;
}

export interface ActionProposalRecord {
  proposalId: string;
  ownerId: string;
  workspaceKey: string;
  workspaceRoot: string;
  origin: ActionOrigin;
  actorId: string;
  tool: string;
  capability: PermissionCapability;
  normalizedTarget: string | null;
  baseFileHash?: string | null;
  argsDigest: string;
  targetSha: string;
  impactSummary: string;
  policyVersion: string;
  deterministicDecision: ActionDecision;
  reviewerDecision: ActionDecision | null;
  finalDecision: ActionDecision;
  reasonCode: string;
  reasonDetail: string;
  reviewerModelId: string | null;
  expiresAt: number;
  createdAt: number;
}

export interface ActionGrantRecord {
  grantId: string;
  proposalId: string;
  ownerId: string;
  workspaceKey: string;
  argsDigest: string;
  targetSha: string;
  policyVersion: string;
  approvedBy: string;
  expiresAt: number;
  createdAt: number;
  consumedAt: number | null;
  consumedBy: string | null;
  revokedAt: number | null;
}

export interface ActionReceiptRecord {
  receiptId: string;
  proposalId: string;
  grantId: string | null;
  ownerId: string;
  workspaceKey: string;
  workerId: string;
  tool: string;
  normalizedTarget: string | null;
  targetSha: string;
  status: "intent" | "executed" | "failed_needs_reconciliation" | "blocked";
  effectStatus?: "pending" | "applied" | "no_change" | "blocked" | "conflict" | "recovery";
  beforeHash?: string | null;
  afterHash?: string | null;
  expectedAfterHash?: string | null;
  checkpointId?: string | null;
  undoneAt?: number | null;
  afterUndoHash?: string | null;
  resultSummary: string;
  createdAt: number;
  completedAt: number | null;
}

export interface ActionAuditRecord {
  auditId: string;
  proposalId: string;
  ownerId: string;
  workspaceKey: string;
  eventKind: string;
  decision: ActionDecision;
  reasonCode: string;
  detail: string;
  createdAt: number;
}

export interface IndependentReviewerInput {
  tool: string;
  capability: PermissionCapability;
  origin: ActionOrigin;
  normalizedTarget: string | null;
  sanitizedSummary: string;
  sanitizedArgsPreview: string;
  deterministicDecision: ActionDecision;
  targetSha: string;
}

export interface IndependentReviewerResult {
  reviewerModelId: string;
  decision: ActionDecision;
  reasonCode: string;
  summary: string;
}

export type IndependentActionReviewerFn = (
  input: IndependentReviewerInput
) => Promise<IndependentReviewerResult>;

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(rec[k])}`).join(",")}}`;
}

export function computeArgsDigest(args: Record<string, unknown>): string {
  return crypto.createHash("sha256").update(canonicalStringify(args)).digest("hex");
}

export function ensureActionReviewSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS action_proposals (
      proposal_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, workspace_key TEXT NOT NULL,
      workspace_root TEXT NOT NULL, origin TEXT NOT NULL, actor_id TEXT NOT NULL,
      tool TEXT NOT NULL, capability TEXT NOT NULL, normalized_target TEXT,
      base_file_hash TEXT, args_digest TEXT NOT NULL, target_sha TEXT NOT NULL,
      impact_summary TEXT NOT NULL, policy_version TEXT NOT NULL,
      deterministic_decision TEXT NOT NULL, reviewer_decision TEXT,
      final_decision TEXT NOT NULL, reason_code TEXT NOT NULL, reason_detail TEXT NOT NULL,
      reviewer_model_id TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_action_proposals_scope
      ON action_proposals(owner_id, workspace_key, created_at DESC);
    CREATE TABLE IF NOT EXISTS action_grants (
      grant_id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL, args_digest TEXT NOT NULL, target_sha TEXT NOT NULL,
      policy_version TEXT NOT NULL, approved_by TEXT NOT NULL, expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL, consumed_at INTEGER, consumed_by TEXT, revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_action_grants_proposal
      ON action_grants(proposal_id, owner_id, workspace_key);
    CREATE TABLE IF NOT EXISTS action_receipts (
      receipt_id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, grant_id TEXT,
      owner_id TEXT NOT NULL, workspace_key TEXT NOT NULL, worker_id TEXT NOT NULL,
      tool TEXT NOT NULL, normalized_target TEXT, target_sha TEXT NOT NULL,
      status TEXT NOT NULL, effect_status TEXT, before_hash TEXT, after_hash TEXT,
      expected_after_hash TEXT, checkpoint_id TEXT, undone_at INTEGER,
      after_undo_hash TEXT, result_summary TEXT NOT NULL, created_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_action_receipts_proposal
      ON action_receipts(proposal_id, owner_id, workspace_key);
    CREATE TABLE IF NOT EXISTS action_audit_log (
      audit_id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL, event_kind TEXT NOT NULL, decision TEXT NOT NULL,
      reason_code TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_action_audit_scope
      ON action_audit_log(owner_id, workspace_key, created_at DESC);
  `);
  const propCols = new Set(
    db.prepare("PRAGMA table_info(action_proposals)").all().map((r) => String(r.name ?? ""))
  );
  if (!propCols.has("base_file_hash")) {
    db.exec("ALTER TABLE action_proposals ADD COLUMN base_file_hash TEXT");
  }
  const rcptCols = new Set(
    db.prepare("PRAGMA table_info(action_receipts)").all().map((r) => String(r.name ?? ""))
  );
  for (const col of ["effect_status", "before_hash", "after_hash", "expected_after_hash", "checkpoint_id", "after_undo_hash"]) {
    if (!rcptCols.has(col)) db.exec(`ALTER TABLE action_receipts ADD COLUMN ${col} TEXT`);
  }
  if (!rcptCols.has("undone_at")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN undone_at INTEGER");
  }
  return db;
}

export function recordAudit(params: {
  proposalId: string; ownerId: string; workspaceKey: string; eventKind: string;
  decision: ActionDecision; reasonCode: string; detail: string;
  extraSecrets?: string[]; nowMs?: number; baseDataDir?: string;
}): void {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const safeDetail = redactSecrets(params.detail, params.extraSecrets).slice(0, 500);
  db.prepare(
    `INSERT INTO action_audit_log
     (audit_id, proposal_id, owner_id, workspace_key, event_kind, decision, reason_code, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `aaud_${crypto.randomBytes(6).toString("hex")}`,
    params.proposalId, params.ownerId.trim(), params.workspaceKey,
    params.eventKind, params.decision, params.reasonCode, safeDetail,
    params.nowMs ?? Date.now()
  );
}

export function mapProposalRow(row: Record<string, unknown>): ActionProposalRecord {
  return {
    proposalId: String(row.proposal_id ?? ""), ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""), workspaceRoot: String(row.workspace_root ?? ""),
    origin: String(row.origin ?? "chat") as ActionOrigin, actorId: String(row.actor_id ?? ""),
    tool: String(row.tool ?? ""), capability: String(row.capability ?? "read") as PermissionCapability,
    normalizedTarget: row.normalized_target ? String(row.normalized_target) : null,
    baseFileHash: row.base_file_hash ? String(row.base_file_hash) : null,
    argsDigest: String(row.args_digest ?? ""), targetSha: String(row.target_sha ?? ""),
    impactSummary: String(row.impact_summary ?? ""), policyVersion: String(row.policy_version ?? "v1"),
    deterministicDecision: String(row.deterministic_decision ?? "deny") as ActionDecision,
    reviewerDecision: row.reviewer_decision ? (String(row.reviewer_decision) as ActionDecision) : null,
    finalDecision: String(row.final_decision ?? "deny") as ActionDecision,
    reasonCode: String(row.reason_code ?? ""), reasonDetail: String(row.reason_detail ?? ""),
    reviewerModelId: row.reviewer_model_id ? String(row.reviewer_model_id) : null,
    expiresAt: Number(row.expires_at ?? 0), createdAt: Number(row.created_at ?? 0),
  };
}

export function mapGrantRow(row: Record<string, unknown>): ActionGrantRecord {
  return {
    grantId: String(row.grant_id ?? ""), proposalId: String(row.proposal_id ?? ""),
    ownerId: String(row.owner_id ?? ""), workspaceKey: String(row.workspace_key ?? ""),
    argsDigest: String(row.args_digest ?? ""), targetSha: String(row.target_sha ?? ""),
    policyVersion: String(row.policy_version ?? "v1"), approvedBy: String(row.approved_by ?? ""),
    expiresAt: Number(row.expires_at ?? 0), createdAt: Number(row.created_at ?? 0),
    consumedAt: row.consumed_at !== null && row.consumed_at !== undefined ? Number(row.consumed_at) : null,
    consumedBy: row.consumed_by ? String(row.consumed_by) : null,
    revokedAt: row.revoked_at !== null && row.revoked_at !== undefined ? Number(row.revoked_at) : null,
  };
}

export function mapReceiptRow(row: Record<string, unknown>): ActionReceiptRecord {
  return {
    receiptId: String(row.receipt_id ?? ""), proposalId: String(row.proposal_id ?? ""),
    grantId: row.grant_id ? String(row.grant_id) : null, ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""), workerId: String(row.worker_id ?? ""),
    tool: String(row.tool ?? ""), normalizedTarget: row.normalized_target ? String(row.normalized_target) : null,
    targetSha: String(row.target_sha ?? ""), status: String(row.status ?? "blocked") as ActionReceiptRecord["status"],
    effectStatus: row.effect_status ? (String(row.effect_status) as ActionReceiptRecord["effectStatus"]) : undefined,
    beforeHash: row.before_hash ? String(row.before_hash) : null, afterHash: row.after_hash ? String(row.after_hash) : null,
    expectedAfterHash: row.expected_after_hash ? String(row.expected_after_hash) : null,
    checkpointId: row.checkpoint_id ? String(row.checkpoint_id) : null,
    undoneAt: row.undone_at !== null && row.undone_at !== undefined ? Number(row.undone_at) : null,
    afterUndoHash: row.after_undo_hash ? String(row.after_undo_hash) : null,
    resultSummary: String(row.result_summary ?? ""), createdAt: Number(row.created_at ?? 0),
    completedAt: row.completed_at !== null && row.completed_at !== undefined ? Number(row.completed_at) : null,
  };
}

export function getActionProposal(params: {
  proposalId: string; ownerId: string; workspaceRoot: string; baseDataDir?: string;
}): ActionProposalRecord | null {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const row = db
    .prepare("SELECT * FROM action_proposals WHERE proposal_id = ? AND owner_id = ? AND workspace_key = ?")
    .get(params.proposalId, params.ownerId.trim(), workspaceKey);
  return row ? mapProposalRow(row) : null;
}

export function listActionProposals(params: {
  ownerId: string; workspaceRoot: string; baseDataDir?: string;
}): ActionProposalRecord[] {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  return db
    .prepare("SELECT * FROM action_proposals WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at DESC LIMIT 100")
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapProposalRow);
}

export function listActionReceipts(params: {
  proposalId?: string; ownerId: string; workspaceRoot: string; baseDataDir?: string;
}): ActionReceiptRecord[] {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  if (params.proposalId) {
    return db
      .prepare("SELECT * FROM action_receipts WHERE proposal_id = ? AND owner_id = ? AND workspace_key = ? ORDER BY created_at ASC")
      .all(params.proposalId, params.ownerId.trim(), workspaceKey)
      .map(mapReceiptRow);
  }
  return db
    .prepare("SELECT * FROM action_receipts WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at DESC LIMIT 100")
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapReceiptRow);
}

export function listActionAuditLog(params: {
  ownerId: string; workspaceRoot: string; baseDataDir?: string;
}): ActionAuditRecord[] {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  return db
    .prepare("SELECT * FROM action_audit_log WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at DESC LIMIT 200")
    .all(params.ownerId.trim(), workspaceKey)
    .map((r) => ({
      auditId: String(r.audit_id ?? ""), proposalId: String(r.proposal_id ?? ""),
      ownerId: String(r.owner_id ?? ""), workspaceKey: String(r.workspace_key ?? ""),
      eventKind: String(r.event_kind ?? ""), decision: String(r.decision ?? "deny") as ActionDecision,
      reasonCode: String(r.reason_code ?? ""), detail: String(r.detail ?? ""),
      createdAt: Number(r.created_at ?? 0),
    }));
}
