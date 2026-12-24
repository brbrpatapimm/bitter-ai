import "server-only";

import { evaluateCanonicalTurnOutcome } from "@/lib/chat/turn-outcome/decision";
import { inspectTeamArtifact } from "@/lib/workforce/team-board";
import { evaluateApprovalValidity } from "@/lib/workflow/review-loop-guard";

export type VerificationChangeClass = "backend" | "ui" | "native";

export type EvidenceRequirementKind =
  | "unit"
  | "negative_control"
  | "browser"
  | "dom"
  | "visual"
  | "native_build"
  | "native_smoke"
  | "lint"
  | "typecheck"
  | "build"
  | "other_check";

export interface VerificationPolicy {
  classes: VerificationChangeClass[];
  required: EvidenceRequirementKind[];
}

export interface TrustedVerificationEvidence {
  evidenceId: string;
  runner: string;
  kind: EvidenceRequirementKind;
  status: "passed" | "failed" | "skipped" | "blocked";
  exitCode: number | null;
  assertionsExecuted: number;
  assertionsSkipped: number;
  assertionsCountKnown?: boolean;
  consoleErrors?: number;
  patchFingerprint: string;
  generation: number;
  runId: string;
  controlId?: string;
  artifactIds?: string[];
  finishedAt: string;
}

export interface ManualVerificationAttestation {
  reviewerId: string;
  scope: string;
  recordedAt: string;
  note: string;
}

export interface UnifiedSurfaceStatus {
  status: "verified" | "failed" | "blocked" | "stale";
  allowMerge: boolean;
  label: string;
  reasons: string[];
}

export interface UnifiedVerificationVerdict {
  status: "verified" | "failed" | "blocked" | "stale";
  allowMerge: boolean;
  patchFingerprint: string;
  generation: number;
  reasons: string[];
  missingEvidence: EvidenceRequirementKind[];
  invalidatedEvidenceIds: string[];
  ignoredUntrustedEvidenceIds: string[];
  artifactErrors: string[];
  surfaces: {
    chat: UnifiedSurfaceStatus;
    board: UnifiedSurfaceStatus;
    workflow: UnifiedSurfaceStatus;
    mergeGate: UnifiedSurfaceStatus;
  };
  manualAttestation?: ManualVerificationAttestation | null;
}

const UNTRUSTED_RUNNERS = new Set([
  "model",
  "model_claim",
  "llm",
  "llm_self_report",
  "assistant",
  "author_claim",
]);

/**
 * Derives required evidence classes from an impact plan's change classes.
 * Cross-cutting changes inherit the union of all applicable requirements.
 */
export function deriveVerificationPolicy(
  classes: ReadonlyArray<VerificationChangeClass>
): VerificationPolicy {
  const uniqueClasses = Array.from(new Set(classes));
  const required = new Set<EvidenceRequirementKind>();

  if (uniqueClasses.length === 0 || uniqueClasses.includes("backend")) {
    required.add("unit");
    required.add("negative_control");
  }
  if (uniqueClasses.includes("ui")) {
    required.add("unit");
    required.add("negative_control");
    required.add("browser");
    required.add("dom");
    required.add("visual");
  }
  if (uniqueClasses.includes("native")) {
    required.add("native_build");
    required.add("native_smoke");
  }

  return {
    classes: uniqueClasses.length > 0 ? uniqueClasses : ["backend"],
    required: Array.from(required),
  };
}

/**
 * Fences late-arriving evidence responses from older generations or patch hashes
 * so stale successes/failures can never overwrite a newer verdict.
 */
export function partitionFreshVsStaleEvidence(
  evidenceList: ReadonlyArray<TrustedVerificationEvidence>,
  activePatchFingerprint: string,
  activeGeneration: number
): {
  fresh: TrustedVerificationEvidence[];
  stale: TrustedVerificationEvidence[];
  untrusted: TrustedVerificationEvidence[];
} {
  const fresh: TrustedVerificationEvidence[] = [];
  const stale: TrustedVerificationEvidence[] = [];
  const untrusted: TrustedVerificationEvidence[] = [];

  for (const ev of evidenceList) {
    if (UNTRUSTED_RUNNERS.has(ev.runner.trim().toLowerCase())) {
      untrusted.push(ev);
      continue;
    }
    if (ev.generation < activeGeneration || ev.patchFingerprint !== activePatchFingerprint) {
      stale.push(ev);
      continue;
    }
    fresh.push(ev);
  }
  return { fresh, stale, untrusted };
}

/**
 * Single authoritative verification decision consumed identically by chat, board,
 * workflow approval, and merge gate surfaces.
 */
