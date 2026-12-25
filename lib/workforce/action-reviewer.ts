import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";
import {
  canonicalStringify,
  computeArgsDigest,
  ensureActionReviewSchema,
  getActionProposal,
  listActionAuditLog,
  listActionProposals,
  listActionReceipts,
  mapGrantRow,
  mapProposalRow,
  recordAudit,
  type ActionAuditRecord,
  type ActionDecision,
  type ActionGrantRecord,
  type ActionOrigin,
  type ActionProposalInput,
  type ActionProposalRecord,
  type ActionReceiptRecord,
  type IndependentActionReviewerFn,
  type IndependentReviewerInput,
  type IndependentReviewerResult,
} from "./action-review-store";
import {
  DECISION_RANK,
  evaluateDeterministicActionPolicy,
  mergeConservative,
} from "./action-review-policy";
import { executeApprovedAction } from "./action-review-exec";

export {
  computeArgsDigest,
  evaluateDeterministicActionPolicy,
  executeApprovedAction,
  getActionProposal,
  listActionAuditLog,
  listActionProposals,
  listActionReceipts,
  type ActionAuditRecord,
  type ActionDecision,
  type ActionGrantRecord,
  type ActionOrigin,
  type ActionProposalInput,
  type ActionProposalRecord,
  type ActionReceiptRecord,
  type IndependentActionReviewerFn,
  type IndependentReviewerInput,
  type IndependentReviewerResult,
};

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
    proposalId, input.ownerId.trim(), workspaceKey, workspaceRoot,
    input.origin, input.actorId.trim(), input.tool.trim(), input.capability,
    det.normalizedTarget, baseFileHash, argsDigest, input.targetSha.trim(),
    sanitizedImpact, policyVersion, det.decision, reviewerDecision, finalDecision,
    reasonCode, redactSecrets(reasonDetail, params.extraSecrets).slice(0, 400),
    reviewerModelId, expiresAt, now
  );

  recordAudit({
    proposalId, ownerId: input.ownerId, workspaceKey,
    eventKind: "proposal_evaluated", decision: finalDecision,
    reasonCode, detail: reasonDetail, extraSecrets: params.extraSecrets,
    nowMs: now, baseDataDir: input.baseDataDir,
  });

  const row = db.prepare("SELECT * FROM action_proposals WHERE proposal_id = ?").get(proposalId)!;
  return mapProposalRow(row);
}

/**
 * Issues a single-use human approval grant bound strictly to the exact proposal,
 * normalized argsDigest, targetSha, policyVersion, and expiry.
 * Cannot approve a `deny` or expired proposal.
 */
export function approveActionProposal(params: {
  proposalId: string; ownerId: string; workspaceRoot: string;
  approvedBy: string; decisionSource: "user" | "model" | "external_content";
  nowMs?: number; baseDataDir?: string;
}): { ok: true; grant: ActionGrantRecord } | { ok: false; status: number; error: string } {
  if (params.decisionSource !== "user") {
    return { ok: false, status: 403, error: "Only explicit human user decisions can approve actions." };
  }
  const proposal = getActionProposal(params);
  if (!proposal) {
    return { ok: false, status: 404, error: "Action proposal not found in this workspace scope." };
  }
  if (proposal.finalDecision === "deny") {
    return { ok: false, status: 403, error: `Denied action cannot be approved (${proposal.reasonCode}).` };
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
    grantId, proposal.proposalId, proposal.ownerId, proposal.workspaceKey,
    proposal.argsDigest, proposal.targetSha, proposal.policyVersion,
    params.approvedBy.trim(), proposal.expiresAt, now
  );

  recordAudit({
    proposalId: proposal.proposalId, ownerId: proposal.ownerId, workspaceKey: proposal.workspaceKey,
    eventKind: "human_approved", decision: "allow", reasonCode: "user_granted_single_use",
    detail: `Approved by ${params.approvedBy} for SHA ${proposal.targetSha}`,
    nowMs: now, baseDataDir: params.baseDataDir,
  });

  const row = db.prepare("SELECT * FROM action_grants WHERE grant_id = ?").get(grantId)!;
  return { ok: true, grant: mapGrantRow(row) };
}
