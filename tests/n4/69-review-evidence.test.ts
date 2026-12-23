import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import {
  deriveMandatoryReviewClaims,
  reconcileClaimsAfterOracleChange,
} from "@/lib/workflow/review-claims";
import { runIndependentReviewStage } from "@/lib/workflow/stages/review";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";
import type { MutatingExecutionContext, WorktreeDiffSnapshot } from "@/lib/workflow/types";
import type { TrustedVerificationEvidence } from "@/lib/testing/verification-gate";

let reviewerResponseText = "";
let liveDiffSnap: WorktreeDiffSnapshot;
let mergeCalls = 0;

vi.mock("@/lib/engineering-store", () => ({
  updateWorkflowRun: () => undefined,
  upsertWorkflowStageRun: () => undefined,
  updateEngineeringTask: () => undefined,
}));

vi.mock("@/lib/subagents", () => ({
  runSingleSubagent: async () => ({
    id: "sub_rev_69",
    role: "Independent Reviewer",
    prompt: "review",
    status: "done",
    stepsCount: 1,
    summary: reviewerResponseText,
    modelUsed: "fixture::reviewer",
  }),
}));

vi.mock("@/lib/workflow/git/diff", () => ({
  inspectWorktreeDiff: async () => liveDiffSnap,
}));

vi.mock("@/lib/workflow/git/merge", () => ({
  approveAndMergeWorkflowRun: async () => {
    mergeCalls += 1;
    return { ok: true, message: "merged" };
  },
}));

const tmpDirs: string[] = [];

function makeWorktree(): { root: string; fp: string; evidence: TrustedVerificationEvidence[] } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n69-"));
  tmpDirs.push(root);
  const parserPath = path.join(root, "src", "parser.ts");
  const clientPath = path.join(root, "src", "client.ts");
  fs.mkdirSync(path.dirname(parserPath), { recursive: true });
  fs.writeFileSync(parserPath, "export const parse = (v: string) => v.trim();\n", "utf8");
  fs.writeFileSync(clientPath, "export const call = () => true;\n", "utf8");

  const fp = computePatchFingerprint({
    changedFiles: ["src/parser.ts", "src/client.ts"],
    diffPreview: "+ export const parse = (v: string) => v.trim();",
    baseSha: "base69",
    patchManifest: [
      { path: "src/parser.ts", operation: "modified", staged: false, unstaged: true, mode: "100644", isBinary: false, bytesSha256: "aaa" },
      { path: "src/client.ts", operation: "modified", staged: false, unstaged: true, mode: "100644", isBinary: false, bytesSha256: "bbb" },
    ],
    manifestComplete: true,
  });

  liveDiffSnap = {
    changedFiles: ["src/parser.ts", "src/client.ts"],
    fullChangedFiles: ["src/parser.ts", "src/client.ts"],
    diffPreview: "+ export const parse = (v: string) => v.trim();",
    insertions: 1,
    deletions: 0,
    baseSha: "base69",
    patchManifest: [
      { path: "src/parser.ts", operation: "modified", staged: false, unstaged: true, mode: "100644", isBinary: false, bytesSha256: "aaa" },
      { path: "src/client.ts", operation: "modified", staged: false, unstaged: true, mode: "100644", isBinary: false, bytesSha256: "bbb" },
    ],
    manifestComplete: true,
    patchFingerprint: fp,
  };

  const evidence: TrustedVerificationEvidence[] = [
    {
      evidenceId: "ev_unit_69",
      runner: "vitest",
      kind: "unit",
      status: "passed",
      exitCode: 0,
      assertionsExecuted: 4,
      assertionsSkipped: 0,
      consoleErrors: 0,
      patchFingerprint: fp,
      generation: 1,
      runId: "run-n69",
      artifactIds: [],
      finishedAt: new Date().toISOString(),
    },
    {
      evidenceId: "ev_neg_69",
      runner: "vitest:negative-control",
      kind: "negative_control",
      status: "passed",
      exitCode: 0,
      assertionsExecuted: 2,
      assertionsSkipped: 0,
      consoleErrors: 0,
      patchFingerprint: fp,
      generation: 1,
      runId: "run-n69",
      artifactIds: [],
      finishedAt: new Date().toISOString(),
    },
  ];
  return { root, fp, evidence };
}

