import "server-only";

import fs from "node:fs";
import path from "node:path";
import { runGit, runGitRaw } from "@/lib/workflow/git/git-exec";
import type { WorktreeDiffSnapshot } from "@/lib/workflow/types";

async function collectPorcelainChanges(
  worktreePath: string,
  changedSet: Set<string>
): Promise<string[]> {
  const untrackedFiles: string[] = [];
  try {
    const rawZ = await runGitRaw(worktreePath, ["status", "--porcelain=v1", "-z"]);
    const tokens = rawZ.split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const filePath = entry.slice(3).trim();
      if (!filePath) continue;
      if (xy.includes("R") || xy.includes("C")) i += 1;
      changedSet.add(filePath);
      if (xy === "??") untrackedFiles.push(filePath);
    }
  } catch {
    // Fallback ignored
  }
  return untrackedFiles;
}

async function collectCommittedBranchDiff(
  worktreePath: string,
  mainGitRoot: string | null | undefined,
  changedSet: Set<string>
): Promise<string> {
  if (!mainGitRoot) return "";
  const mainHead = await runGit(mainGitRoot, ["rev-parse", "HEAD"]);
  if (!mainHead.ok || !mainHead.stdout) return "";

  // Three-dot merge-base diff prevents commits merged to main by concurrent workflows from appearing as reverse deletions
  const range = `${mainHead.stdout}...HEAD`;
  const namesRes = await runGit(worktreePath, ["diff", "--name-only", range]);
  if (namesRes.ok && namesRes.stdout) {
    for (const f of namesRes.stdout.split(/\r?\n/)) {
      const clean = f.trim();
      if (clean) changedSet.add(clean);
    }
  }
  const cDiffRes = await runGit(worktreePath, ["diff", range]);
  return cDiffRes.ok ? cDiffRes.stdout : "";
}

function renderUntrackedChunks(worktreePath: string, untrackedFiles: string[]): string[] {
  const chunks: string[] = [];
  let budget = 10_000;
  const rootResolved = path.resolve(worktreePath);

  for (const rel of untrackedFiles.slice(0, 15)) {
    if (budget <= 0) break;
    const abs = path.resolve(worktreePath, rel);
    if (!abs.startsWith(rootResolved)) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 128 * 1024) continue;
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue;
      const lines = buf.toString("utf8").split(/\r?\n/).slice(0, 180);
      const chunk = [`--- /dev/null`, `+++ b/${rel}`, ...lines.map((l) => `+${l}`)].join("\n");
      chunks.push(chunk.slice(0, budget));
      budget -= chunk.length;
    } catch {
      // Skip unreadable file
    }
  }
  return chunks;
}

function countDiffLineStats(diffPreview: string): { insertions: number; deletions: number } {
  let insertions = 0;
  let deletions = 0;
  for (const line of diffPreview.split(/\r?\n/)) {
    if (line.startsWith("+") && !line.startsWith("+++")) insertions += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }
  return { insertions, deletions };
}

/**
 * Inspects ALL changes inside an isolated worktree:
 * - Committed commits on the workflow branch (vs merge-base with main repo HEAD)
 * - Staged & unstaged tracked modifications (`git diff HEAD`)
 * - Newly created untracked text files (formatted as unified diff chunks)
 */
export async function inspectWorktreeDiff(
  worktreePath: string,
  mainGitRoot?: string | null
): Promise<WorktreeDiffSnapshot> {
  const changedSet = new Set<string>();
  const untrackedFiles = await collectPorcelainChanges(worktreePath, changedSet);
  const committedDiff = await collectCommittedBranchDiff(worktreePath, mainGitRoot, changedSet);
  const workingDiffRes = await runGit(worktreePath, ["diff", "HEAD"]);
  const workingDiff = workingDiffRes.ok ? workingDiffRes.stdout : "";
  const newFileChunks = renderUntrackedChunks(worktreePath, untrackedFiles);

  const parts = [committedDiff, workingDiff, ...newFileChunks].filter(Boolean);
  const changedFiles = Array.from(changedSet).slice(0, 60);
  let diffPreview = parts.join("\n\n");
  if (!diffPreview && changedFiles.length > 0) {
    diffPreview = `Modified / created files:\n${changedFiles.map((f) => `+ ${f}`).join("\n")}`;
  }

  const { insertions, deletions } = countDiffLineStats(diffPreview);
  return {
    changedFiles,
    diffPreview: diffPreview.slice(0, 22_000),
    insertions,
    deletions,
  };
}
