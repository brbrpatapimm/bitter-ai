import "server-only";
import crypto from "node:crypto";
import type { ReviewClaim, ReviewClaimStatus } from "@/lib/workflow/review-loop-guard";

export interface DerivedMandatoryClaim extends ReviewClaim {
  targetFiles?: string[];
}

function stableClaimId(key: string): string {
  return `claim_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 10)}`;
}

/**
 * Derives stable mandatory review claims from the user's goal and changed files.
 * Never produces an empty mandatory list when files were modified.
 */
export function deriveMandatoryReviewClaims(params: {
  prompt: string;
  changedFiles: ReadonlyArray<string>;
  patchFingerprint: string;
  oracleHash?: string | null;
}): DerivedMandatoryClaim[] {
  const normFiles = Array.from(
    new Set(params.changedFiles.map((f) => f.trim().replace(/\\/g, "/")).filter(Boolean))
  ).sort();
  if (normFiles.length === 0) return [];

  const claims: DerivedMandatoryClaim[] = [];
  const lowerPrompt = params.prompt.toLowerCase();
  const version = params.patchFingerprint;

  const pushClaim = (key: string, statement: string, targetFiles: string[]) => {
    claims.push({
      id: stableClaimId(key),
      statement,
      mandatory: true,
      source: "independent_verifier",
      version,
      testMethod: "independent_verification",
      status: "unknown",
      targetFiles,
    });
  };

  if (/parse|format|compat|schema|migrat/i.test(lowerPrompt) || normFiles.some((f) => /parser|migrat|schema/i.test(f))) {
    pushClaim(
      `compat:${normFiles.join(",")}`,
      "Changed parser/contract remains compatible with prior formats and rejects malformed inputs.",
      normFiles
    );
  }
  if (/account|scope|owner|workspace|isolat|tenant/i.test(lowerPrompt) || normFiles.some((f) => /auth|scope|profile|workspace/i.test(f))) {
    pushClaim(
      `isolation:${normFiles.join(",")}`,
      "Other workspace/account data remains isolated and unmodified.",
      normFiles
    );
  }
  if (/undo|rollback|checkpoint|staging|git/i.test(lowerPrompt) || normFiles.some((f) => /checkpoint|undo|git/i.test(f))) {
    pushClaim(
      `staging:${normFiles.join(",")}`,
      "Undo and patch application preserve user staged changes without clobbering unrelated edits.",
      normFiles
    );
  }

  // Always include a deterministic contract-verification claim covering every changed file
  pushClaim(
    `contract:${normFiles.join(",")}`,
    `All ${normFiles.length} changed file(s) satisfy behavior and verification checks on current snapshot.`,
    normFiles
  );

  return claims;
}

function tryParseJsonClaims(rawText: string): Array<Record<string, unknown>> | null {
  const trimmed = (rawText || "").trim();
  if (!trimmed) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as { claims?: unknown };
    if (!Array.isArray(parsed.claims)) return null;
    return parsed.claims.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"));
  } catch {
    return null;
  }
}

/**
 * Parses reviewer claims from JSON output and reconciles them against mandatory claims.
 * - Missing mandatory claims remain `unknown` (fail-closed).
 * - Claims bound to an older patchFingerprint or oracleHash are downgraded to `unknown`.
 * - Author-only claims keep `source: "author_claim"` so evaluateEvidenceBasedReview rejects them.
 */