function makeCtx(root: string, extra?: Partial<MutatingExecutionContext>): MutatingExecutionContext {
  return {
    run: {
      id: "run-n69",
      taskId: null,
      workspaceId: "ws-69",
      workspaceName: "Bitter N69",
      workspaceCwd: root,
      title: "Update parser safely",
      prompt: "Update parser format compat and keep staging safe",
      preset: "build_review_verify",
      autonomy: "full_auto",
      status: "running",
      currentStage: "review",
      model: "fixture::coder",
      worktreePath: root,
      worktreeBranch: "bitter/n69",
      targetBranch: "main",
      changedFiles: ["src/parser.ts", "src/client.ts"],
      diffPreview: "",
      reviewSummary: null,
      reviewFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "vitest",
      verifyOutput: "4 passed",
      error: null,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      finishedAt: null,
      stages: [],
    },
    runId: "run-n69",
    gitRoot: root,
    workCwd: root,
    models: {
      isExplicitCustomModel: false,
      effectiveSmart: ["fixture::coder"],
      effectiveFast: ["fixture::fast"],
      reviewerChain: ["fixture::reviewer"],
      liveModels: [],
    },
    emptyFileMap: new Map(),
    signal: new AbortController().signal,
    stageIdxOf: () => 1,
    oracleHash: "oracle-v1",
    reviewedOracleHash: "oracle-v1",
    ...extra,
  };
}

