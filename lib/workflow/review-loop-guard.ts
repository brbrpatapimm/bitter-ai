import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { WorkflowReviewFinding } from "@/lib/types";

export type ReviewFindingCategory =
  | "bug"
  | "security"
  | "edge_case"
  | "regression"
  | "type"
  | "logic";

export interface ValidatedReviewResult {
  findings: WorkflowReviewFinding[];
  rejectedClaims: Array<{ finding: WorkflowReviewFinding; reason: string }>;
  duplicatesMerged: number;
  reviewIncomplete: boolean;
  incompleteReason: string | null;
}

export interface IndependentReviewPromptResult {
  prompt: string;
  patchFingerprint: string;
  sameModelWarning: boolean;
  coderModel: string | null;
  reviewerModel: string | null;
}

export type LoopStopReason =
  | "continue"
  | "resolved"
  | "identical_patch"
  | "oscillation"
  | "stagnation"
  | "severe_regression"
  | "max_rounds_reached"
  | "budget_exhausted"
  | "review_incomplete";

export interface LoopRoundSnapshot {
  round: number;
  patchFingerprint: string;
  failureSignature: string;
  openFindingsKey: string;
  blockingCount: number;
  criticalCount: number;
}

export interface ApprovalValidityInput {
  reviewSucceeded: boolean;
  reviewIncomplete?: boolean;
  hasBlockingFindings: boolean;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  currentPatchFingerprint: string;
  reviewedPatchFingerprint?: string | null;
  verifiedPatchFingerprint?: string | null;
  approvedPatchFingerprint?: string | null;
  targetBranchMatches?: boolean;
  policyAllowed?: boolean;
  separateEvaluatorFailed?: boolean;
  oracleHash?: string | null;
  reviewedOracleHash?: string | null;
  hasUnknownMandatoryClaims?: boolean;
}

export interface ApprovalValidityResult {
  allowed: boolean;
  staleReview: boolean;
  staleVerification: boolean;
  staleApproval: boolean;
  staleOracle?: boolean;
  reasons: string[];
}

export type ReviewClaimStatus = "supported" | "contradicted" | "unknown";

export interface ReviewClaim {
  id: string;
  statement: string;
  mandatory: boolean;
  source: "independent_verifier" | "author_claim" | "diff_check";
  version: string;
  testMethod: string;
  status: ReviewClaimStatus;
  counterexample?: string | null;
}

export interface EvidenceReviewVerdict {
  approved: boolean;
  reasons: string[];
  unknownMandatoryClaimIds: string[];
  contradictedClaimIds: string[];
  echoedAuthorClaimIds: string[];
  recheckOnlyFiles: string[];
  staleOracle: boolean;
  stalePatch: boolean;
}

import type { PatchManifestEntry } from "@/lib/workflow/types";

export const CURRENT_PATCH_FINGERPRINT_VERSION = 2;

export function isVersionedPatchFingerprint(fp?: string | null): boolean {
  return typeof fp === "string" && /^v2:[0-9a-f]{24}$/.test(fp.trim());
}

