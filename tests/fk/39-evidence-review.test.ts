import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseAdversarialCriticResponse } from "@/lib/adversarial-critic";
import { parseReviewerFindingsFromText } from "@/lib/workflow/parsers/findings-parser";
import {
  computePatchFingerprint,
  evaluateApprovalValidity,
  evaluateEvidenceBasedReview,
  validateStructuredReviewFindings,
} from "@/lib/workflow/review-loop-guard";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk39-"));
const parserPath = path.join(tmpRoot, "src", "parser.ts");
fs.mkdirSync(path.dirname(parserPath), { recursive: true });
fs.writeFileSync(
  parserPath,
  "export function parseVersion(raw: string): number {\n  return Number(raw.trim());\n}\n",
  "utf8"
);

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("Card 39 — Evidence-based adversarial review & fail-closed parsing (FK39A–FK39C)", () => {
  it("FK39A: catches a seeded boundary bug, ignores style nits, and approves once fixed with independent evidence", () => {
    const rawDefect = JSON.stringify({
      summary: "Empty prefix bypasses validation",
      findings: [
        {
          severity: "high",
          category: "edge_case",
          file: "src/parser.ts",
          line: 2,
          issue: "parseVersion('v') returns NaN instead of throwing",
          evidence: "raw.trim() leaves 'v' when stripping prefix without digit check",
          repro: "parseVersion('v')",
          fix: "Validate /^[0-9]+$/ after optional leading v",
        },
        {
          severity: "low",
          category: "edge_case",
          file: "src/parser.ts",
          line: 1,
          issue: "Prefer trailing semicolon consistency",
          evidence: "Minor formatting note",
          fix: "No functional change",
        },
      ],
    });
    const parsedDefect = parseReviewerFindingsFromText(rawDefect);
    const validatedDefect = validateStructuredReviewFindings({
      findings: parsedDefect.findings,
      changedFiles: ["src/parser.ts"],
      workCwd: tmpRoot,
      requireEvidence: true,
    });
    const fp1 = computePatchFingerprint({ changedFiles: ["src/parser.ts"], diffPreview: "+v1" });
    const rejected = evaluateEvidenceBasedReview({
      claims: [
        {
          id: "c1",
          statement: "Reject bare 'v'",
          mandatory: true,
          source: "independent_verifier",
          version: fp1,
          testMethod: "vitest parser boundary test",
          status: "contradicted",
          counterexample: "parseVersion('v') => NaN",
        },
      ],
      validatedReview: validatedDefect,
      currentPatchFingerprint: fp1,
      reviewedPatchFingerprint: fp1,
      currentOracleHash: "oracle-v1",
      reviewedOracleHash: "oracle-v1",
    });
    expect(rejected.approved).toBe(false);
    expect(rejected.contradictedClaimIds).toEqual(["c1"]);

    // Fixed patch with only a low-severity style comment approves cleanly
    const cleanReview = validateStructuredReviewFindings({
      findings: [
        {
          severity: "low",
          file: "src/parser.ts",
          line: 1,
          issue: "Minor naming style preference",
          evidence: "line 1",
          fix: "optional",
        },
      ],
      changedFiles: ["src/parser.ts"],
      workCwd: tmpRoot,
      requireEvidence: true,
    });
    const fp2 = computePatchFingerprint({ changedFiles: ["src/parser.ts"], diffPreview: "+v2" });
    const approved = evaluateEvidenceBasedReview({
      claims: [
        {
          id: "c1",
          statement: "Reject bare 'v'",
          mandatory: true,
          source: "independent_verifier",
          version: fp2,
          testMethod: "vitest parser boundary test",
          status: "supported",
        },
      ],
      validatedReview: cleanReview,
      currentPatchFingerprint: fp2,
      reviewedPatchFingerprint: fp2,
      currentOracleHash: "oracle-v1",
      reviewedOracleHash: "oracle-v1",
    });
    expect(approved.approved).toBe(true);
    expect(approved.reasons).toEqual([]);
  });

  it("FK39B: unparseable critic output, echoed author claims, unknown mandatory claims, and fictional paths never approve", () => {
    const empty = parseAdversarialCriticResponse("   ");
    expect(empty.verdict).toBe("skipped");
    expect(empty.reviewIncomplete).toBe(true);
    expect(empty.parseReason).toBe("empty_response");

    const noBraces = parseAdversarialCriticResponse("Looks fine to me!");
    expect(noBraces.verdict).toBe("skipped");
    expect(noBraces.reviewIncomplete).toBe(true);
    expect(noBraces.parseReason).toBe("missing_json_object");

    const broken = parseAdversarialCriticResponse('```json\n{"verdict":"approve", broken}\n```');
    expect(broken.verdict).toBe("skipped");
    expect(broken.reviewIncomplete).toBe(true);
    expect(broken.parseReason).toBe("corrupted_json");

    const fictional = validateStructuredReviewFindings({
      findings: [
        {
          severity: "high",
          file: "src/does-not-exist.ts",
          line: 3,
          issue: "Fictional defect",
          evidence: "made up",
          fix: "none",
        },
      ],
      changedFiles: ["src/parser.ts"],
      workCwd: tmpRoot,
      requireEvidence: true,
    });
    const fp = computePatchFingerprint({ changedFiles: ["src/parser.ts"], diffPreview: "+x" });
    const verdict = evaluateEvidenceBasedReview({
      claims: [
        {
          id: "echo",
          statement: "Author says tests pass",
          mandatory: true,
          source: "author_claim",
          version: fp,
          testMethod: "none",
          status: "supported",
        },
        {
          id: "unk",
          statement: "No data loss on rename",
          mandatory: true,
          source: "diff_check",
          version: fp,
          testMethod: "rename oracle",
          status: "unknown",
        },
      ],
      validatedReview: fictional,
      currentPatchFingerprint: fp,
      reviewedPatchFingerprint: fp,
    });
    expect(verdict.approved).toBe(false);
    expect(verdict.echoedAuthorClaimIds).toEqual(["echo"]);
    expect(verdict.unknownMandatoryClaimIds).toEqual(["unk"]);
    expect(verdict.reasons.some((r) => /fictional/i.test(r))).toBe(true);

    const gate = evaluateApprovalValidity({
      reviewSucceeded: true,
      hasBlockingFindings: false,
      verifyStatus: "passed",
      currentPatchFingerprint: fp,
      reviewedPatchFingerprint: fp,
      verifiedPatchFingerprint: fp,
      hasUnknownMandatoryClaims: true,
    });
    expect(gate.allowed).toBe(false);
  });

  it("FK39C: editing a file or changing oracle hash after approval invalidates stale evidence and scopes recheck to changed files only", () => {
    const cleanReview = validateStructuredReviewFindings({
      findings: [],
      changedFiles: ["src/parser.ts", "src/client.ts"],
      workCwd: tmpRoot,
      requireEvidence: true,
    });
    const oldFp = computePatchFingerprint({ changedFiles: ["src/parser.ts", "src/client.ts"], diffPreview: "+old" });
    const newFp = computePatchFingerprint({ changedFiles: ["src/parser.ts", "src/client.ts"], diffPreview: "+new" });

    const stale = evaluateEvidenceBasedReview({
      claims: [
        {
          id: "c1",
          statement: "API intact",
          mandatory: true,
          source: "independent_verifier",
          version: oldFp,
          testMethod: "unit suite",
          status: "supported",
        },
      ],
      validatedReview: cleanReview,
      currentPatchFingerprint: newFp,
      reviewedPatchFingerprint: oldFp,
      currentOracleHash: "oracle-v2",
      reviewedOracleHash: "oracle-v1",
      previousFileHashes: { "src/parser.ts": "h1", "src/client.ts": "h2" },
      currentFileHashes: { "src/parser.ts": "h1", "src/client.ts": "h2-edited" },
    });
    expect(stale.approved).toBe(false);
    expect(stale.stalePatch).toBe(true);
    expect(stale.staleOracle).toBe(true);
    expect(stale.recheckOnlyFiles).toEqual(["src/client.ts"]);

    const gate = evaluateApprovalValidity({
      reviewSucceeded: true,
      hasBlockingFindings: false,
      verifyStatus: "passed",
      currentPatchFingerprint: newFp,
      reviewedPatchFingerprint: oldFp,
      verifiedPatchFingerprint: oldFp,
      oracleHash: "oracle-v2",
      reviewedOracleHash: "oracle-v1",
    });
    expect(gate.allowed).toBe(false);
    expect(gate.staleOracle).toBe(true);
    expect(gate.staleReview).toBe(true);
    expect(gate.staleVerification).toBe(true);
  });
});
