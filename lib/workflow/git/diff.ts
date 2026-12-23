import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { runGit, runGitRaw } from "@/lib/workflow/git/git-exec";
import {
  computePatchFingerprint,
  CURRENT_PATCH_FINGERPRINT_VERSION,
} from "@/lib/workflow/review-loop-guard";
import type { PatchManifestEntry, WorktreeDiffSnapshot } from "@/lib/workflow/types";

interface RawStatusRecord {
  path: string;
  operation: PatchManifestEntry["operation"];
  staged: boolean;
  unstaged: boolean;
  renameFrom: string | null;
}

function mapPorcelainOperation(xy: string): PatchManifestEntry["operation"] {
  if (xy === "??") return "untracked";
  if (xy.includes("R")) return "renamed";
  if (xy.includes("C")) return "copied";
  if (xy.includes("D")) return "deleted";
  if (xy.includes("A")) return "added";
  return "modified";
}

async function collectPorcelainChanges(
  worktreePath: string,
  changedSet: Set<string>
): Promise<{ untrackedFiles: string[]; statusMap: Map<string, RawStatusRecord> }> {
  const untrackedFiles: string[] = [];
  const statusMap = new Map<string, RawStatusRecord>();
  try {
    const rawZ = await runGitRaw(worktreePath, ["status", "--porcelain=v1", "-z", "-uall"]);
    const tokens = rawZ.split("\0");
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i];
      if (!entry || entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const filePath = entry.slice(3).trim().replace(/\\/g, "/");
      if (!filePath) continue;
      let renameFrom: string | null = null;
      if (xy.includes("R") || xy.includes("C")) {
        renameFrom = (tokens[i + 1] ?? "").trim().replace(/\\/g, "/") || null;
        i += 1;
      }
      changedSet.add(filePath);
      if (xy === "??") untrackedFiles.push(filePath);
      statusMap.set(filePath, {
        path: filePath,
        operation: mapPorcelainOperation(xy),
        staged: xy !== "??" && xy[0] !== " ",
        unstaged: xy === "??" || xy[1] !== " ",
        renameFrom,
      });
    }
  } catch {
    // Fallback ignored
  }
  return { untrackedFiles, statusMap };
}

async function collectCommittedBranchDiff(
  worktreePath: string,
  mainGitRoot: string | null | undefined,
  changedSet: Set<string>,
  statusMap: Map<string, RawStatusRecord>
): Promise<{ committedDiff: string; baseSha: string }> {
  let baseSha = "";
  const wtHead = await runGit(worktreePath, ["rev-parse", "HEAD"]);
  if (wtHead.ok && wtHead.stdout) baseSha = wtHead.stdout.trim();
  if (!mainGitRoot) return { committedDiff: "", baseSha };

  const mainHead = await runGit(mainGitRoot, ["rev-parse", "HEAD"]);
  if (!mainHead.ok || !mainHead.stdout) return { committedDiff: "", baseSha };
  const mergeBase = await runGit(worktreePath, ["merge-base", mainHead.stdout.trim(), "HEAD"]);
  if (mergeBase.ok && mergeBase.stdout) baseSha = mergeBase.stdout.trim();

  // Three-dot merge-base diff prevents commits merged to main by concurrent workflows from appearing as reverse deletions
  const range = `${mainHead.stdout.trim()}...HEAD`;
  const namesRes = await runGit(worktreePath, ["diff", "--name-status", range]);
  if (namesRes.ok && namesRes.stdout) {
    for (const line of namesRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const cols = line.split("\t");
      const code = (cols[0] ?? "").trim();
      const p = (code.startsWith("R") || code.startsWith("C") ? cols[2] : cols[1])?.trim().replace(/\\/g, "/");
      if (!p) continue;
      changedSet.add(p);
      if (!statusMap.has(p)) {
        statusMap.set(p, {
          path: p,
          operation: code.startsWith("D")
            ? "deleted"
            : code.startsWith("A")
              ? "added"
              : code.startsWith("R")
                ? "renamed"
                : code.startsWith("C")
                  ? "copied"
                  : "modified",
          staged: false,
          unstaged: false,
          renameFrom: code.startsWith("R") || code.startsWith("C") ? (cols[1] ?? "").trim().replace(/\\/g, "/") : null,
        });
      }
    }
  }
  const cDiffRes = await runGit(worktreePath, ["diff", range]);
  return { committedDiff: cDiffRes.ok ? cDiffRes.stdout : "", baseSha };
}

