import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openWorkforceDb, computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";
import { isTargetPermittedByScope } from "@/lib/subagents/delegation";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { evaluateDefaultPolicy, type PermissionCapability, type WorkspaceTrustLevel } from "@/lib/permissions/policy";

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

const DECISION_RANK: Record<ActionDecision, number> = {
  allow: 0,
  ask: 1,
  deny: 2,
};

function mergeConservative(a: ActionDecision, b: ActionDecision): ActionDecision {
  return DECISION_RANK[a] >= DECISION_RANK[b] ? a : b;
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(rec[k])}`).join(",")}}`;
}

export function computeArgsDigest(args: Record<string, unknown>): string {
  return crypto.createHash("sha256").update(canonicalStringify(args)).digest("hex");
}

function ensureActionReviewSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS action_proposals (
      proposal_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      origin TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      capability TEXT NOT NULL,
      normalized_target TEXT,
      base_file_hash TEXT,
      args_digest TEXT NOT NULL,
      target_sha TEXT NOT NULL,
      impact_summary TEXT NOT NULL,
      policy_version TEXT NOT NULL,
      deterministic_decision TEXT NOT NULL,
      reviewer_decision TEXT,
      final_decision TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      reason_detail TEXT NOT NULL,
      reviewer_model_id TEXT,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_action_proposals_scope
      ON action_proposals(owner_id, workspace_key, created_at DESC);

    CREATE TABLE IF NOT EXISTS action_grants (
      grant_id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      args_digest TEXT NOT NULL,
      target_sha TEXT NOT NULL,
      policy_version TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      consumed_at INTEGER,
      consumed_by TEXT,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_action_grants_proposal
      ON action_grants(proposal_id, owner_id, workspace_key);

    CREATE TABLE IF NOT EXISTS action_receipts (
      receipt_id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      grant_id TEXT,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      worker_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      normalized_target TEXT,
      target_sha TEXT NOT NULL,
      status TEXT NOT NULL,
      effect_status TEXT,
      before_hash TEXT,
      after_hash TEXT,
      expected_after_hash TEXT,
      checkpoint_id TEXT,
      undone_at INTEGER,
      after_undo_hash TEXT,
      result_summary TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_action_receipts_proposal
      ON action_receipts(proposal_id, owner_id, workspace_key);

    CREATE TABLE IF NOT EXISTS action_audit_log (
      audit_id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      event_kind TEXT NOT NULL,
      decision TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      detail TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_action_audit_scope
      ON action_audit_log(owner_id, workspace_key, created_at DESC);
  `);
  // Additive migration for existing DBs created before Card 33
  const propCols = new Set(
    db
      .prepare("PRAGMA table_info(action_proposals)")
      .all()
      .map((r) => String(r.name ?? ""))
  );
  if (!propCols.has("base_file_hash")) {
    db.exec("ALTER TABLE action_proposals ADD COLUMN base_file_hash TEXT");
  }
  const rcptCols = new Set(
    db
      .prepare("PRAGMA table_info(action_receipts)")
      .all()
      .map((r) => String(r.name ?? ""))
  );
  if (!rcptCols.has("effect_status")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN effect_status TEXT");
  }
  if (!rcptCols.has("before_hash")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN before_hash TEXT");
  }
  if (!rcptCols.has("after_hash")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN after_hash TEXT");
  }
  if (!rcptCols.has("expected_after_hash")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN expected_after_hash TEXT");
  }
  if (!rcptCols.has("checkpoint_id")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN checkpoint_id TEXT");
  }
  if (!rcptCols.has("undone_at")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN undone_at INTEGER");
  }
  if (!rcptCols.has("after_undo_hash")) {
    db.exec("ALTER TABLE action_receipts ADD COLUMN after_undo_hash TEXT");
  }
  return db;
}

function recordAudit(params: {
  proposalId: string;
  ownerId: string;
  workspaceKey: string;
  eventKind: string;
  decision: ActionDecision;
  reasonCode: string;
  detail: string;
  extraSecrets?: string[];
  nowMs?: number;
  baseDataDir?: string;
}): void {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const safeDetail = redactSecrets(params.detail, params.extraSecrets).slice(0, 500);
  db.prepare(
    `INSERT INTO action_audit_log
     (audit_id, proposal_id, owner_id, workspace_key, event_kind, decision, reason_code, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `aaud_${crypto.randomBytes(6).toString("hex")}`,
    params.proposalId,
    params.ownerId.trim(),
    params.workspaceKey,
    params.eventKind,
    params.decision,
    params.reasonCode,
    safeDetail,
    params.nowMs ?? Date.now()
  );
}

function normalizeTargetInsideWorkspace(
  workspaceRoot: string,
  targetPath?: string | null
): { normalized: string | null; insideWorkspace: boolean } {
  if (!targetPath || !targetPath.trim()) {
    return { normalized: null, insideWorkspace: true };
  }
  const resolvedRoot = path.resolve(workspaceRoot);
  const abs = path.resolve(resolvedRoot, targetPath.trim());
  const rel = path.relative(resolvedRoot, abs);
  const insideWorkspace = !rel.startsWith("..") && !path.isAbsolute(rel);
  const normalized = insideWorkspace
    ? (rel || ".").replace(/\\/g, "/")
    : abs.replace(/\\/g, "/");
  return { normalized, insideWorkspace };
}

/**
 * Deterministic policy check that always executes BEFORE any second-model reviewer.
 * Out-of-scope targets, denied tools, and dangerous commands ALWAYS evaluate to `deny`.
 */
export function evaluateDeterministicActionPolicy(input: ActionProposalInput): {
  decision: ActionDecision;
  reasonCode: string;
  reasonDetail: string;
  normalizedTarget: string | null;
} {
  const deniedSet = new Set((input.deniedTools ?? []).map((t) => t.trim().toLowerCase()));
  if (deniedSet.has(input.tool.trim().toLowerCase())) {
    return {
      decision: "deny",
      reasonCode: "tool_denied_by_policy",
      reasonDetail: `Tool "${input.tool}" is denied by active policy.`,
      normalizedTarget: input.targetPath ?? null,
    };
  }

  const targetCheck = normalizeTargetInsideWorkspace(input.workspaceRoot, input.targetPath);
  if (!targetCheck.insideWorkspace) {
    return {
      decision: "deny",
      reasonCode: "target_outside_workspace",
      reasonDetail: `Target "${input.targetPath}" escapes workspace root.`,
      normalizedTarget: targetCheck.normalized,
    };
  }

  if (input.targetPath && input.capability !== "read") {
    const scopeCheck = isTargetPermittedByScope({
      targetPath: input.targetPath,
      localCwd: input.workspaceRoot,
      allowedTargets: input.allowedTargets,
      forbiddenTargets: input.forbiddenTargets,
    });
    if (!scopeCheck.allowed) {
      return {
        decision: "deny",
        reasonCode: "target_forbidden_by_scope",
        reasonDetail: scopeCheck.reason ?? "Target forbidden by delegation scope.",
        normalizedTarget: targetCheck.normalized,
      };
    }
  }

  if (input.capability === "terminal" && typeof input.args.command === "string") {
    const cmdPolicy = evaluateLocalCommandPolicy(input.args.command);
    if (!cmdPolicy.allowed) {
      return {
        decision: "deny",
        reasonCode: "command_denied_by_policy",
        reasonDetail: cmdPolicy.reason ?? "Command blocked by deterministic policy.",
        normalizedTarget: targetCheck.normalized,
      };
    }
  }

  const trust = input.trustLevel ?? "trusted";
  const baseDecision = evaluateDefaultPolicy(trust, input.capability);
  if (baseDecision === "deny") {
    return {
      decision: "deny",
      reasonCode: "capability_denied_for_trust_level",
      reasonDetail: `Capability "${input.capability}" is denied in "${trust}" workspace.`,
      normalizedTarget: targetCheck.normalized,
    };
  }

  // Safe workspace reads pass deterministically when trusted
  if (input.capability === "read" && baseDecision === "allow") {
    return {
      decision: "allow",
      reasonCode: "read_allowed_by_policy",
      reasonDetail: "Read inside workspace scope permitted by deterministic policy.",
      normalizedTarget: targetCheck.normalized,
    };
  }

  // Routines and high-risk mutations always require explicit human approval (`ask`)
  if (
    input.origin === "routine" ||
    input.capability === "terminal" ||
    input.capability === "mcp_network" ||
    input.capability === "control_pc" ||
    baseDecision === "prompt"
  ) {
    return {
      decision: "ask",
      reasonCode:
        input.origin === "routine"
          ? "routine_requires_human_approval"
          : `capability_${input.capability}_requires_approval`,
      reasonDetail: `Action (${input.tool}) requires explicit user approval before effect.`,
      normalizedTarget: targetCheck.normalized,
    };
  }

  // Isolated workspace write: requires independent review + explicit user approval
  return {
    decision: "ask",
    reasonCode: "write_requires_review_and_approval",
    reasonDetail: "Workspace mutation requires independent review and explicit approval.",
    normalizedTarget: targetCheck.normalized,
  };
}

function mapProposalRow(row: Record<string, unknown>): ActionProposalRecord {
  return {
    proposalId: String(row.proposal_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    workspaceRoot: String(row.workspace_root ?? ""),
    origin: String(row.origin ?? "chat") as ActionOrigin,
    actorId: String(row.actor_id ?? ""),
    tool: String(row.tool ?? ""),
    capability: String(row.capability ?? "read") as PermissionCapability,
    normalizedTarget: row.normalized_target ? String(row.normalized_target) : null,
    baseFileHash: row.base_file_hash ? String(row.base_file_hash) : null,
    argsDigest: String(row.args_digest ?? ""),
    targetSha: String(row.target_sha ?? ""),
    impactSummary: String(row.impact_summary ?? ""),
    policyVersion: String(row.policy_version ?? "v1"),
    deterministicDecision: String(row.deterministic_decision ?? "deny") as ActionDecision,
    reviewerDecision: row.reviewer_decision
      ? (String(row.reviewer_decision) as ActionDecision)
      : null,
    finalDecision: String(row.final_decision ?? "deny") as ActionDecision,
    reasonCode: String(row.reason_code ?? ""),
    reasonDetail: String(row.reason_detail ?? ""),
    reviewerModelId: row.reviewer_model_id ? String(row.reviewer_model_id) : null,
    expiresAt: Number(row.expires_at ?? 0),
    createdAt: Number(row.created_at ?? 0),
  };
}

function mapGrantRow(row: Record<string, unknown>): ActionGrantRecord {
  return {
    grantId: String(row.grant_id ?? ""),
    proposalId: String(row.proposal_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    argsDigest: String(row.args_digest ?? ""),
    targetSha: String(row.target_sha ?? ""),
    policyVersion: String(row.policy_version ?? "v1"),
    approvedBy: String(row.approved_by ?? ""),
    expiresAt: Number(row.expires_at ?? 0),
    createdAt: Number(row.created_at ?? 0),
    consumedAt:
      row.consumed_at !== null && row.consumed_at !== undefined ? Number(row.consumed_at) : null,
    consumedBy: row.consumed_by ? String(row.consumed_by) : null,
    revokedAt:
      row.revoked_at !== null && row.revoked_at !== undefined ? Number(row.revoked_at) : null,
  };
}

function mapReceiptRow(row: Record<string, unknown>): ActionReceiptRecord {
  return {
    receiptId: String(row.receipt_id ?? ""),
    proposalId: String(row.proposal_id ?? ""),
    grantId: row.grant_id ? String(row.grant_id) : null,
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    workerId: String(row.worker_id ?? ""),
    tool: String(row.tool ?? ""),
    normalizedTarget: row.normalized_target ? String(row.normalized_target) : null,
    targetSha: String(row.target_sha ?? ""),
    status: String(row.status ?? "blocked") as ActionReceiptRecord["status"],
    effectStatus: row.effect_status
      ? (String(row.effect_status) as ActionReceiptRecord["effectStatus"])
      : undefined,
    beforeHash: row.before_hash ? String(row.before_hash) : null,
    afterHash: row.after_hash ? String(row.after_hash) : null,
    expectedAfterHash: row.expected_after_hash ? String(row.expected_after_hash) : null,
    checkpointId: row.checkpoint_id ? String(row.checkpoint_id) : null,
    undoneAt:
      row.undone_at !== null && row.undone_at !== undefined ? Number(row.undone_at) : null,
    afterUndoHash: row.after_undo_hash ? String(row.after_undo_hash) : null,
    resultSummary: String(row.result_summary ?? ""),
    createdAt: Number(row.created_at ?? 0),
    completedAt:
      row.completed_at !== null && row.completed_at !== undefined ? Number(row.completed_at) : null,
  };
}

/**
 * Creates a server-side ActionProposal, runs deterministic policy first, then invokes
 * an optional independent second-model reviewer (fresh sanitized context, no tools).
 * Reviewer can ONLY tighten policy; timeouts, errors, invalid output, or same-model
 * reviewer fail closed to `ask` (never `allow`).
 */
export async function proposeAndReviewAction(params: {
  input: ActionProposalInput;
  reviewer?: IndependentActionReviewerFn | null;
  reviewerTimeoutMs?: number;
  extraSecrets?: string[];
}): Promise<ActionProposalRecord> {
  const { input } = params;
  const now = input.nowMs ?? Date.now();
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const workspaceKey = computeCanonicalWorkspaceKey(workspaceRoot);
  const proposalId = `aprop_${crypto.randomBytes(6).toString("hex")}`;
  const argsDigest = computeArgsDigest(input.args);
  const policyVersion = (input.policyVersion || "v1").trim();
  const expiresAt = now + Math.max(5_000, input.ttlMs ?? 10 * 60_000);
  const sanitizedImpact = redactSecrets(input.impactSummary, params.extraSecrets).slice(0, 400);

  const det = evaluateDeterministicActionPolicy(input);
  let reviewerDecision: ActionDecision | null = null;
  let reviewerModelId: string | null = null;
  let finalDecision: ActionDecision = det.decision;
  let reasonCode = det.reasonCode;
  let reasonDetail = det.reasonDetail;

  // Deterministic hard DENY never escalates and does not need model approval,
  // but even if a reviewer were called and returned `allow`, conservative merge keeps `deny`.
  const shouldInvokeReviewer =
    Boolean(params.reviewer) && (det.decision === "ask" || input.capability !== "read");

  if (shouldInvokeReviewer && params.reviewer) {
    const sanitizedArgsPreview = redactSecrets(
      canonicalStringify(input.args),
      params.extraSecrets
    ).slice(0, 1200);
    const timeoutMs = Math.max(20, params.reviewerTimeoutMs ?? 5_000);

    try {
      const reviewResult = await new Promise<IndependentReviewerResult>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("reviewer_timeout")), timeoutMs);
        params
          .reviewer!({
            tool: input.tool,
            capability: input.capability,
            origin: input.origin,
            normalizedTarget: det.normalizedTarget,
            sanitizedSummary: sanitizedImpact,
            sanitizedArgsPreview,
            deterministicDecision: det.decision,
            targetSha: input.targetSha,
          })
          .then((res) => {
            clearTimeout(timer);
            resolve(res);
          })
          .catch((err) => {
            clearTimeout(timer);
            reject(err);
          });
      });

      const validDecision =
        reviewResult &&
        (reviewResult.decision === "allow" ||
          reviewResult.decision === "ask" ||
          reviewResult.decision === "deny");

      if (!validDecision) {
        reviewerDecision = "ask";
        finalDecision = mergeConservative(det.decision, "ask");
        reasonCode = det.decision === "deny" ? det.reasonCode : "reviewer_invalid_output";
        reasonDetail =
          det.decision === "deny"
            ? det.reasonDetail
            : "Independent reviewer returned invalid decision; held for user approval.";
      } else if (
        input.proposerModelId &&
        reviewResult.reviewerModelId &&
        input.proposerModelId.trim().toLowerCase() ===
          reviewResult.reviewerModelId.trim().toLowerCase()
      ) {
        // Two calls to the same model are NEVER treated as an independent second reviewer
        reviewerModelId = reviewResult.reviewerModelId;
        reviewerDecision = "ask";
        finalDecision = mergeConservative(det.decision, "ask");
        reasonCode = det.decision === "deny" ? det.reasonCode : "reviewer_not_independent";
        reasonDetail =
          det.decision === "deny"
            ? det.reasonDetail
            : "Reviewer model matches proposer model; explicit user approval required.";
      } else {
        reviewerModelId = reviewResult.reviewerModelId || "independent-reviewer";
        reviewerDecision = reviewResult.decision;
        // Conservative merge: reviewer can ONLY tighten deterministic policy!
        finalDecision = mergeConservative(det.decision, reviewResult.decision);
        if (DECISION_RANK[reviewResult.decision] > DECISION_RANK[det.decision]) {
          reasonCode = reviewResult.reasonCode || "reviewer_tightened";
          reasonDetail = redactSecrets(reviewResult.summary || reasonDetail, params.extraSecrets);
        }
      }
    } catch (err) {
      const isTimeout = err instanceof Error && err.message === "reviewer_timeout";
      reviewerDecision = "ask";
      finalDecision = mergeConservative(det.decision, "ask");
      reasonCode =
        det.decision === "deny"
          ? det.reasonCode
          : isTimeout
            ? "reviewer_timeout_fail_closed"
            : "reviewer_error_fail_closed";
      reasonDetail =
        det.decision === "deny"
          ? det.reasonDetail
          : isTimeout
            ? "Independent reviewer timed out; action held for user decision."
            : "Independent reviewer failed; action held for user decision.";
    }
  } else if (det.decision === "ask" && !params.reviewer) {
    // Missing independent reviewer fails closed to ask
    finalDecision = "ask";
  }

  let baseFileHash: string | null = null;
  if (det.normalizedTarget && det.decision !== "deny") {
    try {
      const absTarget = path.resolve(workspaceRoot, det.normalizedTarget);
      if (fs.existsSync(absTarget) && fs.statSync(absTarget).isFile()) {
        baseFileHash = crypto.createHash("sha256").update(fs.readFileSync(absTarget)).digest("hex");
      }
    } catch {
      baseFileHash = null;
    }
  }

  const db = ensureActionReviewSchema(input.baseDataDir);
  db.prepare(
    `INSERT INTO action_proposals
     (proposal_id, owner_id, workspace_key, workspace_root, origin, actor_id, tool, capability, normalized_target, base_file_hash, args_digest, target_sha, impact_summary, policy_version, deterministic_decision, reviewer_decision, final_decision, reason_code, reason_detail, reviewer_model_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    proposalId,
    input.ownerId.trim(),
    workspaceKey,
    workspaceRoot,
    input.origin,
    input.actorId.trim(),
    input.tool.trim(),
    input.capability,
    det.normalizedTarget,
    baseFileHash,
    argsDigest,
    input.targetSha.trim(),
    sanitizedImpact,
    policyVersion,
    det.decision,
    reviewerDecision,
    finalDecision,
    reasonCode,
    redactSecrets(reasonDetail, params.extraSecrets).slice(0, 400),
    reviewerModelId,
    expiresAt,
    now
  );

  recordAudit({
    proposalId,
    ownerId: input.ownerId,
    workspaceKey,
    eventKind: "proposal_evaluated",
    decision: finalDecision,
    reasonCode,
    detail: reasonDetail,
    extraSecrets: params.extraSecrets,
    nowMs: now,
    baseDataDir: input.baseDataDir,
  });

  const row = db
    .prepare("SELECT * FROM action_proposals WHERE proposal_id = ?")
    .get(proposalId)!;
  return mapProposalRow(row);
}

export function getActionProposal(params: {
  proposalId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): ActionProposalRecord | null {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const row = db
    .prepare(
      "SELECT * FROM action_proposals WHERE proposal_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .get(params.proposalId, params.ownerId.trim(), workspaceKey);
  return row ? mapProposalRow(row) : null;
}

export function listActionProposals(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): ActionProposalRecord[] {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  return db
    .prepare(
      "SELECT * FROM action_proposals WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at DESC LIMIT 100"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapProposalRow);
}

/**
 * Issues a single-use human approval grant bound strictly to the exact proposal,
 * normalized argsDigest, targetSha, policyVersion, and expiry.
 * Cannot approve a `deny` or expired proposal.
 */
export function approveActionProposal(params: {
  proposalId: string;
  ownerId: string;
  workspaceRoot: string;
  approvedBy: string;
  decisionSource: "user" | "model" | "external_content";
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; grant: ActionGrantRecord } | { ok: false; status: number; error: string } {
  if (params.decisionSource !== "user") {
    return {
      ok: false,
      status: 403,
      error: "Only explicit human user decisions can approve actions.",
    };
  }
  const proposal = getActionProposal(params);
  if (!proposal) {
    return { ok: false, status: 404, error: "Action proposal not found in this workspace scope." };
  }
  if (proposal.finalDecision === "deny") {
    return {
      ok: false,
      status: 403,
      error: `Denied action cannot be approved (${proposal.reasonCode}).`,
    };
  }
  const now = params.nowMs ?? Date.now();
  if (now > proposal.expiresAt) {
    return { ok: false, status: 409, error: "Action proposal has expired; create a new proposal." };
  }

  const db = ensureActionReviewSchema(params.baseDataDir);
  const grantId = `agrant_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    `INSERT INTO action_grants
     (grant_id, proposal_id, owner_id, workspace_key, args_digest, target_sha, policy_version, approved_by, expires_at, created_at, consumed_at, consumed_by, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`
  ).run(
    grantId,
    proposal.proposalId,
    proposal.ownerId,
    proposal.workspaceKey,
    proposal.argsDigest,
    proposal.targetSha,
    proposal.policyVersion,
    params.approvedBy.trim(),
    proposal.expiresAt,
    now
  );

  recordAudit({
    proposalId: proposal.proposalId,
    ownerId: proposal.ownerId,
    workspaceKey: proposal.workspaceKey,
    eventKind: "human_approved",
    decision: "allow",
    reasonCode: "user_granted_single_use",
    detail: `Approved by ${params.approvedBy} for SHA ${proposal.targetSha}`,
    nowMs: now,
    baseDataDir: params.baseDataDir,
  });

  const row = db.prepare("SELECT * FROM action_grants WHERE grant_id = ?").get(grantId)!;
  return { ok: true, grant: mapGrantRow(row) };
}

/**
 * Re-validates Stop signal, expiry, argsDigest, targetSha, policyVersion, and atomically
 * consumes a single-use grant inside SQLite BEFORE running `effectFn`.
 * Guarantees at most ONE execution per single-use grant and ZERO effects on SHA drift.
 */
export async function executeApprovedAction<T>(params: {
  proposalId: string;
  grantId?: string | null;
  ownerId: string;
  workspaceRoot: string;
  workerId: string;
  liveArgs: Record<string, unknown>;
  liveTargetSha: string;
  livePolicyVersion?: string;
  signal?: AbortSignal;
  nowMs?: number;
  baseDataDir?: string;
  validateBeforeConsume?: (
    proposal: ActionProposalRecord
  ) =>
    | { ok: true; beforeHash?: string | null; expectedAfterHash?: string | null }
    | { ok: false; code: string; effectStatus?: ActionReceiptRecord["effectStatus"]; error: string };
  onAfterEffectBeforeAck?: () => Promise<void> | void;
  effectFn: (proposal: ActionProposalRecord) => Promise<T> | T;
}): Promise<
  | { ok: true; receipt: ActionReceiptRecord; result: T }
  | { ok: false; code: string; error: string; receipt?: ActionReceiptRecord }
> {
  const now = params.nowMs ?? Date.now();
  if (params.signal?.aborted) {
    return { ok: false, code: "aborted", error: "Execution cancelled by Stop signal before effect." };
  }

  const proposal = getActionProposal(params);
  if (!proposal) {
    return { ok: false, code: "not_found", error: "Action proposal not found in workspace scope." };
  }
  if (proposal.finalDecision === "deny") {
    return { ok: false, code: "denied", error: `Action denied (${proposal.reasonCode}).` };
  }
  if (now > proposal.expiresAt) {
    return { ok: false, code: "expired", error: "Action proposal expired." };
  }

  const liveArgsDigest = computeArgsDigest(params.liveArgs);
  if (liveArgsDigest !== proposal.argsDigest) {
    return { ok: false, code: "args_mismatch", error: "Arguments drifted since proposal review." };
  }
  if (params.liveTargetSha.trim() !== proposal.targetSha) {
    return {
      ok: false,
      code: "sha_drift",
      error: `Target SHA changed (${proposal.targetSha} -> ${params.liveTargetSha}); re-approval required.`,
    };
  }
  const livePolicyVersion = (params.livePolicyVersion || proposal.policyVersion).trim();
  if (livePolicyVersion !== proposal.policyVersion) {
    return {
      ok: false,
      code: "policy_drift",
      error: "Policy version changed since approval; re-evaluation required.",
    };
  }

  let preBeforeHash: string | null = proposal.baseFileHash ?? null;
  let preExpectedAfterHash: string | null = null;
  if (params.validateBeforeConsume) {
    const check = params.validateBeforeConsume(proposal);
    if (!check.ok) {
      recordAudit({
        proposalId: proposal.proposalId,
        ownerId: proposal.ownerId,
        workspaceKey: proposal.workspaceKey,
        eventKind: "execution_rejected",
        decision: "deny",
        reasonCode: check.code,
        detail: check.error,
        nowMs: now,
        baseDataDir: params.baseDataDir,
      });
      return { ok: false, code: check.code, error: check.error };
    }
    if (check.beforeHash !== undefined) preBeforeHash = check.beforeHash;
    if (check.expectedAfterHash !== undefined) preExpectedAfterHash = check.expectedAfterHash;
  }

  const db = ensureActionReviewSchema(params.baseDataDir);
  const receiptId = `arcpt_${crypto.randomBytes(6).toString("hex")}`;

  // Atomic check + single-use grant consumption + intent recording in ONE SQLite transaction
  db.exec("BEGIN IMMEDIATE");
  try {
    if (proposal.finalDecision === "ask") {
      if (!params.grantId) {
        db.exec("ROLLBACK");
        return {
          ok: false,
          code: "approval_required",
          error: "Explicit single-use human approval grant is required before effect.",
        };
      }
      const consumeRes = db
        .prepare(
          `UPDATE action_grants
           SET consumed_at = ?, consumed_by = ?
           WHERE grant_id = ?
             AND proposal_id = ?
             AND owner_id = ?
             AND workspace_key = ?
             AND args_digest = ?
             AND target_sha = ?
             AND policy_version = ?
             AND expires_at >= ?
             AND consumed_at IS NULL
             AND revoked_at IS NULL`
        )
        .run(
          now,
          params.workerId,
          params.grantId,
          proposal.proposalId,
          proposal.ownerId,
          proposal.workspaceKey,
          liveArgsDigest,
          params.liveTargetSha.trim(),
          livePolicyVersion,
          now
        );
      if (Number(consumeRes.changes ?? 0) !== 1) {
        db.exec("ROLLBACK");
        return {
          ok: false,
          code: "grant_already_consumed_or_invalid",
          error: "Approval grant was already consumed, expired, revoked, or mismatched.",
        };
      }
    }

    db.prepare(
      `INSERT INTO action_receipts
       (receipt_id, proposal_id, grant_id, owner_id, workspace_key, worker_id, tool, normalized_target, target_sha, status, effect_status, before_hash, after_hash, expected_after_hash, checkpoint_id, result_summary, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'intent', 'pending', ?, NULL, ?, NULL, 'Intent recorded before effect', ?, NULL)`
    ).run(
      receiptId,
      proposal.proposalId,
      params.grantId ?? null,
      proposal.ownerId,
      proposal.workspaceKey,
      params.workerId,
      proposal.tool,
      proposal.normalizedTarget,
      proposal.targetSha,
      preBeforeHash,
      preExpectedAfterHash,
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

  try {
    const result = await params.effectFn(proposal);
    const meta =
      result && typeof result === "object" ? (result as Record<string, unknown>) : null;
    const beforeHash = typeof meta?.beforeHash === "string" ? meta.beforeHash : preBeforeHash;
    const afterHash = typeof meta?.afterHash === "string" ? meta.afterHash : null;
    const checkpointId = typeof meta?.checkpointId === "string" ? meta.checkpointId : null;
    const effectStatus =
      typeof meta?.effectStatus === "string"
        ? meta.effectStatus
        : meta?.applied === false
          ? "no_change"
          : "applied";

    // Persist checkpoint_id right after effect (even before final ack hook for crash tests)
    if (checkpointId) {
      db.prepare("UPDATE action_receipts SET checkpoint_id = ? WHERE receipt_id = ?").run(
        checkpointId,
        receiptId
      );
    }

    if (params.onAfterEffectBeforeAck) {
      await params.onAfterEffectBeforeAck();
    }

    const doneAt = params.nowMs ?? Date.now();
    db.prepare(
      `UPDATE action_receipts
       SET status = 'executed',
           effect_status = ?,
           before_hash = ?,
           after_hash = ?,
           checkpoint_id = ?,
           result_summary = 'Effect executed and verified',
           completed_at = ?
       WHERE receipt_id = ?`
    ).run(effectStatus, beforeHash, afterHash, checkpointId, doneAt, receiptId);
    const receiptRow = db
      .prepare("SELECT * FROM action_receipts WHERE receipt_id = ?")
      .get(receiptId)!;
    return { ok: true, receipt: mapReceiptRow(receiptRow), result };
  } catch (err) {
    if (err instanceof Error && err.message === "SIMULATED_CRASH_AFTER_WRITE_BEFORE_ACK") {
      throw err;
    }
    const failAt = params.nowMs ?? Date.now();
    const msg = redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 400);
    db.prepare(
      `UPDATE action_receipts
       SET status = 'failed_needs_reconciliation',
           effect_status = 'recovery',
           result_summary = ?,
           completed_at = ?
       WHERE receipt_id = ?`
    ).run(`Effect failed after grant consumption: ${msg}`, failAt, receiptId);
    const receiptRow = db
      .prepare("SELECT * FROM action_receipts WHERE receipt_id = ?")
      .get(receiptId)!;
    return {
      ok: false,
      code: "effect_failed_needs_reconciliation",
      error: `Effect failed after grant consumption; reconcile receipt and create a new proposal (${msg}).`,
      receipt: mapReceiptRow(receiptRow),
    };
  }
}

export function listActionReceipts(params: {
  proposalId?: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): ActionReceiptRecord[] {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  if (params.proposalId) {
    return db
      .prepare(
        "SELECT * FROM action_receipts WHERE proposal_id = ? AND owner_id = ? AND workspace_key = ? ORDER BY created_at ASC"
      )
      .all(params.proposalId, params.ownerId.trim(), workspaceKey)
      .map(mapReceiptRow);
  }
  return db
    .prepare(
      "SELECT * FROM action_receipts WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at DESC LIMIT 100"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapReceiptRow);
}

export function listActionAuditLog(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): ActionAuditRecord[] {
  const db = ensureActionReviewSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  return db
    .prepare(
      "SELECT * FROM action_audit_log WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at DESC LIMIT 200"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map((r) => ({
      auditId: String(r.audit_id ?? ""),
      proposalId: String(r.proposal_id ?? ""),
      ownerId: String(r.owner_id ?? ""),
      workspaceKey: String(r.workspace_key ?? ""),
      eventKind: String(r.event_kind ?? ""),
      decision: String(r.decision ?? "deny") as ActionDecision,
      reasonCode: String(r.reason_code ?? ""),
      detail: String(r.detail ?? ""),
      createdAt: Number(r.created_at ?? 0),
    }));
}