export function computePatchFingerprint(params: {
  changedFiles: ReadonlyArray<string>;
  diffPreview: string;
  baseSha?: string | null;
  patchManifest?: ReadonlyArray<PatchManifestEntry>;
  manifestComplete?: boolean;
}): string {
  if (params.manifestComplete === false) {
    return "incomplete:untrusted";
  }
  if (params.patchManifest && params.patchManifest.length > 0) {
    const canonicalEntries = [...params.patchManifest]
      .map((e) => ({
        path: e.path.trim().replace(/\\/g, "/"),
        operation: e.operation,
        staged: Boolean(e.staged),
        unstaged: Boolean(e.unstaged),
        renameFrom: e.renameFrom ? e.renameFrom.trim().replace(/\\/g, "/") : null,
        mode: e.mode,
        isBinary: Boolean(e.isBinary),
        bytesSha256: e.bytesSha256 ?? null,
        stagedSha256: e.stagedSha256 ?? null,
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
    const payload = JSON.stringify({
      version: CURRENT_PATCH_FINGERPRINT_VERSION,
      baseSha: params.baseSha?.trim() || "",
      entries: canonicalEntries,
    });
    return `v2:${crypto.createHash("sha256").update(payload).digest("hex").slice(0, 24)}`;
  }
  const normalizedFiles = [...params.changedFiles]
    .map((f) => f.trim().replace(/\\/g, "/"))
    .filter(Boolean)
    .sort();
  const payload = JSON.stringify({
    baseSha: params.baseSha?.trim() || "",
    files: normalizedFiles,
    diff: params.diffPreview || "",
  });
  return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 24);
}

/**
 * Builds an independent, read-only reviewer prompt bound to the exact diff & baseline
 * without forwarding coder self-claims. Flags same-model usage explicitly.
 */
export function buildIndependentReviewPrompt(params: {
  taskPrompt: string;
  constraints?: ReadonlyArray<string>;
  changedFiles: ReadonlyArray<string>;
  diffPreview: string;
  baseSha?: string | null;
  patchManifest?: ReadonlyArray<PatchManifestEntry>;
  manifestComplete?: boolean;
  verifySummary?: string | null;
  coderModel?: string | null;
  reviewerModel?: string | null;
}): IndependentReviewPromptResult {
  const patchFingerprint = computePatchFingerprint({
    changedFiles: params.changedFiles,
    diffPreview: params.diffPreview,
    baseSha: params.baseSha,
    patchManifest: params.patchManifest,
    manifestComplete: params.manifestComplete,
  });

  const coderNorm = params.coderModel?.trim().toLowerCase() || null;
  const reviewerNorm = params.reviewerModel?.trim().toLowerCase() || null;
  const sameModelWarning = Boolean(coderNorm && reviewerNorm && coderNorm === reviewerNorm);

  const constraintsBlock =
    params.constraints && params.constraints.length > 0
      ? `Active constraints:\n${params.constraints.map((c) => `- ${c}`).join("\n")}`
      : "Active constraints: Preserve public API, avoid regressions, keep edits scoped.";

  const lines = [
    "Perform an independent, read-only adversarial review of the actual patch below. Do NOT rely on coder claims; verify against the diff and workspace files directly.",
    `Task: ${params.taskPrompt}`,
    constraintsBlock,
    `Baseline SHA: ${params.baseSha?.trim() || "(current HEAD)"} | Patch fingerprint: ${patchFingerprint}`,
    `Changed files (${params.changedFiles.length}): ${params.changedFiles.join(", ") || "(none)"}`,
    params.verifySummary ? `Latest verification evidence: ${params.verifySummary}` : null,
    `Diff:\n\`\`\`diff\n${params.diffPreview.slice(0, 14_000)}\n\`\`\``,
    "Report ONLY reproducible bugs, security flaws, broken edge cases, or type/logic regressions (zero style nits). Test your strongest failure hypothesis against the diff.",
    "Every finding MUST include severity, category, impact, valid file path and line, concrete evidence, reproduction steps, fix, and doneCriteria.",
    "Return a concise summary plus a fenced ```json block:",
    '{"summary":"...","findings":[{"severity":"critical|high|medium|low","category":"bug|security|edge_case|regression|type|logic","impact":"...","file":"path","line":10,"issue":"...","evidence":"...","repro":"...","fix":"...","doneCriteria":"..."}]}',
  ].filter((part): part is string => Boolean(part));

  return {
    prompt: lines.join("\n\n"),
    patchFingerprint,
    sameModelWarning,
    coderModel: params.coderModel?.trim() || null,
    reviewerModel: params.reviewerModel?.trim() || null,
  };
}

function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

function isFileValidInSnapshot(params: {
  file: string;
  line?: number;
  changedFiles: ReadonlyArray<string>;
  workCwd?: string | null;
}): { valid: boolean; reason?: string } {
  const norm = normalizePath(params.file);
  if (!norm || norm === "workspace") {
    return { valid: false, reason: "Missing concrete file path." };
  }
  if (norm.startsWith("..") || path.isAbsolute(norm)) {
    return { valid: false, reason: `Invalid out-of-workspace path "${params.file}".` };
  }

  const changedSet = new Set(params.changedFiles.map((f) => normalizePath(f).toLowerCase()));
  const inChanged = changedSet.has(norm.toLowerCase());

  if (params.workCwd) {
    const root = path.resolve(params.workCwd);
    const abs = path.resolve(root, norm);
    const rel = path.relative(root, abs);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return { valid: false, reason: `Path "${params.file}" escapes worktree root.` };
    }
    if (!fs.existsSync(abs)) {
      if (!inChanged) {
        return { valid: false, reason: `File "${norm}" does not exist in snapshot.` };
      }
      // File may have been deleted in diff; allow if line not out of range
      return { valid: true };
    }
    if (typeof params.line === "number" && Number.isFinite(params.line)) {
      try {
        const content = fs.readFileSync(abs, "utf8");
        const totalLines = content.split(/\r?\n/).length;
        if (params.line < 1 || params.line > totalLines) {
          return {
            valid: false,
            reason: `Line ${params.line} is outside "${norm}" (1..${totalLines}).`,
          };
        }
      } catch {
        return { valid: false, reason: `Unable to read "${norm}" for line validation.` };
      }
    }
    return { valid: true };
  }

  if (changedSet.size > 0 && !inChanged) {
    return { valid: false, reason: `File "${norm}" is not in changed snapshot files.` };
  }
  return { valid: true };
}

/**
 * Validates reviewer findings against the snapshot, rejects claims without valid
 * location or evidence (when strictEvidence is enabled), and merges duplicates.
 */
export function validateStructuredReviewFindings(params: {
  findings: ReadonlyArray<WorkflowReviewFinding>;
  changedFiles: ReadonlyArray<string>;
  workCwd?: string | null;
  reviewIncomplete?: boolean;
  incompleteReason?: string | null;
  requireEvidence?: boolean;
}): ValidatedReviewResult {
  if (params.reviewIncomplete) {
    return {
      findings: [],
      rejectedClaims: [],
      duplicatesMerged: 0,
      reviewIncomplete: true,
      incompleteReason: params.incompleteReason || "Reviewer output was incomplete or invalid.",
    };
  }

  const dedupMap = new Map<string, WorkflowReviewFinding>();
  const rejectedClaims: Array<{ finding: WorkflowReviewFinding; reason: string }> = [];
  let duplicatesMerged = 0;

  const severityRank: Record<WorkflowReviewFinding["severity"], number> = {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
  };

  for (const raw of params.findings) {
    const loc = isFileValidInSnapshot({
      file: raw.file,
      line: raw.line,
      changedFiles: params.changedFiles,
      workCwd: params.workCwd,
    });
    if (!loc.valid) {
      rejectedClaims.push({ finding: raw, reason: loc.reason || "Invalid location." });
      continue;
    }

    if (params.requireEvidence) {
      const hasEvidence = Boolean(raw.evidence && raw.evidence.trim().length >= 6);
      const hasRepro = Boolean(raw.repro && raw.repro.trim().length >= 6);
      if (!hasEvidence && !hasRepro) {
        rejectedClaims.push({
          finding: raw,
          reason: "Finding rejected: missing concrete evidence or reproduction steps.",
        });
        continue;
      }
    }

    const normFile = normalizePath(raw.file);
    const issueKey = raw.issue
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .slice(0, 80);
    const dedupKey = `${normFile.toLowerCase()}#${raw.line ?? 0}#${issueKey}`;
    const existing = dedupMap.get(dedupKey);
    if (existing) {
      duplicatesMerged += 1;
      if (severityRank[raw.severity] > severityRank[existing.severity]) {
        dedupMap.set(dedupKey, {
          ...existing,
          ...raw,
          file: normFile,
          verifiedLocation: true,
        });
      }
      continue;
    }

    dedupMap.set(dedupKey, {
      ...raw,
      file: normFile,
      verifiedLocation: true,
    });
  }

  // Sort reproducible blockers first (critical -> high -> medium -> low)
  const findings = Array.from(dedupMap.values()).sort(
    (a, b) => severityRank[b.severity] - severityRank[a.severity]
  );

  return {
    findings,
    rejectedClaims,
    duplicatesMerged,
    reviewIncomplete: false,
    incompleteReason: null,
  };
}

export function buildOpenFindingsKey(findings: ReadonlyArray<WorkflowReviewFinding>): string {
  return findings
    .filter((f) => !f.resolved && (f.severity === "critical" || f.severity === "high"))
    .map(
      (f) =>
        `${f.severity}:${normalizePath(f.file).toLowerCase()}:${f.line ?? 0}:${f.issue
          .toLowerCase()
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 60)}`
    )
    .sort()
    .join("|");
}

export function buildFailureSignature(params: {
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  verifyCommand?: string | null;
  verifyOutput?: string | null;
}): string {
  if (params.verifyStatus === "passed") return "verify:passed";
  if (params.verifyStatus === "skipped") return "verify:skipped";
  if (params.verifyStatus === "pending") return "verify:pending";
  const normalizedOut = (params.verifyOutput || "")
    .replace(/\b\d+ms\b/g, "<ms>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  const digest = crypto
    .createHash("sha256")
    .update(`${params.verifyCommand || ""}|${normalizedOut}`)
    .digest("hex")
    .slice(0, 16);
  return `verify:failed:${digest}`;
}

/**
 * Tracks auto-fix rounds separately from provider retries and enforces deterministic
 * stop conditions: identical patch, A -> B -> A oscillation, stagnation, severe
 * regression, max rounds, or budget exhaustion.
 */
export class ReviewFixLoopTracker {
  private readonly maxRounds: number;
  private readonly maxProviderRetries: number;
  private readonly maxBudgetCalls: number | null;
  private readonly history: LoopRoundSnapshot[] = [];
  private readonly seenPatches = new Set<string>();
  private readonly seenTuples = new Set<string>();
  private autoFixRounds = 0;
  private providerRetries = 0;
  private totalCalls = 0;

  constructor(options?: {
    maxRounds?: number;
    maxProviderRetries?: number;
    maxBudgetCalls?: number | null;
  }) {
    this.maxRounds = Math.max(0, Math.floor(options?.maxRounds ?? 2));
    this.maxProviderRetries = Math.max(0, Math.floor(options?.maxProviderRetries ?? 2));
    this.maxBudgetCalls =
      typeof options?.maxBudgetCalls === "number" && Number.isFinite(options.maxBudgetCalls)
        ? Math.max(1, Math.floor(options.maxBudgetCalls))
        : null;
  }

  recordProviderRetry(): { allowed: boolean; providerRetries: number; maxProviderRetries: number } {
    this.providerRetries += 1;
    this.totalCalls += 1;
    const withinRetryCap = this.providerRetries <= this.maxProviderRetries;
    const withinBudget = this.maxBudgetCalls === null || this.totalCalls <= this.maxBudgetCalls;
    return {
      allowed: withinRetryCap && withinBudget,
      providerRetries: this.providerRetries,
      maxProviderRetries: this.maxProviderRetries,
    };
  }

  evaluateRound(input: {
    patchFingerprint: string;
    failureSignature: string;
    findings: ReadonlyArray<WorkflowReviewFinding>;
    reviewIncomplete?: boolean;
    verifyPassed: boolean;
    callsSpentThisRound?: number;
  }): {
    shouldContinue: boolean;
    stopReason: LoopStopReason;
    message: string;
    autoFixRounds: number;
    providerRetries: number;
    snapshot: LoopRoundSnapshot;
  } {
    this.totalCalls += Math.max(0, Math.floor(input.callsSpentThisRound ?? 1));
    const blocking = input.findings.filter(
      (f) => !f.resolved && (f.severity === "critical" || f.severity === "high")
    );
    const criticalCount = blocking.filter((f) => f.severity === "critical").length;
    const openFindingsKey = buildOpenFindingsKey(input.findings);

    const snapshot: LoopRoundSnapshot = {
      round: this.history.length,
      patchFingerprint: input.patchFingerprint,
      failureSignature: input.failureSignature,
      openFindingsKey,
      blockingCount: blocking.length,
      criticalCount,
    };

    if (input.reviewIncomplete) {
      this.history.push(snapshot);
      return {
        shouldContinue: false,
        stopReason: "review_incomplete",
        message: "Review incomplete (empty, malformed, or timed-out response); merge gate remains closed.",
        autoFixRounds: this.autoFixRounds,
        providerRetries: this.providerRetries,
        snapshot,
      };
    }

    if (blocking.length === 0 && input.verifyPassed) {
      this.history.push(snapshot);
      return {
        shouldContinue: false,
        stopReason: "resolved",
        message: "Review clean and verification passed.",
        autoFixRounds: this.autoFixRounds,
        providerRetries: this.providerRetries,
        snapshot,
      };
    }

    const prev = this.history[this.history.length - 1];
    const tupleKey = `${snapshot.patchFingerprint}||${snapshot.failureSignature}||${snapshot.openFindingsKey}`;

    if (prev) {
      if (snapshot.patchFingerprint === prev.patchFingerprint) {
        this.history.push(snapshot);
        return {
          shouldContinue: false,
          stopReason: "identical_patch",
          message: "Auto-fix produced an identical patch fingerprint; stopping to avoid no-op loop.",
          autoFixRounds: this.autoFixRounds,
          providerRetries: this.providerRetries,
          snapshot,
        };
      }

      if (this.seenPatches.has(snapshot.patchFingerprint) || this.seenTuples.has(tupleKey)) {
        this.history.push(snapshot);
        return {
          shouldContinue: false,
          stopReason: "oscillation",
          message: "Auto-fix oscillated back to an earlier patch state (A -> B -> A); stopping cleanly.",
          autoFixRounds: this.autoFixRounds,
          providerRetries: this.providerRetries,
          snapshot,
        };
      }

      if (
        snapshot.failureSignature === prev.failureSignature &&
        snapshot.openFindingsKey === prev.openFindingsKey &&
        snapshot.blockingCount >= prev.blockingCount
      ) {
        this.history.push(snapshot);
        return {
          shouldContinue: false,
          stopReason: "stagnation",
          message: "Repeated failure signature and blocking findings without progress; stopping auto-fix.",
          autoFixRounds: this.autoFixRounds,
          providerRetries: this.providerRetries,
          snapshot,
        };
      }

      const severeRegression =
        (prev.criticalCount === 0 && snapshot.criticalCount > 0) ||
        snapshot.blockingCount >= prev.blockingCount + 2;
      if (severeRegression) {
        this.history.push(snapshot);
        return {
          shouldContinue: false,
          stopReason: "severe_regression",
          message: `Auto-fix introduced a severe regression (blocking findings ${prev.blockingCount} -> ${snapshot.blockingCount}); stopping for human review.`,
          autoFixRounds: this.autoFixRounds,
          providerRetries: this.providerRetries,
          snapshot,
        };
      }
    }

    this.history.push(snapshot);
    this.seenPatches.add(snapshot.patchFingerprint);
    this.seenTuples.add(tupleKey);

    if (this.maxBudgetCalls !== null && this.totalCalls >= this.maxBudgetCalls) {
      return {
        shouldContinue: false,
        stopReason: "budget_exhausted",
        message: `Call budget exhausted (${this.totalCalls}/${this.maxBudgetCalls}); stopping auto-fix.`,
        autoFixRounds: this.autoFixRounds,
        providerRetries: this.providerRetries,
        snapshot,
      };
    }

    if (this.autoFixRounds >= this.maxRounds) {
      return {
        shouldContinue: false,
        stopReason: "max_rounds_reached",
        message: `Reached maximum auto-fix rounds (${this.maxRounds}); preserving partial report without merge.`,
        autoFixRounds: this.autoFixRounds,
        providerRetries: this.providerRetries,
        snapshot,
      };
    }

    this.autoFixRounds += 1;
    return {
      shouldContinue: true,
      stopReason: "continue",
      message: `Proceeding to auto-fix round ${this.autoFixRounds}/${this.maxRounds}.`,
      autoFixRounds: this.autoFixRounds,
      providerRetries: this.providerRetries,
      snapshot,
    };
  }

  getSummary() {
    return {
      autoFixRounds: this.autoFixRounds,
      providerRetries: this.providerRetries,
      totalCalls: this.totalCalls,
      history: [...this.history],
    };
  }
}

/**
 * Re-validates review completeness, verification freshness, approval SHA binding,
 * target branch, and policy before allowing merge. Any new patch invalidates stale
 * review, verification, and approval decisions.
 */
export function evaluateApprovalValidity(input: ApprovalValidityInput): ApprovalValidityResult {
  const reasons: string[] = [];
  const staleReview = Boolean(
    input.reviewedPatchFingerprint &&
      input.reviewedPatchFingerprint !== input.currentPatchFingerprint
  );
  const staleVerification = Boolean(
    input.verifiedPatchFingerprint &&
      input.verifiedPatchFingerprint !== input.currentPatchFingerprint
  );
  const staleApproval = Boolean(
    input.approvedPatchFingerprint &&
      input.approvedPatchFingerprint !== input.currentPatchFingerprint
  );

  const staleOracle = Boolean(
    input.reviewedOracleHash &&
      input.oracleHash &&
      input.reviewedOracleHash !== input.oracleHash
  );

  if (input.reviewIncomplete || !input.reviewSucceeded) {
    reasons.push("Independent review is incomplete or failed.");
  }
  if (staleReview) {
    reasons.push("Review decision is stale for the current patch fingerprint.");
  }
  if (staleOracle) {
    reasons.push("Verification oracle changed since review; evidence is stale.");
  }
  if (input.hasUnknownMandatoryClaims) {
    reasons.push("One or more mandatory claims remain unknown; apply is blocked.");
  }
  if (input.hasBlockingFindings) {
    reasons.push("Blocking review findings remain unresolved.");
  }
  if (input.verifyStatus !== "passed") {
    reasons.push(`Verification status is '${input.verifyStatus}' (must be 'passed').`);
  }
  if (staleVerification) {
    reasons.push("Verification result is stale for the current patch fingerprint.");
  }
  if (input.separateEvaluatorFailed) {
    reasons.push("Independent evaluator failed on modified tests/code.");
  }
  if (staleApproval) {
    reasons.push("Approval belongs to an older patch fingerprint and is now stale.");
  }
  if (input.targetBranchMatches === false) {
    reasons.push("Target branch no longer matches recorded merge target.");
  }
  if (input.policyAllowed === false) {
    reasons.push("Active workspace policy prohibits merging this patch.");
  }

  return {
    allowed: reasons.length === 0,
    staleReview,
    staleVerification,
    staleApproval,
    staleOracle,
    reasons,
  };
}

/**
 * Evaluates claim-based adversarial review against exact snapshot fingerprints
 * and oracle hashes. Ignores style-only comments, rejects echoed author claims
 * and unknown mandatory claims, and computes minimal recheck file lists after edits.
 */
export function evaluateEvidenceBasedReview(params: {
  claims: ReadonlyArray<ReviewClaim>;
  validatedReview: ValidatedReviewResult;
  currentPatchFingerprint: string;
  reviewedPatchFingerprint?: string | null;
  currentOracleHash?: string | null;
  reviewedOracleHash?: string | null;
  previousFileHashes?: Record<string, string>;
  currentFileHashes?: Record<string, string>;
}): EvidenceReviewVerdict {
  const reasons: string[] = [];
  const unknownMandatoryClaimIds: string[] = [];
  const contradictedClaimIds: string[] = [];
  const echoedAuthorClaimIds: string[] = [];

  for (const claim of params.claims) {
    if (claim.source === "author_claim" && claim.mandatory && claim.status === "supported") {
      echoedAuthorClaimIds.push(claim.id);
      continue;
    }
    if (claim.status === "contradicted") {
      contradictedClaimIds.push(claim.id);
    } else if (claim.mandatory && claim.status === "unknown") {
      unknownMandatoryClaimIds.push(claim.id);
    }
  }

  const blockingFindings = params.validatedReview.findings.filter(
    (f) => !f.resolved && (f.severity === "critical" || f.severity === "high")
  );
  const fictionalRejected = params.validatedReview.rejectedClaims.filter((c) =>
    /does not exist|not found|escapes worktree|out-of-workspace|missing concrete/i.test(c.reason)
  );
  const stalePatch = Boolean(
    params.reviewedPatchFingerprint &&
      params.reviewedPatchFingerprint !== params.currentPatchFingerprint
  );
  const staleOracle = Boolean(
    params.reviewedOracleHash &&
      params.currentOracleHash &&
      params.reviewedOracleHash !== params.currentOracleHash
  );

  if (params.validatedReview.reviewIncomplete) {
    reasons.push(params.validatedReview.incompleteReason || "Review output incomplete or failed to parse.");
  }
  if (fictionalRejected.length > 0) {
    reasons.push(`Reviewer cited ${fictionalRejected.length} invalid or fictional path(s).`);
  }
  if (echoedAuthorClaimIds.length > 0) {
    reasons.push(`Mandatory claim(s) rely solely on author self-report: ${echoedAuthorClaimIds.join(", ")}.`);
  }
  if (unknownMandatoryClaimIds.length > 0) {
    reasons.push(`Mandatory claim(s) remain unknown: ${unknownMandatoryClaimIds.join(", ")}.`);
  }
  if (contradictedClaimIds.length > 0) {
    reasons.push(`Claim(s) contradicted by evidence: ${contradictedClaimIds.join(", ")}.`);
  }
  if (blockingFindings.length > 0) {
    reasons.push(`${blockingFindings.length} blocking critical/high finding(s) remain open.`);
  }
  if (stalePatch) {
    reasons.push("Patch changed after previous review; re-verify affected files only.");
  }
  if (staleOracle) {
    reasons.push("Test oracle changed after previous review; evidence is stale.");
  }

  const recheckOnlyFiles: string[] = [];
  if (params.previousFileHashes && params.currentFileHashes) {
    const allKeys = new Set([
      ...Object.keys(params.previousFileHashes),
      ...Object.keys(params.currentFileHashes),
    ]);
    for (const file of Array.from(allKeys).sort()) {
      if (params.previousFileHashes[file] !== params.currentFileHashes[file]) {
        recheckOnlyFiles.push(file);
      }
    }
  }

  return {
    approved: reasons.length === 0,
    reasons,
    unknownMandatoryClaimIds,
    contradictedClaimIds,
    echoedAuthorClaimIds,
    recheckOnlyFiles,
    staleOracle,
    stalePatch,
  };
}
