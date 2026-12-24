import "server-only";

import crypto from "node:crypto";
import type { ParsedVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import {
  deriveVerificationPolicy,
  evaluateUnifiedVerificationGate,
  type EvidenceRequirementKind,
  type TrustedVerificationEvidence,
  type UnifiedVerificationVerdict,
  type VerificationChangeClass,
  type VerificationPolicy,
} from "@/lib/testing/verification-gate";

export interface WorkflowMergeDecision {
  decisionId: string;
  status: UnifiedVerificationVerdict["status"];
  allowMerge: boolean;
  policy: VerificationPolicy;
  changeClasses: VerificationChangeClass[];
  patchFingerprint: string;
  generation: number;
  reasons: string[];
  missingEvidence: EvidenceRequirementKind[];
  evidenceIds: string[];
  verdict: UnifiedVerificationVerdict;
}

const UI_FILE_RE =
  /(?:\.(?:tsx|jsx|css|scss|sass|less|html)$|^(?:components|app)\/.*\.(?:tsx|jsx|css)$|^public\/)/i;
const NATIVE_FILE_RE = /(?:^src-tauri\/|\.(?:rs|nsh)$)/i;

/**
 * Derives canonical verification change classes from actual changed workspace paths.
 */
export function classifyWorkflowChangeClasses(
  changedFiles: ReadonlyArray<string>
): VerificationChangeClass[] {
  const classes = new Set<VerificationChangeClass>();
  for (const raw of changedFiles) {
    const p = raw.trim().replace(/\\/g, "/");
    if (!p) continue;
    if (UI_FILE_RE.test(p)) {
      classes.add("ui");
    } else if (NATIVE_FILE_RE.test(p)) {
      classes.add("native");
    } else {
      classes.add("backend");
    }
  }
  return classes.size > 0 ? Array.from(classes) : ["backend"];
}

const NEGATIVE_TEST_NAME_RE =
  /\b(?:reject|rejects|rejected|throw|throws|invalid|error|errors|deny|denied|forbid|forbidden|block|blocked|negative|unauthorized|conflict|stale|missing|refuse|refuses|guard|guards|401|403|409)\b/i;

/**
 * Extracts real passing negative-control test case names from structured test runner output
 * (node --test TAP/spec, Vitest, Jest). Skipped/todo/failed lines are never counted.
 */
export function extractPassingNegativeControlTests(rawOutput: string): string[] {
  if (!rawOutput) return [];
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of rawOutput.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /#\s*(?:SKIP|TODO)\b/i.test(line)) continue;
    let name: string | null = null;
    const tapMatch = /^ok\s+\d+\s+-\s+(.+)$/i.exec(line);
    const specMatch = /^[✔✓]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?\s*m?s\))?$/.exec(line);
    if (tapMatch) name = tapMatch[1].trim();
    else if (specMatch) name = specMatch[1].trim();
    if (!name) continue;
    if (NEGATIVE_TEST_NAME_RE.test(name) && !seen.has(name)) {
      seen.add(name);
      matched.push(name);
    }
  }
  return matched;
}

/**
 * Converts actual project verification runner output into a TrustedVerificationEvidence record.
 * - Classifies lint/typecheck/build/shell accurately — NEVER labels them as `unit`.
 * - Never fabricates `assertionsExecuted: 1` when a test runner's assertion count is unknown.
 */
export function buildUnitEvidenceFromStageResult(params: {
  runId: string;
  patchFingerprint: string;
  generation: number;
  verifyCommand: string;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  exitCode: number | null;
  parsed: ParsedVerificationOutput;
  finishedAt?: string;
}): TrustedVerificationEvidence {
  const category = params.parsed.commandCategory;
  const kind: EvidenceRequirementKind =
    category === "test"
      ? "unit"
      : category === "lint"
        ? "lint"
        : category === "typecheck"
          ? "typecheck"
          : category === "build"
            ? "build"
            : "other_check";

  const counts = params.parsed.testCounts;
  const passed = counts.passed ?? 0;
  const failed = counts.failed ?? 0;
  const skipped = counts.skipped ?? 0;
  const explicitExecuted = passed + failed;
  const hasExplicitCount =
    kind === "unit" &&
    (counts.passed !== null || counts.failed !== null || counts.total !== null);

  const assertionsExecuted =
    kind !== "unit" || params.parsed.zeroTestsDetected || params.parsed.allTestsSkipped
      ? 0
      : explicitExecuted;
  const assertionsCountKnown =
    kind === "unit"
      ? params.parsed.zeroTestsDetected || params.parsed.allTestsSkipped
        ? true
        : hasExplicitCount && explicitExecuted > 0
      : false;

  const status: TrustedVerificationEvidence["status"] =
    params.verifyStatus === "passed"
      ? "passed"
      : params.verifyStatus === "skipped"
        ? "skipped"
        : params.verifyStatus === "pending"
          ? "blocked"
          : "failed";
  const finishedAt = params.finishedAt ?? new Date().toISOString();
  const evidenceId = `ev_${kind}_${crypto
    .createHash("sha256")
    .update(`${params.runId}|${params.patchFingerprint}|${params.generation}|${params.verifyCommand}|${finishedAt}`)
    .digest("hex")
    .slice(0, 12)}`;

  return {
    evidenceId,
    runner: params.verifyCommand.trim() || "verify:auto",
    kind,
    status,
    exitCode: params.exitCode,
    assertionsExecuted,
    assertionsSkipped: skipped,
    assertionsCountKnown,
    consoleErrors: 0,
    patchFingerprint: params.patchFingerprint,
    generation: params.generation,
    runId: params.runId,
    artifactIds: [],
    finishedAt,
  };
}

