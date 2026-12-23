import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeEngineeringDb,
  createWorkflowRun,
  getWorkflowRun,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { createWorkflowWorktree } from "@/lib/workflow/git/worktree";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import {
  approveAndMergeWorkflowRun,
  convertAuditRunToTasks,
  discardWorkflowRun,
  enqueueWorkflowRun,
  pruneStaleWorkflowWorktrees,
  requestChangesOnWorkflowRun,
  stopWorkflowRun,
} from "@/lib/workflow-orchestrator";

const tempDirs: string[] = [];
let dataDir: string;

vi.mock("@/lib/mcp-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mcp-store")>()),
  getBitterDataDir: () => dataDir,
}));

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  dataDir = makeTempDir("bitter-wf-data-");
});

afterEach(() => {
  closeEngineeringDb();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows handle lag
    }
  }
});

describe("workflow orchestrator guards & real git worktree pruning", () => {
  it("rejects missing or non-directory workspaceCwd in enqueueWorkflowRun", () => {
    const tmp = makeTempDir("bitter-wf-cwd-");
    const dummyFile = path.join(tmp, "file.txt");
    fs.writeFileSync(dummyFile, "x", "utf8");

    expect(() =>
      enqueueWorkflowRun({
        workspaceId: "ws_test",
        workspaceCwd: path.join(tmp, "missing-dir"),
        prompt: "test",
      })
    ).toThrow(/valid local workspace folder/i);

    expect(() =>
      enqueueWorkflowRun({
        workspaceId: "ws_test",
        workspaceCwd: dummyFile,
        prompt: "test",
      })
    ).toThrow(/valid local workspace folder/i);
  });

  it("returns structured errors on unknown runs across lifecycle actions", async () => {
    const missingId = "wf_does_not_exist_999";
    expect(stopWorkflowRun(missingId).ok).toBe(false);
    expect(requestChangesOnWorkflowRun(missingId, "").ok).toBe(false);
    expect(requestChangesOnWorkflowRun(missingId, "please fix").ok).toBe(false);
    expect((await approveAndMergeWorkflowRun(missingId)).ok).toBe(false);
    expect((await discardWorkflowRun(missingId)).ok).toBe(false);
    expect(convertAuditRunToTasks(missingId).ok).toBe(false);
  });

  it("retains the worktree on another branch and merges after switching back to its target", async () => {
    const repoDir = makeTempDir("bitter-wf-merge-");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@bitter.local");
    git("commit", "--allow-empty", "-m", "initial");
    const run = createWorkflowRun({
      workspaceId: "workspace",
      workspaceCwd: repoDir,
      title: "Merge only to main",
      prompt: "Add a file",
    });
    const worktree = await createWorkflowWorktree(repoDir, run.id);
    expect(worktree).toMatchObject({ ok: true, targetBranch: "refs/heads/main" });
    fs.writeFileSync(path.join(worktree.worktreePath!, "change.txt"), "workflow");
    const wtDiff = await inspectWorktreeDiff(worktree.worktreePath!, repoDir);
    const wtFp =
      wtDiff.patchFingerprint ??
      computePatchFingerprint({
        changedFiles: wtDiff.changedFiles,
        diffPreview: wtDiff.diffPreview,
      });
    upsertWorkflowStageRun({
      runId: run.id,
      stageIndex: 1,
      stageKey: "merge_gate",
      role: "Approve & Merge",
      status: "waiting",
      handoff: {
        scopeFiles: wtDiff.changedFiles,
        summary: "Verified backend fixture",
        findings: [],
        reviewIncomplete: false,
        patchFingerprint: wtFp,
        generation: 1,
        verificationEvidence: [
          {
            evidenceId: "ev-lc-unit",
            runner: "vitest",
            kind: "unit",
            status: "passed",
            exitCode: 0,
            assertionsExecuted: 2,
            assertionsSkipped: 0,
            consoleErrors: 0,
            patchFingerprint: wtFp,
            generation: 1,
            runId: run.id,
            artifactIds: [],
            finishedAt: "2026-12-23T00:00:00.000Z",
          },
          {
            evidenceId: "ev-lc-neg",
            runner: "vitest",
            kind: "negative_control",
            status: "passed",
            exitCode: 0,
            assertionsExecuted: 1,
            assertionsSkipped: 0,
            consoleErrors: 0,
            patchFingerprint: wtFp,
            generation: 1,
            runId: run.id,
            artifactIds: [],
            finishedAt: "2026-12-23T00:00:01.000Z",
          },
        ],
      },
    });
    updateWorkflowRun(run.id, {
      status: "awaiting_approval",
      worktreePath: worktree.worktreePath,
      worktreeBranch: worktree.branch,
      targetBranch: worktree.targetBranch,
    });
    expect(getWorkflowRun(run.id)?.targetBranch).toBe("refs/heads/main");

    git("switch", "-c", "feature");
    const featureHead = git("rev-parse", "HEAD");
    expect(await approveAndMergeWorkflowRun(run.id)).toMatchObject({
      ok: false,
      message: expect.stringContaining("'main'"),
    });
    expect(git("rev-parse", "HEAD")).toBe(featureHead);
    expect(fs.existsSync(path.join(repoDir, "change.txt"))).toBe(false);
    expect(fs.existsSync(worktree.worktreePath!)).toBe(true);
    expect(getWorkflowRun(run.id)?.status).toBe("awaiting_approval");

    git("switch", "main");
    updateWorkflowRun(run.id, { targetBranch: null });
    expect(await approveAndMergeWorkflowRun(run.id)).toMatchObject({
      ok: false,
      message: expect.stringContaining("no recorded target branch"),
    });
    updateWorkflowRun(run.id, { targetBranch: worktree.targetBranch });
    expect(await approveAndMergeWorkflowRun(run.id)).toMatchObject({ ok: true });
    expect(git("rev-parse", "feature")).toBe(featureHead);
    expect(fs.readFileSync(path.join(repoDir, "change.txt"), "utf8")).toBe("workflow");
  });

  it("prunes orphaned bitter-workflow/* worktrees in a real Git repo without touching non-workflow branches", async () => {
    const repoDir = makeTempDir("bitter-wf-git-");
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@bitter.local"]);
    fs.writeFileSync(path.join(repoDir, "index.ts"), "export const a = 1;\n", "utf8");
    git(["add", "."]);
    git(["commit", "-m", "init"]);

    const wtRoot = path.join(repoDir, ".bitter-worktrees", "orphan_run");
    fs.mkdirSync(path.dirname(wtRoot), { recursive: true });
    git(["worktree", "add", "-b", "bitter-workflow/orphan_run", wtRoot, "HEAD"]);

    // Legacy non-workflow worktree under .bitter-worktrees must NOT be pruned
    const legacyWt = path.join(repoDir, ".bitter-worktrees", "legacy_agent");
    git(["worktree", "add", "-b", "bitter-agent/legacy_agent", legacyWt, "HEAD"]);

    const res = await pruneStaleWorkflowWorktrees(repoDir);
    expect(res.ok).toBe(true);
    expect(res.pruned).toBe(1);
    expect(fs.existsSync(wtRoot)).toBe(false);
    expect(fs.existsSync(legacyWt)).toBe(true);

    // Cleanup legacy worktree before temp dir removal
    git(["worktree", "remove", "--force", legacyWt]);
    git(["branch", "-D", "bitter-agent/legacy_agent"]);
  });
});
