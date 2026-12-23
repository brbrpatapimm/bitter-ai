import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseReviewerFindingsFromText } from "@/lib/workflow/parsers/findings-parser";
import {
  buildFailureSignature,
  buildIndependentReviewPrompt,
  computePatchFingerprint,
  evaluateApprovalValidity,
  ReviewFixLoopTracker,
  validateStructuredReviewFindings,
} from "@/lib/workflow/review-loop-guard";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";
import { approveAndMergeWorkflowRun } from "@/lib/workflow/git/merge";

vi.mock("@/lib/engineering-store", () => ({
  updateEngineeringTask: vi.fn(),
  updateWorkflowRun: vi.fn(),
  upsertWorkflowStageRun: vi.fn(),
}));
vi.mock("@/lib/workflow/git/diff", () => ({
  inspectWorktreeDiff: vi.fn(async () => ({
    changedFiles: ["src/parser.ts"],
    diffPreview: "+export function parseLine(s: string) { return s.replace(/\\r\\n/g, '\\n'); }",
    insertions: 1,
    deletions: 0,
  })),
}));
vi.mock("@/lib/workflow/git/merge", () => ({
  approveAndMergeWorkflowRun: vi.fn(async () => ({ ok: true, message: "merged" })),
}));

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-card18-"));
const parserFile = path.join(tempRoot, "src", "parser.ts");
fs.mkdirSync(path.dirname(parserFile), { recursive: true });
fs.writeFileSync(
  parserFile,
  [
    "export function parseLines(input: string): string[] {",
    "  return input.split('\\n'); // BUG: misses CRLF",
    "}",
  ].join("\n"),
  "utf8"
);

