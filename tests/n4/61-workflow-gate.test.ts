import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { closeEngineeringDb } from "@/lib/engineering/db";
import {
  createWorkflowRun,
  getWorkflowRun,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import type { TrustedVerificationEvidence } from "@/lib/testing/verification-gate";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { approveAndMergeWorkflowRun } from "@/lib/workflow/git/merge";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeEvidence(
  kinds: TrustedVerificationEvidence["kind"][],
  patchFingerprint: string,
  generation: number,
  runId: string,
  overrides?: Partial<TrustedVerificationEvidence>
): TrustedVerificationEvidence[] {
  return kinds.map((kind, i) => ({
    evidenceId: `ev_${kind}_g${generation}_${i}`,
    runner: "vitest+playwright",
    kind,
    status: "passed",
    exitCode: 0,
    assertionsExecuted: 3,
    assertionsSkipped: 0,
    consoleErrors: 0,
    patchFingerprint,
    generation,
    runId,
    artifactIds: [],
    finishedAt: `2026-12-23T00:00:0${i}.000Z`,
    ...overrides,
  }));
}

describe("Card 61 · Unified verification gate before workflow auto/manual merge (N61A–N61C)", () => {
  let tmpRoot: string;
  let dbDir: string;
  let repoDir: string;
  let wtDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n4-61-"));
    dbDir = path.join(tmpRoot, "profile");
    repoDir = path.join(tmpRoot, "repo");
    wtDir = path.join(tmpRoot, "wt-run");
    fs.mkdirSync(repoDir, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);

    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Fixture User"]);
    git(repoDir, ["config", "user.email", "fixture@bitter.local"]);
    git(repoDir, ["config", "core.autocrlf", "false"]);
    fs.mkdirSync(path.join(repoDir, "components", "app"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "lib"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "components", "app", "save.tsx"), "<button>Old</button>\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "lib", "parser.ts"), "export const v = 1;\n", "utf8");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "baseline"]);
    git(repoDir, ["worktree", "add", "-b", "bitter/run-61", wtDir, "main"]);
  });

  afterEach(() => {
    closeEngineeringDb(dbDir);
    vi.unstubAllEnvs();
    try {
      git(repoDir, ["worktree", "remove", "--force", wtDir]);
    } catch {
      // ignore if already removed by merge
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function setupRun(autonomy: "full_auto" | "semi_auto") {
    const run = createWorkflowRun({
      taskId: null,
      workspaceId: "ws-n61",
      workspaceName: "fixture-repo",
      workspaceCwd: repoDir,
      title: "Card 61 fixture workflow",
      prompt: "Update save button",
      preset: "plan_build_review",
      autonomy,
    });
    updateWorkflowRun(run.id, {
      worktreePath: wtDir,
      worktreeBranch: "bitter/run-61",
      targetBranch: "refs/heads/main",
      status: "running",
    });
    return getWorkflowRun(run.id)!;
  }

  test("N61A: Valid review + all 5 UI evidence kinds on matching revision executes 1 real Git merge; backend follows backend policy", async () => {
    // 1. UI change with all 5 required evidence kinds -> merges once cleanly into main
    fs.writeFileSync(path.join(wtDir, "components", "app", "save.tsx"), "<button>Save</button>\n", "utf8");
    const uiDiff = await inspectWorktreeDiff(wtDir, repoDir);
    const uiFp =
      uiDiff.patchFingerprint ??
      computePatchFingerprint({ changedFiles: uiDiff.changedFiles, diffPreview: uiDiff.diffPreview });
    const run = setupRun("full_auto");

    const ctx = {
      run,
      runId: run.id,
      gitRoot: repoDir,
      workCwd: wtDir,
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];

    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);
    const decision = await finalizeApprovalGateStage(ctx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: uiFp,
      verifiedPatchFingerprint: uiFp,
      latestReviewSummary: "UI verified",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "npm run test:unit && npm run test:e2e",
      verifyOutput: "all passed",
      generation: 1,
      verificationEvidence: makeEvidence(
        ["unit", "negative_control", "browser", "dom", "visual"],
        uiFp,
        1,
        run.id
      ),
    });

    expect(decision?.allowMerge).toBe(true);
    expect(decision?.status).toBe("verified");
    expect(getWorkflowRun(run.id)?.status).toBe("merged");
    expect(git(repoDir, ["rev-parse", "HEAD"])).not.toBe(headBefore);
    expect(fs.readFileSync(path.join(repoDir, "components", "app", "save.tsx"), "utf8")).toContain(
      "<button>Save</button>"
    );

    // 2. Backend-only patch requires unit + negative_control (NOT browser/dom/visual)
    const wtBackend = path.join(tmpRoot, "wt-backend");
    git(repoDir, ["worktree", "add", "-b", "bitter/run-61-be", wtBackend, "main"]);
    fs.writeFileSync(path.join(wtBackend, "lib", "parser.ts"), "export const v = 2;\n", "utf8");
    const beDiff = await inspectWorktreeDiff(wtBackend, repoDir);
    const beFp =
      beDiff.patchFingerprint ??
      computePatchFingerprint({ changedFiles: beDiff.changedFiles, diffPreview: beDiff.diffPreview });
    const runBe = createWorkflowRun({
      taskId: null,
      workspaceId: "ws-n61",
      workspaceName: "fixture-repo",
      workspaceCwd: repoDir,
      title: "Backend parser update",
      prompt: "Update parser",
      preset: "plan_build_review",
      autonomy: "full_auto",
    });
    updateWorkflowRun(runBe.id, {
      worktreePath: wtBackend,
      worktreeBranch: "bitter/run-61-be",
      targetBranch: "refs/heads/main",
      status: "running",
    });
    const beCtx = {
      run: getWorkflowRun(runBe.id)!,
      runId: runBe.id,
      gitRoot: repoDir,
      workCwd: wtBackend,
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];

    const beDecision = await finalizeApprovalGateStage(beCtx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: beFp,
      verifiedPatchFingerprint: beFp,
      latestReviewSummary: "Backend verified",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "npm run test:unit",
      verifyOutput: "2 passed",
      generation: 1,
      verificationEvidence: makeEvidence(["unit", "negative_control"], beFp, 1, runBe.id),
    });
    expect(beDecision?.policy.required).toEqual(["unit", "negative_control"]);
    expect(beDecision?.allowMerge).toBe(true);
    expect(getWorkflowRun(runBe.id)?.status).toBe("merged");
    expect(fs.readFileSync(path.join(repoDir, "lib", "parser.ts"), "utf8")).toContain("export const v = 2;");
  });

  test("N61B: Unit-only UI pass, all-skipped tests, browser failure, and manual approve without evidence all block merge with zero Git commits", async () => {
    fs.writeFileSync(path.join(wtDir, "components", "app", "save.tsx"), "<button>Broken</button>\n", "utf8");
    const uiDiff = await inspectWorktreeDiff(wtDir, repoDir);
    const uiFp =
      uiDiff.patchFingerprint ??
      computePatchFingerprint({ changedFiles: uiDiff.changedFiles, diffPreview: uiDiff.diffPreview });
    const headBefore = git(repoDir, ["rev-parse", "HEAD"]);

    // Case 1: UI patch with unit-only passed -> full_auto does NOT merge & manual approve also rejects
    const run1 = setupRun("full_auto");
    const ctx1 = {
      run: run1,
      runId: run1.id,
      gitRoot: repoDir,
      workCwd: wtDir,
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];

    const d1 = await finalizeApprovalGateStage(ctx1, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: uiFp,
      verifiedPatchFingerprint: uiFp,
      latestReviewSummary: "unit only",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "npm run test:unit",
      verifyOutput: "Tests 2 passed (2)",
      generation: 1,
      verificationEvidence: makeEvidence(["unit"], uiFp, 1, run1.id),
    });
    expect(d1?.allowMerge).toBe(false);
    expect(d1?.missingEvidence).toEqual(
      expect.arrayContaining(["negative_control", "browser", "dom", "visual"])
    );
    expect(getWorkflowRun(run1.id)?.status).toBe("awaiting_approval");

    // Manual approve on the exact same run must ALSO be blocked by the unified gate!
    const manual1 = await approveAndMergeWorkflowRun(run1.id);
    expect(manual1.ok).toBe(false);
    expect(manual1.message).toMatch(/Missing fresh browser evidence/i);
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore);

    // Case 2: All tests skipped -> rejected
    const d2 = await finalizeApprovalGateStage(ctx1, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: uiFp,
      verifiedPatchFingerprint: uiFp,
      latestReviewSummary: "skipped",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "npm run test:unit",
      verifyOutput: "Tests 2 skipped (2)",
      generation: 1,
      verificationEvidence: makeEvidence(
        ["unit", "negative_control", "browser", "dom", "visual"],
        uiFp,
        1,
        run1.id,
        { assertionsExecuted: 2, assertionsSkipped: 2 }
      ),
    });
    expect(d2?.allowMerge).toBe(false);
    expect(d2?.status).toBe("failed");

    // Case 3: Browser failure -> rejected
    const badBrowser = [
      ...makeEvidence(["unit", "negative_control", "dom", "visual"], uiFp, 1, run1.id),
      ...makeEvidence(["browser"], uiFp, 1, run1.id, { status: "failed", exitCode: 1 }),
    ];
    const d3 = await finalizeApprovalGateStage(ctx1, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: uiFp,
      verifiedPatchFingerprint: uiFp,
      latestReviewSummary: "browser failed",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "playwright",
      verifyOutput: "1 failed",
      generation: 1,
      verificationEvidence: badBrowser,
    });
    expect(d3?.allowMerge).toBe(false);
    expect(d3?.status).toBe("failed");
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore);

    // Case 4: Legacy run without stored evidence -> manual approve blocked conservatively
    const legacyRun = setupRun("semi_auto");
    upsertWorkflowStageRun({
      runId: legacyRun.id,
      stageIndex: 1,
      stageKey: "merge_gate",
      role: "Approve & Merge",
      status: "waiting",
      handoff: { scopeFiles: ["components/app/save.tsx"], summary: "legacy", findings: [] },
    });
    updateWorkflowRun(legacyRun.id, { status: "awaiting_approval" });
    const manualLegacy = await approveAndMergeWorkflowRun(legacyRun.id);
    expect(manualLegacy.ok).toBe(false);
    expect(git(repoDir, ["rev-parse", "HEAD"])).toBe(headBefore);
  });

  test("N61C: Post-approval patch or generation drift blocks stale merge; fresh re-verification allows 2 concurrent clicks to produce exactly 1 Git merge", async () => {
    fs.writeFileSync(path.join(wtDir, "lib", "parser.ts"), "export const v = 2;\n", "utf8");
    const d1 = await inspectWorktreeDiff(wtDir, repoDir);
    const fp1 =
      d1.patchFingerprint ??
      computePatchFingerprint({ changedFiles: d1.changedFiles, diffPreview: d1.diffPreview });
    const run = setupRun("semi_auto");
    const ctx = {
      run,
      runId: run.id,
      gitRoot: repoDir,
      workCwd: wtDir,
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];

    await finalizeApprovalGateStage(ctx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: fp1,
      verifiedPatchFingerprint: fp1,
      latestReviewSummary: "v2 reviewed",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "npm run test:unit",
      verifyOutput: "2 passed",
      generation: 1,
      verificationEvidence: makeEvidence(["unit", "negative_control"], fp1, 1, run.id),
    });

    // 1. Wrong expected generation -> blocked
    const wrongGen = await approveAndMergeWorkflowRun(run.id, {
      expectedPatchFingerprint: fp1,
      expectedGeneration: 99,
    });
    expect(wrongGen.ok).toBe(false);
    expect(wrongGen.message).toMatch(/generation mismatch/i);

    // 2. Patch mutated on disk after approval -> stale merge blocked
    fs.writeFileSync(path.join(wtDir, "lib", "parser.ts"), "export const v = 3;\n", "utf8");
    const stalePatch = await approveAndMergeWorkflowRun(run.id, {
      expectedPatchFingerprint: fp1,
      expectedGeneration: 1,
    });
    expect(stalePatch.ok).toBe(false);
    expect(stalePatch.message).toMatch(/stale/i);

    // 3. Re-verify on new patch (generation 2) -> two concurrent merge clicks produce exactly 1 Git commit!
    const d2 = await inspectWorktreeDiff(wtDir, repoDir);
    const fp2 =
      d2.patchFingerprint ??
      computePatchFingerprint({ changedFiles: d2.changedFiles, diffPreview: d2.diffPreview });
    await finalizeApprovalGateStage(ctx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: fp2,
      verifiedPatchFingerprint: fp2,
      latestReviewSummary: "v3 reviewed",
      latestFindings: [],
      autoFixRounds: 1,
      verifyStatus: "passed",
      verifyCommand: "npm run test:unit",
      verifyOutput: "2 passed",
      generation: 2,
      verificationEvidence: makeEvidence(["unit", "negative_control"], fp2, 2, run.id),
    });

    const commitsBefore = Number(git(repoDir, ["rev-list", "--count", "HEAD"]));
    const [click1, click2] = await Promise.all([
      approveAndMergeWorkflowRun(run.id, { expectedPatchFingerprint: fp2, expectedGeneration: 2 }),
      approveAndMergeWorkflowRun(run.id, { expectedPatchFingerprint: fp2, expectedGeneration: 2 }),
    ]);
    const okCount = [click1, click2].filter((r) => r.ok).length;
    expect(okCount).toBe(1);
    const commitsAfter = Number(git(repoDir, ["rev-list", "--count", "HEAD"]));
    expect(commitsAfter - commitsBefore).toBeGreaterThanOrEqual(1);
    expect(fs.readFileSync(path.join(repoDir, "lib", "parser.ts"), "utf8")).toContain("export const v = 3;");
  });
});
