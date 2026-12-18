import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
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