export function parseAndBindReviewerClaims(params: {
  rawText: string;
  mandatoryClaims: ReadonlyArray<ReviewClaim>;
  currentPatchFingerprint: string;
  currentOracleHash?: string | null;
}): {
  claims: ReviewClaim[];
  explicitEmptyClaims: boolean;
  staleClaimIds: string[];
} {
  const parsedRaw = tryParseJsonClaims(params.rawText);
  const explicitEmptyClaims = parsedRaw !== null && parsedRaw.length === 0;
  const byId = new Map<string, Record<string, unknown>>();
  const extraClaims: ReviewClaim[] = [];
  const staleClaimIds: string[] = [];

  for (const item of parsedRaw ?? []) {
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (id) byId.set(id, item);
  }

  const normalizeStatus = (raw: unknown): ReviewClaimStatus => {
    if (raw === "supported" || raw === "contradicted" || raw === "unknown") return raw;
    return "unknown";
  };

  const normalizeSource = (raw: unknown): ReviewClaim["source"] => {
    if (raw === "independent_verifier" || raw === "author_claim" || raw === "diff_check") return raw;
    return "author_claim";
  };

  const bound: ReviewClaim[] = params.mandatoryClaims.map((req) => {
    const supplied = byId.get(req.id);
    if (!supplied) {
      return {
        ...req,
        version: params.currentPatchFingerprint,
        status: "unknown",
      };
    }
    byId.delete(req.id);
    const suppliedVersion = typeof supplied.version === "string" ? supplied.version.trim() : "";
    const suppliedOracle = typeof supplied.oracleHash === "string" ? supplied.oracleHash.trim() : "";
    const versionMismatch = Boolean(suppliedVersion && suppliedVersion !== params.currentPatchFingerprint);
    const oracleMismatch = Boolean(
      params.currentOracleHash && suppliedOracle && suppliedOracle !== params.currentOracleHash
    );
    if (versionMismatch || oracleMismatch) {
      staleClaimIds.push(req.id);
      return {
        ...req,
        source: normalizeSource(supplied.source),
        version: suppliedVersion || params.currentPatchFingerprint,
        testMethod: typeof supplied.testMethod === "string" ? supplied.testMethod.trim().slice(0, 160) : req.testMethod,
        status: "unknown",
        counterexample: "Stale reviewer claim ignored due to patch or oracle version mismatch.",
      };
    }
    return {
      ...req,
      source: normalizeSource(supplied.source),
      version: suppliedVersion || params.currentPatchFingerprint,
      testMethod:
        typeof supplied.testMethod === "string" && supplied.testMethod.trim()
          ? supplied.testMethod.trim().slice(0, 160)
          : req.testMethod,
      status: normalizeStatus(supplied.status),
      counterexample:
        typeof supplied.counterexample === "string" && supplied.counterexample.trim()
          ? supplied.counterexample.trim().slice(0, 300)
          : null,
    };
  });

  // Preserve any additional claims emitted by reviewer (e.g. verifier contradictions on extra invariants)
  for (const [id, supplied] of byId.entries()) {
    extraClaims.push({
      id,
      statement: typeof supplied.statement === "string" ? supplied.statement.trim().slice(0, 240) : id,
      mandatory: supplied.mandatory !== false,
      source: normalizeSource(supplied.source),
      version:
        typeof supplied.version === "string" && supplied.version.trim()
          ? supplied.version.trim()
          : params.currentPatchFingerprint,
      testMethod:
        typeof supplied.testMethod === "string" && supplied.testMethod.trim()
          ? supplied.testMethod.trim().slice(0, 160)
          : "unspecified",
      status: normalizeStatus(supplied.status),
      counterexample:
        typeof supplied.counterexample === "string" && supplied.counterexample.trim()
          ? supplied.counterexample.trim().slice(0, 300)
          : null,
    });
  }

  return {
    claims: [...bound, ...extraClaims],
    explicitEmptyClaims,
    staleClaimIds,
  };
}

/**
 * Re-evaluates only affected claims when the oracle changes while preserving
 * independent valid evidence on unaffected files and ignoring stale responses.
 */
export function reconcileClaimsAfterOracleChange(params: {
  priorClaims: ReadonlyArray<DerivedMandatoryClaim>;
  affectedClaimIds: ReadonlyArray<string>;
  refreshedResponses: ReadonlyArray<ReviewClaim & { oracleHash?: string | null }>;
  newOracleHash: string;
  currentPatchFingerprint: string;
}): {
  claims: DerivedMandatoryClaim[];
  preservedIndependentIds: string[];
  ignoredStaleIds: string[];
} {
  const affected = new Set(params.affectedClaimIds);
  const refreshedById = new Map(params.refreshedResponses.map((c) => [c.id, c]));
  const preservedIndependentIds: string[] = [];
  const ignoredStaleIds: string[] = [];

  const claims: DerivedMandatoryClaim[] = params.priorClaims.map((prior) => {
    if (!affected.has(prior.id)) {
      if (prior.status === "supported" && prior.source !== "author_claim") {
        preservedIndependentIds.push(prior.id);
      }
      return { ...prior };
    }
    const fresh = refreshedById.get(prior.id);
    if (!fresh) {
      return { ...prior, status: "unknown" };
    }
    const staleOracle = Boolean(fresh.oracleHash && fresh.oracleHash !== params.newOracleHash);
    const stalePatch = fresh.version !== params.currentPatchFingerprint;
    if (staleOracle || stalePatch) {
      ignoredStaleIds.push(prior.id);
      return { ...prior, status: "unknown" };
    }
    return {
      ...prior,
      source: fresh.source,
      version: fresh.version,
      testMethod: fresh.testMethod,
      status: fresh.status,
      counterexample: fresh.counterexample ?? null,
    };
  });

  return { claims, preservedIndependentIds, ignoredStaleIds };
}