function hashFileBytesStable(absPath: string): { ok: true; sha256: string; isBinary: boolean; mode: string } | { ok: false } {
  try {
    const statBefore = fs.statSync(absPath);
    if (!statBefore.isFile()) return { ok: false };
    const hash = crypto.createHash("sha256");
    let isBinary = false;
    const fd = fs.openSync(absPath, "r");
    try {
      const chunk = Buffer.allocUnsafe(64 * 1024);
      let firstChunk = true;
      while (true) {
        const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
        if (bytesRead <= 0) break;
        const slice = bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead);
        if (firstChunk && slice.includes(0)) isBinary = true;
        firstChunk = false;
        hash.update(slice);
      }
    } finally {
      fs.closeSync(fd);
    }
    const statAfter = fs.statSync(absPath);
    if (statAfter.size !== statBefore.size || statAfter.mtimeMs !== statBefore.mtimeMs) {
      return { ok: false };
    }
    return {
      ok: true,
      sha256: hash.digest("hex"),
      isBinary,
      mode: (statBefore.mode & 0o777).toString(8).padStart(4, "0"),
    };
  } catch {
    return { ok: false };
  }
}

async function buildFullPatchManifest(
  worktreePath: string,
  fullChangedFiles: string[],
  statusMap: Map<string, RawStatusRecord>
): Promise<{ entries: PatchManifestEntry[]; complete: boolean }> {
  const rootResolved = path.resolve(worktreePath);
  const entries: PatchManifestEntry[] = [];
  let complete = true;

  for (const rel of fullChangedFiles) {
    const rec = statusMap.get(rel) ?? {
      path: rel,
      operation: "modified" as const,
      staged: false,
      unstaged: false,
      renameFrom: null,
    };
    const abs = path.resolve(worktreePath, rel);
    if (!abs.startsWith(rootResolved)) {
      complete = false;
      continue;
    }

    let stagedSha256: string | null = null;
    if (rec.staged && rec.operation !== "deleted") {
      const idxRes = await runGit(worktreePath, ["rev-parse", `:${rel}`]);
      if (idxRes.ok && idxRes.stdout) stagedSha256 = idxRes.stdout.trim();
    }

    if (rec.operation === "deleted" || !fs.existsSync(abs)) {
      if (rec.operation !== "deleted") {
        complete = false;
      }
      entries.push({
        path: rel,
        operation: "deleted",
        staged: rec.staged,
        unstaged: rec.unstaged,
        renameFrom: rec.renameFrom,
        mode: "deleted",
        isBinary: false,
        bytesSha256: null,
        stagedSha256,
      });
      continue;
    }

    const hashed = hashFileBytesStable(abs);
    if (!hashed.ok) {
      complete = false;
      continue;
    }
    entries.push({
      path: rel,
      operation: rec.operation,
      staged: rec.staged,
      unstaged: rec.unstaged,
      renameFrom: rec.renameFrom,
      mode: hashed.mode,
      isBinary: hashed.isBinary,
      bytesSha256: hashed.sha256,
      stagedSha256,
    });
  }

  return { entries, complete };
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
 * Inspects ALL changes inside an isolated worktree, keeping UI presentation bounded
 * (`changedFiles` <= 60, `diffPreview` <= 22k) while computing an UNTRUNCATED byte-accurate
 * `patchManifest` and versioned `patchFingerprint` (v2) for authoritative gate decisions.
 */
export async function inspectWorktreeDiff(
  worktreePath: string,
  mainGitRoot?: string | null
): Promise<WorktreeDiffSnapshot> {
  const changedSet = new Set<string>();
  const { untrackedFiles, statusMap } = await collectPorcelainChanges(worktreePath, changedSet);
  const { committedDiff, baseSha } = await collectCommittedBranchDiff(
    worktreePath,
    mainGitRoot,
    changedSet,
    statusMap
  );
  const workingDiffRes = await runGit(worktreePath, ["diff", "HEAD"]);
  const workingDiff = workingDiffRes.ok ? workingDiffRes.stdout : "";
  const newFileChunks = renderUntrackedChunks(worktreePath, untrackedFiles);

  const fullChangedFiles = Array.from(changedSet).sort();
  const changedFiles = fullChangedFiles.slice(0, 60);
  const parts = [committedDiff, workingDiff, ...newFileChunks].filter(Boolean);
  let diffPreview = parts.join("\n\n");
  if (!diffPreview && changedFiles.length > 0) {
    diffPreview = `Modified / created files:\n${changedFiles.map((f) => `+ ${f}`).join("\n")}`;
  }

  const { entries: patchManifest, complete: manifestComplete } = await buildFullPatchManifest(
    worktreePath,
    fullChangedFiles,
    statusMap
  );
  const patchFingerprint = computePatchFingerprint({
    changedFiles: fullChangedFiles,
    diffPreview,
    baseSha,
    patchManifest,
    manifestComplete,
  });

  const { insertions, deletions } = countDiffLineStats(diffPreview);
  return {
    changedFiles,
    diffPreview: diffPreview.slice(0, 22_000),
    insertions,
    deletions,
    baseSha,
    fullChangedFiles,
    fingerprintVersion: CURRENT_PATCH_FINGERPRINT_VERSION,
    patchManifest,
    manifestComplete,
    patchFingerprint,
  };
}
