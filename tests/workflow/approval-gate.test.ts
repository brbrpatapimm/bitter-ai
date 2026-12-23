import { beforeEach, expect, it, vi } from "vitest";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";
import { approveAndMergeWorkflowRun } from "@/lib/workflow/git/merge";

vi.mock("@/lib/engineering-store", () => ({
  updateEngineeringTask: vi.fn(),
  updateWorkflowRun: vi.fn(),
  upsertWorkflowStageRun: vi.fn(),
}));
vi.mock("@/lib/workflow/git/diff", () => ({
  inspectWorktreeDiff: vi.fn(async () => ({
    changedFiles: ["lib/parser.ts"],
    diffPreview: "-export const v = 1;\n+export const v = 2;",
  })),
}));
vi.mock("@/lib/workflow/git/merge", () => ({
  approveAndMergeWorkflowRun: vi.fn(async () => ({ ok: true })),
}));

const backendPatch = {
  changedFiles: ["lib/parser.ts"],
  diffPreview: "-export const v = 1;\n+export const v = 2;",
};
const backendFp = computePatchFingerprint(backendPatch);

beforeEach(() => {
  vi.clearAllMocks();
});

it.each(["pending", "skipped", "failed"] as const)(
  "does not auto-merge when verification is %s",
  async (verifyStatus) => {
    const ctx = {
      run: { id: "run", autonomy: "full_auto" },
      runId: "run",
      gitRoot: "/fixture",
      workCwd: "/fixture",
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];
    await finalizeApprovalGateStage(ctx, {
      mergeIdx: 0,
      reviewSucceeded: true,
      latestReviewSummary: "",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus,
      verifyCommand: null,
      verifyOutput: null,
    });
    expect(approveAndMergeWorkflowRun).not.toHaveBeenCalled();
  }
);

it("does not auto-merge when only generic verifyStatus=passed is supplied without structured evidence", async () => {
  const ctx = {
    run: { id: "run", autonomy: "full_auto" },
    runId: "run",
    gitRoot: "/fixture",
    workCwd: "/fixture",
    signal: new AbortController().signal,
  } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];
  const decision = await finalizeApprovalGateStage(ctx, {
    mergeIdx: 0,
    reviewSucceeded: true,
    reviewedPatchFingerprint: backendFp,
    verifiedPatchFingerprint: backendFp,
    latestReviewSummary: "",
    latestFindings: [],
    autoFixRounds: 0,
    verifyStatus: "passed",
    verifyCommand: "npm run test:unit",
    verifyOutput: "Tests 2 passed (2)",
  });
  expect(decision?.allowMerge).toBe(false);
  expect(decision?.missingEvidence).toEqual(expect.arrayContaining(["unit", "negative_control"]));
  expect(approveAndMergeWorkflowRun).not.toHaveBeenCalled();
});

it("auto-merges a reviewed backend run only after complete required verification evidence passes", async () => {
  const ctx = {
    run: { id: "run", autonomy: "full_auto" },
    runId: "run",
    gitRoot: "/fixture",
    workCwd: "/fixture",
    signal: new AbortController().signal,
  } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];
  const decision = await finalizeApprovalGateStage(ctx, {
    mergeIdx: 0,
    reviewSucceeded: true,
    reviewedPatchFingerprint: backendFp,
    verifiedPatchFingerprint: backendFp,
    latestReviewSummary: "looks good",
    latestFindings: [],
    autoFixRounds: 0,
    verifyStatus: "passed",
    verifyCommand: "npm run test:unit",
    verifyOutput: "Tests 2 passed (2)",
    generation: 1,
    verificationEvidence: [
      {
        evidenceId: "ev-unit-1",
        runner: "vitest",
        kind: "unit",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 2,
        assertionsSkipped: 0,
        consoleErrors: 0,
        patchFingerprint: backendFp,
        generation: 1,
        runId: "run",
        artifactIds: [],
        finishedAt: "2026-12-23T00:00:00.000Z",
      },
      {
        evidenceId: "ev-neg-1",
        runner: "vitest",
        kind: "negative_control",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 1,
        assertionsSkipped: 0,
        consoleErrors: 0,
        patchFingerprint: backendFp,
        generation: 1,
        runId: "run",
        artifactIds: [],
        finishedAt: "2026-12-23T00:00:01.000Z",
      },
    ],
  });
  expect(decision?.allowMerge).toBe(true);
  expect(approveAndMergeWorkflowRun).toHaveBeenCalledOnce();
});
