import { beforeEach, expect, it, vi } from "vitest";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";
import { approveAndMergeWorkflowRun } from "@/lib/workflow/git/merge";

vi.mock("@/lib/engineering-store", () => ({
  updateEngineeringTask: vi.fn(),
  updateWorkflowRun: vi.fn(),
  upsertWorkflowStageRun: vi.fn(),
}));
vi.mock("@/lib/workflow/git/diff", () => ({
  inspectWorktreeDiff: vi.fn(async () => ({ changedFiles: [], diffPreview: "" })),
}));
vi.mock("@/lib/workflow/git/merge", () => ({
  approveAndMergeWorkflowRun: vi.fn(async () => ({ ok: true })),
}));

beforeEach(() => vi.clearAllMocks());

it.each(["pending", "skipped", "failed"] as const)(
  "does not auto-merge when verification is %s", async (verifyStatus) => {
    const ctx = {
      run: { id: "run", autonomy: "full_auto" },
      runId: "run",
      gitRoot: "/fixture",
      workCwd: "/fixture",
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];
    await finalizeApprovalGateStage(ctx, {
      mergeIdx: 0, reviewSucceeded: true, latestReviewSummary: "",
      latestFindings: [], autoFixRounds: 0, verifyStatus, verifyCommand: null, verifyOutput: null,
    });
    expect(approveAndMergeWorkflowRun).not.toHaveBeenCalled();
  },
);

it("auto-merges a reviewed run only after verification passes", async () => {
  const ctx = {
    run: { id: "run", autonomy: "full_auto" },
    runId: "run", gitRoot: "/fixture", workCwd: "/fixture",
    signal: new AbortController().signal,
  } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];
  await finalizeApprovalGateStage(ctx, {
    mergeIdx: 0, reviewSucceeded: true, latestReviewSummary: "",
    latestFindings: [], autoFixRounds: 0, verifyStatus: "passed", verifyCommand: null, verifyOutput: null,
  });
  expect(approveAndMergeWorkflowRun).toHaveBeenCalledOnce();
});