/**
 * Derives genuine `negative_control` evidence strictly from actual passing negative/rejection
 * test cases executed in the runner output. Returns null when no negative-control test ran.
 */
export function buildNegativeControlEvidenceFromStageResult(params: {
  runId: string;
  patchFingerprint: string;
  generation: number;
  verifyCommand: string;
  rawOutput: string;
  exitCode: number | null;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  finishedAt?: string;
}): TrustedVerificationEvidence | null {
  if (params.verifyStatus !== "passed" || params.exitCode !== 0) return null;
  const matchedTests = extractPassingNegativeControlTests(params.rawOutput);
  if (matchedTests.length === 0) return null;

  const finishedAt = params.finishedAt ?? new Date().toISOString();
  const evidenceId = `ev_neg_${crypto
    .createHash("sha256")
    .update(
      `${params.runId}|${params.patchFingerprint}|${params.generation}|${params.verifyCommand}|${matchedTests.join("|")}|${finishedAt}`
    )
    .digest("hex")
    .slice(0, 12)}`;

  return {
    evidenceId,
    runner: `${params.verifyCommand.trim() || "verify:auto"}#negative_control`,
    kind: "negative_control",
    status: "passed",
    exitCode: 0,
    assertionsExecuted: matchedTests.length,
    assertionsSkipped: 0,
    assertionsCountKnown: true,
    consoleErrors: 0,
    patchFingerprint: params.patchFingerprint,
    generation: params.generation,
    runId: params.runId,
    artifactIds: [],
    finishedAt,
  };
}

export function normalizeStoredEvidence(raw: unknown): TrustedVerificationEvidence[] {
  if (!Array.isArray(raw)) return [];
  const out: TrustedVerificationEvidence[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.evidenceId === "string" &&
      typeof rec.runner === "string" &&
      typeof rec.kind === "string" &&
      typeof rec.status === "string" &&
      typeof rec.patchFingerprint === "string" &&
      typeof rec.generation === "number" &&
      typeof rec.runId === "string" &&
      typeof rec.finishedAt === "string"
    ) {
      out.push({
        evidenceId: rec.evidenceId,
        runner: rec.runner,
        kind: rec.kind as EvidenceRequirementKind,
        status: rec.status as TrustedVerificationEvidence["status"],
        exitCode: typeof rec.exitCode === "number" ? rec.exitCode : null,
        assertionsExecuted: Number(rec.assertionsExecuted ?? 0),
        assertionsSkipped: Number(rec.assertionsSkipped ?? 0),
        ...(typeof rec.assertionsCountKnown === "boolean"
          ? { assertionsCountKnown: rec.assertionsCountKnown }
          : {}),
        consoleErrors: typeof rec.consoleErrors === "number" ? rec.consoleErrors : 0,
        patchFingerprint: rec.patchFingerprint,
        generation: rec.generation,
        runId: rec.runId,
        artifactIds: Array.isArray(rec.artifactIds) ? rec.artifactIds.map(String) : [],
        finishedAt: rec.finishedAt,
      });
    }
  }
  return out;
}

/**
 * Single authoritative workflow verification & merge decision shared across
 * verification stage, approval gate, and locked Git merge handler (auto & manual).
 */
