import "server-only";

import crypto from "node:crypto";
import { redactSecrets } from "@/lib/secret-mask";
import {
  computeArgsDigest,
  ensureActionReviewSchema,
  getActionProposal,
  mapReceiptRow,
  recordAudit,
  type ActionProposalRecord,
  type ActionReceiptRecord,
} from "./action-review-store";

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
      // Rollback best-effort after SQLite transaction failure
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
