import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { createWorkflowWorktree, removeWorkflowWorktree } from "@/lib/workflow/git/worktree";

const tempDirs: string[] = [];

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

describe("inspectWorktreeDiff", () => {
  it("captures modified files, newly created untracked files, and ignores concurrent commits on main", async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-diff-test-"));
    tempDirs.push(repoDir);
    const git = (args: string[], cwd = repoDir) =>
      execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

    git(["init", "-b", "main"]);
    git(["config", "user.name", "Tester"]);
    git(["config", "user.email", "test@bitter.local"]);
    fs.writeFileSync(path.join(repoDir, "base.ts"), "export const x = 1;\n", "utf8");
    git(["add", "."]);
    git(["commit", "-m", "initial"]);

    const wt = await createWorkflowWorktree(repoDir, "wf_diff_case");
    expect(wt.ok).toBe(true);
    expect(wt.worktreePath).toBeTruthy();

    // Advance main concurrently while worktree is active (must NOT pollute worktree diff)
    fs.writeFileSync(path.join(repoDir, "concurrent-main.ts"), "export const m = 99;\n", "utf8");
    git(["add", "."]);
    git(["commit", "-m", "concurrent main commit"]);

    // Modify existing file and create brand new untracked file inside isolated worktree
    fs.writeFileSync(path.join(wt.worktreePath!, "base.ts"), "export const x = 2;\n", "utf8");
    fs.writeFileSync(
      path.join(wt.worktreePath!, "brand-new.ts"),
      "export const created = true;\n",
      "utf8"
    );

    const diff = await inspectWorktreeDiff(wt.worktreePath!, repoDir);
    expect(diff.changedFiles).toContain("base.ts");
    expect(diff.changedFiles).toContain("brand-new.ts");
    expect(diff.changedFiles).not.toContain("concurrent-main.ts");
    expect(diff.diffPreview).toContain("+++ b/brand-new.ts");
    expect(diff.diffPreview).toContain("+export const created = true;");
    expect(diff.insertions).toBeGreaterThanOrEqual(2);

    await removeWorkflowWorktree(repoDir, wt.worktreePath, wt.branch);
  });
});