export function evaluateWorkflowMergeDecision(params: {
  runId: string;
  changedFiles: ReadonlyArray<string>;
  currentPatchFingerprint: string;
  currentGeneration: number;
  expectedGeneration?: number | null;
  evidence: ReadonlyArray<TrustedVerificationEvidence>;
  reviewSucceeded: boolean;
  reviewIncomplete?: boolean;
  hasBlockingFindings: boolean;
  reviewedPatchFingerprint?: string | null;
  verifiedPatchFingerprint?: string | null;
  oracleHash?: string | null;
  reviewedOracleHash?: string | null;
  hasUnknownMandatoryClaims?: boolean;
  contradictedClaimIds?: ReadonlyArray<string>;
  echoedAuthorClaimIds?: ReadonlyArray<string>;
  evidenceReviewApproved?: boolean;
  evidenceReviewReasons?: ReadonlyArray<string>;
  artifactScope?: { ownerId: string; workspaceRoot: string; baseDataDir?: string };
}): WorkflowMergeDecision {
  const changeClasses = classifyWorkflowChangeClasses(params.changedFiles);
  const policy = deriveVerificationPolicy(changeClasses);
  const extraReasons: string[] = [];

  if (params.changedFiles.length === 0) {
    extraReasons.push("Cannot approve merge: patch has zero changed files.");
  }
  if (
    typeof params.expectedGeneration === "number" &&
    params.expectedGeneration !== params.currentGeneration
  ) {
    extraReasons.push(
      `Approval generation mismatch (expected ${params.expectedGeneration}, active ${params.currentGeneration}).`
    );
  }
  if (
    params.verifiedPatchFingerprint &&
    params.verifiedPatchFingerprint !== params.currentPatchFingerprint
  ) {
    extraReasons.push("Verification fingerprint does not match the current worktree patch.");
  }
  if ((params.contradictedClaimIds?.length ?? 0) > 0) {
    extraReasons.push(
      `Independent verifier contradicted mandatory claim(s): ${params.contradictedClaimIds!.join(", ")}.`
    );
  }
  if ((params.echoedAuthorClaimIds?.length ?? 0) > 0) {
    extraReasons.push(
      `Review claim(s) rely only on author assertion without independent evidence: ${params.echoedAuthorClaimIds!.join(", ")}.`
    );
  }
  if (params.hasUnknownMandatoryClaims) {
    extraReasons.push("One or more mandatory review claims remain unknown or unverified.");
  }
  if (params.evidenceReviewApproved === false) {
    if (params.evidenceReviewReasons && params.evidenceReviewReasons.length > 0) {
      for (const r of params.evidenceReviewReasons) extraReasons.push(r);
    } else {
      extraReasons.push("Evidence-based review verdict did not approve this snapshot.");
    }
  }

  const verdict = evaluateUnifiedVerificationGate({
    policy,
    currentPatchFingerprint: params.currentPatchFingerprint,
    currentGeneration: params.currentGeneration,
    evidence: params.evidence,
    reviewSucceeded: params.reviewSucceeded,
    reviewIncomplete: params.reviewIncomplete,
    hasBlockingFindings: params.hasBlockingFindings,
    reviewedPatchFingerprint: params.reviewedPatchFingerprint,
    oracleHash: params.oracleHash,
    reviewedOracleHash: params.reviewedOracleHash,
    artifactScope: params.artifactScope,
  });

  const mergedReasons = [...verdict.reasons];
  for (const r of extraReasons) {
    if (!mergedReasons.includes(r)) mergedReasons.push(r);
  }

  const generationStale =
    typeof params.expectedGeneration === "number" &&
    params.expectedGeneration !== params.currentGeneration;
  const fingerprintStale =
    Boolean(params.verifiedPatchFingerprint) &&
    params.verifiedPatchFingerprint !== params.currentPatchFingerprint;

  const finalStatus: UnifiedVerificationVerdict["status"] =
    verdict.status === "failed"
      ? "failed"
      : generationStale || fingerprintStale || verdict.status === "stale"
        ? "stale"
        : extraReasons.length > 0
          ? "blocked"
          : verdict.status;

  const allowMerge = finalStatus === "verified" && verdict.allowMerge && extraReasons.length === 0;
  const evidenceIds = params.evidence.map((e) => e.evidenceId);
  const decisionId = `dec_${crypto
    .createHash("sha256")
    .update(
      `${params.runId}|${params.currentPatchFingerprint}|${params.currentGeneration}|${finalStatus}|${evidenceIds.join(",")}`
    )
    .digest("hex")
    .slice(0, 16)}`;

  const label =
    finalStatus === "verified"
      ? "Verified"
      : finalStatus === "failed"
        ? "Failed"
        : finalStatus === "stale"
          ? "Stale"
          : "Blocked";

  const surface = { status: finalStatus, allowMerge, label, reasons: mergedReasons };
  const reconciledVerdict: UnifiedVerificationVerdict = {
    ...verdict,
    status: finalStatus,
    allowMerge,
    reasons: mergedReasons,
    surfaces: {
      chat: { ...surface },
      board: { ...surface },
      workflow: { ...surface },
      mergeGate: { ...surface },
    },
  };

  return {
    decisionId,
    status: finalStatus,
    allowMerge,
    policy,
    changeClasses,
    patchFingerprint: params.currentPatchFingerprint,
    generation: params.currentGeneration,
    reasons: mergedReasons,
    missingEvidence: verdict.missingEvidence,
    evidenceIds,
    verdict: reconciledVerdict,
  };
}