afterAll(() => {
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // ignore cleanup lock
  }
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Card 18: Independent review, structured findings, and auto-fix loop guards", () => {
  it("builds a fresh independent review prompt bound to patch fingerprint and flags same-model usage", () => {
    const res = buildIndependentReviewPrompt({
      taskPrompt: "Accept CRLF line endings without breaking LF",
      constraints: ["Keep public API unchanged"],
      changedFiles: ["src/parser.ts"],
      diffPreview: "- input.split('\\n')\n+ input.split(/\\r?\\n/)",
      baseSha: "abc1234",
      coderModel: "model-x",
      reviewerModel: "model-x",
    });

    expect(res.sameModelWarning).toBe(true);
    expect(res.patchFingerprint).toHaveLength(24);
    expect(res.prompt).toContain("Do NOT rely on coder claims");
    expect(res.prompt).toContain("Keep public API unchanged");
    expect(res.prompt).toContain(res.patchFingerprint);

    const distinct = buildIndependentReviewPrompt({
      taskPrompt: "Accept CRLF",
      changedFiles: ["src/parser.ts"],
      diffPreview: "+line",
      coderModel: "model-coder",
      reviewerModel: "model-reviewer",
    });
    expect(distinct.sameModelWarning).toBe(false);
  });

  it("detects seeded bugs, rejects unverified claims or bad locations, and merges duplicates", () => {
    const raw = JSON.stringify({
      summary: "Seeded CRLF bug found",
      findings: [
        {
          severity: "high",
          category: "bug",
          impact: "Breaks Windows CRLF inputs",
          file: "src/parser.ts",
          line: 2,
          issue: "CRLF carriage returns remain attached to parsed lines",
          evidence: "input.split('\\n') leaves trailing \\r on CRLF lines",
          repro: "parseLines('a\\r\\nb') returns ['a\\r', 'b']",
          fix: "Split on /\\r?\\n/",
          doneCriteria: "parseLines('a\\r\\nb') returns ['a', 'b']",
        },
        {
          // Duplicate of the same bug with higher severity
          severity: "critical",
          category: "bug",
          file: "src/parser.ts",
          line: 2,
          issue: "CRLF carriage returns remain attached to parsed lines",
          evidence: "Trailing \\r fails parser oracle",
          fix: "Split on /\\r?\\n/",
        },
        {
          // Claim without concrete evidence or repro
          severity: "high",
          file: "src/parser.ts",
          line: 1,
          issue: "Probably slow on huge inputs",
          fix: "Optimize somehow",
        },
        {
          // Non-existent file
          severity: "critical",
          file: "src/ghost-file.ts",
          line: 5,
          issue: "Hallucinated bug",
          evidence: "Does not exist",
          fix: "None",
        },
        {
          // Out-of-bounds line number
          severity: "high",
          file: "src/parser.ts",
          line: 999,
          issue: "Line out of range",
          evidence: "Line 999",
          fix: "None",
        },
      ],
    });

    const parsed = parseReviewerFindingsFromText(raw);
    expect(parsed.reviewIncomplete).toBe(false);

    const validated = validateStructuredReviewFindings({
      findings: parsed.findings,
      changedFiles: ["src/parser.ts"],
      workCwd: tempRoot,
      requireEvidence: true,
    });

    expect(validated.findings).toHaveLength(1);
    expect(validated.findings[0].severity).toBe("critical");
    expect(validated.findings[0].verifiedLocation).toBe(true);
    expect(validated.duplicatesMerged).toBe(1);
    expect(validated.rejectedClaims).toHaveLength(3);
  });

  it("marks empty response, corrupted JSON, and truncated JSON as reviewIncomplete so merge gate stays closed", () => {
    const empty = parseReviewerFindingsFromText("   ");
    expect(empty.reviewIncomplete).toBe(true);
    expect(empty.parseReason).toBe("empty_response");

    const corrupt = parseReviewerFindingsFromText("```json\n{\"summary\": broken_json\n```");
    expect(corrupt.reviewIncomplete).toBe(true);
    expect(corrupt.parseReason).toBe("corrupted_json");

    const truncated = parseReviewerFindingsFromText(
      '```json\n{"summary":"Partial","findings":[{"severity":"high","file":"src/parser.ts","line":2,"issue":"Missing CRLF","fix":"Fix regex"},{"severity":"low","file":"src/parser.ts","issue":"cut off'
    );
    expect(truncated.reviewIncomplete).toBe(true);
    expect(truncated.parseReason).toBe("truncated_json");
    expect(truncated.findings).toHaveLength(1);
  });

  it("stops on identical patch, A -> B -> A oscillation, severe regression, round cap, and separates provider retries", () => {
    const blocking = [
      { severity: "high" as const, file: "src/parser.ts", line: 2, issue: "CRLF bug", fix: "fix" },
    ];

    // 1. Provider retries do not consume auto-fix rounds
    const retryTracker = new ReviewFixLoopTracker({ maxRounds: 2, maxProviderRetries: 2 });
    expect(retryTracker.recordProviderRetry().allowed).toBe(true);
    expect(retryTracker.recordProviderRetry().allowed).toBe(true);
    expect(retryTracker.recordProviderRetry().allowed).toBe(false);
    expect(retryTracker.getSummary().autoFixRounds).toBe(0);
    expect(retryTracker.getSummary().providerRetries).toBe(3);

    // 2. Identical patch stops immediately
    const sameTracker = new ReviewFixLoopTracker({ maxRounds: 4 });
    expect(
      sameTracker.evaluateRound({
        patchFingerprint: "fp-A",
        failureSignature: "fail-1",
        findings: blocking,
        verifyPassed: false,
      }).shouldContinue
    ).toBe(true);
    const sameRes = sameTracker.evaluateRound({
      patchFingerprint: "fp-A",
      failureSignature: "fail-2",
      findings: blocking,
      verifyPassed: false,
    });
    expect(sameRes.shouldContinue).toBe(false);
    expect(sameRes.stopReason).toBe("identical_patch");

    // 3. A -> B -> A oscillation stops cleanly
    const oscTracker = new ReviewFixLoopTracker({ maxRounds: 5 });
    expect(
      oscTracker.evaluateRound({
        patchFingerprint: "fp-A",
        failureSignature: "fail-A",
        findings: blocking,
        verifyPassed: false,
      }).shouldContinue
    ).toBe(true);
    expect(
      oscTracker.evaluateRound({
        patchFingerprint: "fp-B",
        failureSignature: "fail-B",
        findings: blocking,
        verifyPassed: false,
      }).shouldContinue
    ).toBe(true);
    const oscRes = oscTracker.evaluateRound({
      patchFingerprint: "fp-A",
      failureSignature: "fail-A",
      findings: blocking,
      verifyPassed: false,
    });
    expect(oscRes.shouldContinue).toBe(false);
    expect(oscRes.stopReason).toBe("oscillation");

    // 4. Severe regression stops auto-fix
    const regTracker = new ReviewFixLoopTracker({ maxRounds: 4 });
    expect(
      regTracker.evaluateRound({
        patchFingerprint: "fp-1",
        failureSignature: "fail-1",
        findings: blocking,
        verifyPassed: false,
      }).shouldContinue
    ).toBe(true);
    const regRes = regTracker.evaluateRound({
      patchFingerprint: "fp-2",
      failureSignature: "fail-2",
      findings: [
        ...blocking,
        { severity: "critical", file: "src/parser.ts", line: 1, issue: "Crash on empty", fix: "guard" },
      ],
      verifyPassed: false,
    });
    expect(regRes.shouldContinue).toBe(false);
    expect(regRes.stopReason).toBe("severe_regression");

    // 5. Max rounds enforced strictly
    const capTracker = new ReviewFixLoopTracker({ maxRounds: 1 });
    expect(
      capTracker.evaluateRound({
        patchFingerprint: "fp-1",
        failureSignature: buildFailureSignature({ verifyStatus: "failed", verifyOutput: "err 1" }),
        findings: blocking,
        verifyPassed: false,
      }).shouldContinue
    ).toBe(true);
    const capRes = capTracker.evaluateRound({
      patchFingerprint: "fp-2",
      failureSignature: buildFailureSignature({ verifyStatus: "failed", verifyOutput: "err 2" }),
      findings: blocking,
      verifyPassed: false,
    });
    expect(capRes.shouldContinue).toBe(false);
    expect(capRes.stopReason).toBe("max_rounds_reached");
  });

  it("blocks stale approvals, incomplete reviews, and separate-evaluator failures, while allowing valid patches (positive control)", async () => {
    const validFp = computePatchFingerprint({
      changedFiles: ["src/parser.ts"],
      diffPreview: "+export function parseLine(s: string) { return s.replace(/\\r\\n/g, '\\n'); }",
    });

    // Stale approval (approval was for old-fp, current is validFp)
    const staleApproval = evaluateApprovalValidity({
      reviewSucceeded: true,
      reviewIncomplete: false,
      hasBlockingFindings: false,
      verifyStatus: "passed",
      currentPatchFingerprint: validFp,
      reviewedPatchFingerprint: validFp,
      verifiedPatchFingerprint: validFp,
      approvedPatchFingerprint: "old-fp-0000",
    });
    expect(staleApproval.allowed).toBe(false);
    expect(staleApproval.staleApproval).toBe(true);

    // Separate evaluator fails even if reviewer missed CRLF bug
    const evalFail = evaluateApprovalValidity({
      reviewSucceeded: true,
      reviewIncomplete: false,
      hasBlockingFindings: false,
      verifyStatus: "passed",
      currentPatchFingerprint: validFp,
      reviewedPatchFingerprint: validFp,
      verifiedPatchFingerprint: validFp,
      separateEvaluatorFailed: true,
    });
    expect(evalFail.allowed).toBe(false);

    // Stage gate blocks auto-merge when reviewedPatchFingerprint is stale
    const ctx = {
      run: { id: "run-18", autonomy: "full_auto" },
      runId: "run-18",
      gitRoot: tempRoot,
      workCwd: tempRoot,
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];

    await finalizeApprovalGateStage(ctx, {
      mergeIdx: 3,
      reviewSucceeded: true,
      reviewIncomplete: false,
      reviewedPatchFingerprint: "stale-review-fp",
      verifiedPatchFingerprint: validFp,
      latestReviewSummary: "Clean",
      latestFindings: [],
      autoFixRounds: 1,
      verifyStatus: "passed",
      verifyCommand: "npm test",
      verifyOutput: "1 passed",
    });
    expect(approveAndMergeWorkflowRun).not.toHaveBeenCalled();

    // Positive control: valid reviewed + verified current patch with complete backend evidence auto-merges cleanly
    await finalizeApprovalGateStage(ctx, {
      mergeIdx: 3,
      reviewSucceeded: true,
      reviewIncomplete: false,
      reviewedPatchFingerprint: validFp,
      verifiedPatchFingerprint: validFp,
      latestReviewSummary: "Verified clean",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "npm test",
      verifyOutput: "1 passed",
      generation: 1,
      verificationEvidence: [
        {
          evidenceId: "ev-ad18-unit",
          runner: "vitest",
          kind: "unit",
          status: "passed",
          exitCode: 0,
          assertionsExecuted: 1,
          assertionsSkipped: 0,
          consoleErrors: 0,
          patchFingerprint: validFp,
          generation: 1,
          runId: "run-18",
          artifactIds: [],
          finishedAt: "2026-12-23T00:00:00.000Z",
        },
        {
          evidenceId: "ev-ad18-neg",
          runner: "vitest",
          kind: "negative_control",
          status: "passed",
          exitCode: 0,
          assertionsExecuted: 1,
          assertionsSkipped: 0,
          consoleErrors: 0,
          patchFingerprint: validFp,
          generation: 1,
          runId: "run-18",
          artifactIds: [],
          finishedAt: "2026-12-23T00:00:01.000Z",
        },
      ],
    });
    expect(approveAndMergeWorkflowRun).toHaveBeenCalledOnce();
    expect(approveAndMergeWorkflowRun).toHaveBeenCalledWith(
      "run-18",
      expect.objectContaining({
        allowFromInternalAutoMerge: true,
        expectedPatchFingerprint: validFp,
        expectedGeneration: 1,
      })
    );
  });
});