export function evaluateUnifiedVerificationGate(params: {
  policy: VerificationPolicy;
  currentPatchFingerprint: string;
  currentGeneration: number;
  evidence: ReadonlyArray<TrustedVerificationEvidence>;
  reviewSucceeded: boolean;
  reviewIncomplete?: boolean;
  hasBlockingFindings?: boolean;
  reviewedPatchFingerprint?: string | null;
  oracleHash?: string | null;
  reviewedOracleHash?: string | null;
  artifactScope?: { ownerId: string; workspaceRoot: string; baseDataDir?: string };
  manualAttestation?: ManualVerificationAttestation | null;
}): UnifiedVerificationVerdict {
  const { fresh, stale, untrusted } = partitionFreshVsStaleEvidence(
    params.evidence,
    params.currentPatchFingerprint,
    params.currentGeneration
  );

  const reasons: string[] = [];
  const artifactErrors: string[] = [];
  const missingEvidence: EvidenceRequirementKind[] = [];
  const invalidatedEvidenceIds = stale.map((e) => e.evidenceId);
  const ignoredUntrustedEvidenceIds = untrusted.map((e) => e.evidenceId);

  let hasHardFailure = false;
  let hasStaleRequired = false;

  // Verify artifact existence and SHA-256 digest on disk for every fresh evidence item
  if (params.artifactScope) {
    for (const ev of fresh) {
      for (const artifactId of ev.artifactIds ?? []) {
        const check = inspectTeamArtifact({
          artifactId,
          ownerId: params.artifactScope.ownerId,
          workspaceRoot: params.artifactScope.workspaceRoot,
          baseDataDir: params.artifactScope.baseDataDir,
        });
        if (!check.ok) {
          artifactErrors.push(`${artifactId}: ${check.error}`);
          hasHardFailure = true;
        } else if (!check.available) {
          artifactErrors.push(`${artifactId}: ${check.reason}`);
          hasHardFailure = true;
        }
      }
    }
  }

  for (const reqKind of params.policy.required) {
    const candidates = fresh.filter((e) => e.kind === reqKind);
    if (candidates.length === 0) {
      missingEvidence.push(reqKind);
      if (stale.some((e) => e.kind === reqKind)) {
        hasStaleRequired = true;
      }
      reasons.push(`Missing fresh ${reqKind} evidence for current patch hash.`);
      continue;
    }

    // Use the latest finishedAt record for this evidence kind inside the active generation/hash
    const latest = [...candidates].sort((a, b) =>
      b.finishedAt.localeCompare(a.finishedAt)
    )[0];

    if (latest.status === "failed" || (latest.exitCode !== null && latest.exitCode !== 0)) {
      hasHardFailure = true;
      reasons.push(`${reqKind} failed (exitCode=${latest.exitCode ?? "null"}).`);
    } else if (latest.status === "blocked") {
      reasons.push(`${reqKind} is blocked.`);
    } else if (latest.status === "skipped") {
      reasons.push(`${reqKind} was skipped.`);
    } else if (latest.assertionsCountKnown === false) {
      hasHardFailure = true;
      reasons.push(
        `${reqKind} assertion count is unknown; structured runner test count is required.`
      );
    } else if (
      latest.assertionsExecuted <= 0 ||
      latest.assertionsSkipped >= latest.assertionsExecuted
    ) {
      hasHardFailure = true;
      reasons.push(
        `${reqKind} produced zero executed assertions or skipped all assertions (${latest.assertionsExecuted} executed, ${latest.assertionsSkipped} skipped).`
      );
    } else if ((latest.consoleErrors ?? 0) > 0) {
      hasHardFailure = true;
      reasons.push(`${reqKind} recorded ${latest.consoleErrors} console error(s).`);
    }
  }

  if (artifactErrors.length > 0) {
    reasons.push(...artifactErrors);
  }

  const verifyStatusForApproval: "pending" | "passed" | "failed" | "skipped" = hasHardFailure
    ? "failed"
    : missingEvidence.length > 0 || reasons.length > 0
      ? "pending"
      : "passed";

  const approvalCheck = evaluateApprovalValidity({
    reviewSucceeded: params.reviewSucceeded,
    reviewIncomplete: params.reviewIncomplete,
    hasBlockingFindings: Boolean(params.hasBlockingFindings),
    verifyStatus: verifyStatusForApproval,
    currentPatchFingerprint: params.currentPatchFingerprint,
    reviewedPatchFingerprint: params.reviewedPatchFingerprint,
    verifiedPatchFingerprint:
      verifyStatusForApproval === "passed" ? params.currentPatchFingerprint : null,
    oracleHash: params.oracleHash,
    reviewedOracleHash: params.reviewedOracleHash,
  });

  if (!approvalCheck.allowed) {
    for (const r of approvalCheck.reasons) {
      if (!reasons.includes(r)) reasons.push(r);
    }
  }

  // Reconcile with Bitter's canonical turn outcome evaluator (manual attestation NEVER turns failed -> passed)
  const turnOutcome = evaluateCanonicalTurnOutcome({
    taskKind: "verify",
    effectiveAppliedCount: 1,
    verificationFailed: hasHardFailure,
    blockedReason:
      !hasHardFailure && !approvalCheck.allowed
        ? reasons[0] || "Verification evidence incomplete."
        : null,
    verification: {
      status: verifyStatusForApproval,
      command: "unified-verification-gate",
      exitCode: hasHardFailure ? 1 : verifyStatusForApproval === "passed" ? 0 : null,
      ranAt: new Date().toISOString(),
      kind: "auto",
      stale: hasStaleRequired || approvalCheck.staleReview || approvalCheck.staleOracle,
      reason: reasons[0] ?? null,
    },
  });

  const finalStatus: UnifiedVerificationVerdict["status"] = hasHardFailure
    ? "failed"
    : hasStaleRequired || approvalCheck.staleReview || approvalCheck.staleOracle
      ? "stale"
      : approvalCheck.allowed && turnOutcome.status === "verified"
        ? "verified"
        : "blocked";

  const allowMerge = finalStatus === "verified";
  const label =
    finalStatus === "verified"
      ? "Verified"
      : finalStatus === "failed"
        ? "Failed"
        : finalStatus === "stale"
          ? "Stale"
          : "Blocked";

  const surface: UnifiedSurfaceStatus = {
    status: finalStatus,
    allowMerge,
    label,
    reasons,
  };

  return {
    status: finalStatus,
    allowMerge,
    patchFingerprint: params.currentPatchFingerprint,
    generation: params.currentGeneration,
    reasons,
    missingEvidence,
    invalidatedEvidenceIds,
    ignoredUntrustedEvidenceIds,
    artifactErrors,
    surfaces: {
      chat: { ...surface },
      board: { ...surface },
      workflow: { ...surface },
      mergeGate: { ...surface },
    },
    ...(params.manualAttestation ? { manualAttestation: params.manualAttestation } : {}),
  };
}
