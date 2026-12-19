import "server-only";

import fs from "node:fs";
import path from "node:path";
import { invalidateEngineeringMetricsCache } from "@/lib/engineering-metrics";
import {
  listAllActiveWorkflowWorktreePaths,
  normalizeWorktreePathKey,
} from "@/lib/engineering-store";
import {
  ensureGitInfoExclude,
  resolveGitRoot,
  runGit,
} from "@/lib/workflow/git/git-exec";

export async function createWorkflowWorktree(
  gitRoot: string,
  runId: string
): Promise<{ ok: boolean; worktreePath?: string; branch?: string; targetBranch?: string; error?: string }> {
  const target = await runGit(gitRoot, ["symbolic-ref", "--quiet", "HEAD"]);
  if (!target.ok || !target.stdout.startsWith("refs/heads/")) {
    return { ok: false, error: "Check out a local branch before starting a workflow." };
  }
  ensureGitInfoExclude(gitRoot);
  const baseDir = path.join(gitRoot, ".bitter-worktrees");
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
  const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  const worktreePath = path.join(baseDir, safeId);
  const branch = `bitter-workflow/${safeId}`;
  const addRes = await runGit(gitRoot, ["worktree", "add", "-b", branch, worktreePath, target.stdout]);
  if (!addRes.ok) {
    return {
      ok: false,
      error: addRes.stderr || "Failed to create isolated workflow worktree",
    };
  }
  return { ok: true, worktreePath, branch, targetBranch: target.stdout };
}

export async function removeWorkflowWorktree(
  gitRoot: string,
  worktreePath?: string | null,
  branch?: string | null
): Promise<void> {
  if (worktreePath) {
    await runGit(gitRoot, ["worktree", "remove", "--force", worktreePath]);
    try {
      if (fs.existsSync(worktreePath)) {
        fs.rmSync(worktreePath, { recursive: true, force: true });
      }
    } catch {
      // Ignore Windows locked temp files
    }
  }
  if (branch) {
    await runGit(gitRoot, ["branch", "-D", branch]);
  }
}

export async function pruneStaleWorkflowWorktrees(
  localCwd: string
): Promise<{ ok: boolean; pruned: number }> {
  const gitRoot = await resolveGitRoot(localCwd);
  if (!gitRoot) return { ok: false, pruned: 0 };
  // Check ALL active workflow runs across EVERY workspace (never prune another workspace's active worktree)
  const globalActivePaths = listAllActiveWorkflowWorktreePaths();
  const wtRes = await runGit(gitRoot, ["worktree", "list", "--porcelain"]);
  if (!wtRes.ok) return { ok: false, pruned: 0 };

  let pruned = 0;
  const blocks = wtRes.stdout.split(/\r?\n\r?\n/);
  for (const blk of blocks) {
    const wtLine = blk.split(/\r?\n/).find((l) => l.startsWith("worktree "));
    const brLine = blk.split(/\r?\n/).find((l) => l.startsWith("branch "));
    if (!wtLine) continue;
    const wtPath = wtLine.slice("worktree ".length).trim();
    if (!wtPath.includes(".bitter-worktrees")) continue;
    const branch = brLine ? brLine.slice("branch refs/heads/".length).trim() : null;
    if (!branch?.startsWith("bitter-workflow/")) continue;
    if (globalActivePaths.has(normalizeWorktreePathKey(wtPath))) continue;
    await removeWorkflowWorktree(gitRoot, wtPath, branch);
    pruned += 1;
  }
  await runGit(gitRoot, ["worktree", "prune"]);
  invalidateEngineeringMetricsCache();
  return { ok: true, pruned };
}