beforeEach(() => {
  mergeCalls = 0;
  reviewerResponseText = "";
});

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Card 69 · Mandatory review evidence claims linked to approval & merge gate (N69A–N69C / Q08, Q09)", () => {
  it("N69A: reviewer mapping every mandatory claim to fresh independent verifier evidence approves and merges ONLY when Card 61 gates also pass", async () => {
    const { root, fp, evidence } = makeWorktree();
    const mandatory = deriveMandatoryReviewClaims({
      prompt: "Update parser format compat and keep staging safe",
      changedFiles: ["src/parser.ts", "src/client.ts"],
      patchFingerprint: fp,
      oracleHash: "oracle-v1",
    });
    expect(mandatory.length).toBeGreaterThanOrEqual(2);

    reviewerResponseText = JSON.stringify({
      summary: "All mandatory claims verified by independent test suite.",
      findings: [],
      claims: mandatory.map((c) => ({
        id: c.id,
        source: "independent_verifier",
        version: fp,
        oracleHash: "oracle-v1",
        testMethod: "vitest parser & staging suite",
        status: "supported",
      })),
    });

    const ctx = makeCtx(root, { mandatoryClaims: mandatory });
    const revOut = await runIndependentReviewStage(ctx, 1);
    expect(revOut.reviewSucceeded).toBe(true);
    expect(revOut.evidenceVerdict?.approved).toBe(true);

    // Without Card 61 verification evidence, merge is STILL blocked (0 merge calls)
    const heldDecision = await finalizeApprovalGateStage(ctx, {
      mergeIdx: 4,
      reviewSucceeded: revOut.reviewSucceeded,
      reviewIncomplete: revOut.reviewIncomplete,
      reviewedPatchFingerprint: revOut.patchFingerprint,
      verifiedPatchFingerprint: revOut.patchFingerprint,
      latestReviewSummary: revOut.summary,
      latestFindings: revOut.findings,
      autoFixRounds: 0,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      verificationEvidence: [],
      generation: 1,
      oracleHash: "oracle-v1",
      reviewedOracleHash: revOut.reviewedOracleHash,
      evidenceVerdict: revOut.evidenceVerdict,
    });
    expect(heldDecision?.allowMerge).toBe(false);
    expect(mergeCalls).toBe(0);

    // With fresh independent verification evidence matching fp + generation, merge proceeds (1 call)
    const okDecision = await finalizeApprovalGateStage(ctx, {
      mergeIdx: 4,
      reviewSucceeded: revOut.reviewSucceeded,
      reviewIncomplete: revOut.reviewIncomplete,
      reviewedPatchFingerprint: revOut.patchFingerprint,
      verifiedPatchFingerprint: revOut.patchFingerprint,
      latestReviewSummary: revOut.summary,
      latestFindings: revOut.findings,
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "vitest",
      verifyOutput: "4 passed",
      verificationEvidence: evidence,
      generation: 1,
      oracleHash: "oracle-v1",
      reviewedOracleHash: revOut.reviewedOracleHash,
      evidenceVerdict: revOut.evidenceVerdict,
    });
    expect(okDecision?.allowMerge).toBe(true);
    expect(mergeCalls).toBe(1);
  });

  it("N69B: valid JSON with author-only claim, verifier contradiction, fictional path, or unknown mandatory claim produces ZERO merge calls", async () => {
    const { root, fp, evidence } = makeWorktree();
    const mandatory = deriveMandatoryReviewClaims({
      prompt: "Update parser format compat",
      changedFiles: ["src/parser.ts", "src/client.ts"],
      patchFingerprint: fp,
      oracleHash: "oracle-v1",
    });
    const ctx = makeCtx(root, { mandatoryClaims: mandatory });

    const cases: Array<{ name: string; payload: Record<string, unknown>; expectedPattern: RegExp }> = [
      {
        name: "author_claim only",
        payload: {
          summary: "Author said tests pass.",
          findings: [],
          claims: mandatory.map((c) => ({
            id: c.id,
            source: "author_claim",
            version: fp,
            testMethod: "author note",
            status: "supported",
          })),
        },
        expectedPattern: /author/i,
      },
      {
        name: "verifier contradiction",
        payload: {
          summary: "Verifier contradicted compatibility claim.",
          findings: [],
          claims: mandatory.map((c, idx) => ({
            id: c.id,
            source: "independent_verifier",
            version: fp,
            testMethod: "vitest",
            status: idx === 0 ? "contradicted" : "supported",
            counterexample: "parse('v') returned NaN",
          })),
        },
        expectedPattern: /contradict/i,
      },
      {
        name: "fictional file path in finding",
        payload: {
          summary: "Checked phantom file.",
          findings: [
            { severity: "low", file: "src/nonexistent-ghost.ts", line: 10, issue: "phantom issue", fix: "none" },
          ],
          claims: mandatory.map((c) => ({
            id: c.id,
            source: "independent_verifier",
            version: fp,
            testMethod: "vitest",
            status: "supported",
          })),
        },
        expectedPattern: /fictional/i,
      },
      {
        name: "unknown mandatory claim",
        payload: {
          summary: "Could not verify staging.",
          findings: [],
          claims: mandatory.map((c, idx) => ({
            id: c.id,
            source: "independent_verifier",
            version: fp,
            testMethod: "vitest",
            status: idx === 0 ? "unknown" : "supported",
          })),
        },
        expectedPattern: /unknown/i,
      },
      {
        name: "explicit empty claims array",
        payload: {
          summary: "Looks good",
          findings: [],
          claims: [],
        },
        expectedPattern: /unknown|empty/i,
      },
    ];

    for (const tc of cases) {
      reviewerResponseText = JSON.stringify(tc.payload);
      const revOut = await runIndependentReviewStage(ctx, 1);
      expect(revOut.evidenceVerdict?.approved, tc.name).toBe(false);

      const decision = await finalizeApprovalGateStage(ctx, {
        mergeIdx: 4,
        reviewSucceeded: revOut.reviewSucceeded,
        reviewIncomplete: revOut.reviewIncomplete,
        reviewedPatchFingerprint: revOut.patchFingerprint,
        verifiedPatchFingerprint: revOut.patchFingerprint,
        latestReviewSummary: revOut.summary,
        latestFindings: revOut.findings,
        autoFixRounds: 0,
        verifyStatus: "passed",
        verifyCommand: "vitest",
        verifyOutput: "4 passed",
        verificationEvidence: evidence,
        generation: 1,
        oracleHash: "oracle-v1",
        reviewedOracleHash: revOut.reviewedOracleHash,
        evidenceVerdict: revOut.evidenceVerdict,
      });
      expect(decision?.allowMerge, tc.name).toBe(false);
      expect(decision?.reasons.join(" "), tc.name).toMatch(tc.expectedPattern);
    }
    expect(mergeCalls).toBe(0);
  });

  it("N69C: oracle change after review blocks stale approval, preserves unaffected independent evidence, ignores stale responses, and approves only after affected claim re-verifies", async () => {
    const { root, fp, evidence } = makeWorktree();
    const claimParser = {
      id: "claim_parser",
      statement: "Parser handles v2 oracle",
      mandatory: true,
      source: "independent_verifier" as const,
      version: fp,
      testMethod: "vitest parser",
      status: "supported" as const,
      targetFiles: ["src/parser.ts"],
    };
    const claimClient = {
      id: "claim_client",
      statement: "Client untouched and verified",
      mandatory: true,
      source: "independent_verifier" as const,
      version: fp,
      testMethod: "vitest client",
      status: "supported" as const,
      targetFiles: ["src/client.ts"],
    };

    // 1. Oracle changes from oracle-v1 -> oracle-v2 after review (parser hash changed, client hash unchanged)
    reviewerResponseText = JSON.stringify({
      summary: "Old oracle-v1 review",
      findings: [],
      claims: [
        { id: "claim_parser", source: "independent_verifier", version: fp, oracleHash: "oracle-v1", testMethod: "vitest", status: "supported" },
        { id: "claim_client", source: "independent_verifier", version: fp, oracleHash: "oracle-v1", testMethod: "vitest", status: "supported" },
      ],
    });
    const staleCtx = makeCtx(root, {
      oracleHash: "oracle-v2",
      reviewedOracleHash: "oracle-v1",
      mandatoryClaims: [claimParser, claimClient],
      previousFileHashes: { "src/parser.ts": "h1", "src/client.ts": "h2" },
      currentFileHashes: { "src/parser.ts": "h1-updated", "src/client.ts": "h2" },
    });
    const staleRev = await runIndependentReviewStage(staleCtx, 1);
    expect(staleRev.evidenceVerdict?.approved).toBe(false);
    expect(staleRev.evidenceVerdict?.staleOracle).toBe(true);
    expect(staleRev.evidenceVerdict?.recheckOnlyFiles).toEqual(["src/parser.ts"]);

    const staleDecision = await finalizeApprovalGateStage(staleCtx, {
      mergeIdx: 4,
      reviewSucceeded: staleRev.reviewSucceeded,
      reviewIncomplete: staleRev.reviewIncomplete,
      reviewedPatchFingerprint: staleRev.patchFingerprint,
      verifiedPatchFingerprint: staleRev.patchFingerprint,
      latestReviewSummary: staleRev.summary,
      latestFindings: staleRev.findings,
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "vitest",
      verifyOutput: "4 passed",
      verificationEvidence: evidence,
      generation: 1,
      oracleHash: "oracle-v2",
      reviewedOracleHash: "oracle-v1",
      evidenceVerdict: staleRev.evidenceVerdict,
    });
    expect(staleDecision?.allowMerge).toBe(false);
    expect(mergeCalls).toBe(0);

    // 2. Late stale response for claim_parser (oracle-v1) is ignored while independent claim_client is preserved
    const ignoredStale = reconcileClaimsAfterOracleChange({
      priorClaims: [claimParser, claimClient],
      affectedClaimIds: ["claim_parser"],
      refreshedResponses: [
        { ...claimParser, oracleHash: "oracle-v1", status: "supported" },
      ],
      newOracleHash: "oracle-v2",
      currentPatchFingerprint: fp,
    });
    expect(ignoredStale.preservedIndependentIds).toEqual(["claim_client"]);
    expect(ignoredStale.ignoredStaleIds).toEqual(["claim_parser"]);
    expect(ignoredStale.claims.find((c) => c.id === "claim_parser")?.status).toBe("unknown");

    // 3. Fresh oracle-v2 verification for claim_parser combines with preserved claim_client -> approves cleanly!
    const refreshed = reconcileClaimsAfterOracleChange({
      priorClaims: [claimParser, claimClient],
      affectedClaimIds: ["claim_parser"],
      refreshedResponses: [
        { ...claimParser, oracleHash: "oracle-v2", status: "supported" },
      ],
      newOracleHash: "oracle-v2",
      currentPatchFingerprint: fp,
    });
    expect(refreshed.preservedIndependentIds).toEqual(["claim_client"]);
    expect(refreshed.ignoredStaleIds).toEqual([]);
    expect(refreshed.claims.every((c) => c.status === "supported")).toBe(true);
  });
});
