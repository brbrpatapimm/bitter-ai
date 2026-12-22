import "server-only";

import fs from "node:fs";
import path from "node:path";
import {
  isBuildOrTestArtifactPath,
  isExcludedSecretOrDepPath,
  normalizeRepoRelPath,
  sha256Buffer,
} from "@/lib/tournament/baseline";

export type WaveFileOperation = "create" | "modify" | "rename" | "delete";

export interface WaveManifestEntry {
  relPath: string;
  operation: WaveFileOperation;
  hash: string | null;
  mode: number | null;
  taskId: string;
  owner: string;
  version: number;
  recordedAt: number;
  previousPath?: string;
}

interface RepoWaveManifestState {
  version: number;
  entries: Map<string, WaveManifestEntry>;
}

const MAX_WAVE_COPY_BYTES = 2 * 1024 * 1024;
const repoManifests = new Map<string, RepoWaveManifestState>();

function repoKey(repoRoot: string): string {
  return path.resolve(repoRoot).toLowerCase();
}

function isPathInsideRoot(rootDir: string, candidateAbs: string): boolean {
  const rootNorm = path.resolve(rootDir).toLowerCase();
  const candNorm = path.resolve(candidateAbs).toLowerCase();
  const prefix = rootNorm.endsWith(path.sep) ? rootNorm : `${rootNorm}${path.sep}`;
  return candNorm === rootNorm || candNorm.startsWith(prefix);
}

function isSafeNonEscapingRegularFile(
  repoRoot: string,
  relPath: string
): { safe: true; absPath: string; buf: Buffer; hash: string; mode: number } | { safe: false; reason: string } {
  const norm = normalizeRepoRelPath(relPath);
  if (!norm || norm.startsWith("..") || path.isAbsolute(norm)) {
    return { safe: false, reason: `unsafe_relative_path:${relPath}` };
  }
  if (isExcludedSecretOrDepPath(norm) || isBuildOrTestArtifactPath(norm)) {
    return { safe: false, reason: `excluded_secret_or_dep:${norm}` };
  }
  const absPath = path.resolve(repoRoot, norm);
  if (!isPathInsideRoot(repoRoot, absPath)) {
    return { safe: false, reason: `outside_repo_root:${norm}` };
  }
  if (!fs.existsSync(absPath)) {
    return { safe: false, reason: `missing_file:${norm}` };
  }
  const lst = fs.lstatSync(absPath);
  if (lst.isSymbolicLink()) {
    try {
      const real = fs.realpathSync(absPath);
      if (!isPathInsideRoot(repoRoot, real)) {
        return { safe: false, reason: `symlink_escape:${norm}` };
      }
      return { safe: false, reason: `symlink_not_materialized:${norm}` };
    } catch {
      return { safe: false, reason: `broken_symlink:${norm}` };
    }
  }
  if (!lst.isFile()) {
    return { safe: false, reason: `not_regular_file:${norm}` };
  }
  if (lst.size > MAX_WAVE_COPY_BYTES) {
    return { safe: false, reason: `file_too_large:${norm}` };
  }
  // Ensure no intermediate directory component is a symlink/junction escaping repoRoot
  try {
    const realParent = fs.realpathSync(path.dirname(absPath));
    const realRoot = fs.realpathSync(repoRoot);
    if (!isPathInsideRoot(realRoot, realParent)) {
      return { safe: false, reason: `parent_symlink_escape:${norm}` };
    }
  } catch {
    return { safe: false, reason: `parent_realpath_failed:${norm}` };
  }
  const buf = fs.readFileSync(absPath);
  return {
    safe: true,
    absPath,
    buf,
    hash: sha256Buffer(buf),
    mode: lst.mode,
  };
}

/**
 * Parses touched paths and operation kinds from a unified/binary `git diff` patch.
 */
export function parsePatchTouchedPaths(
  patchText: string
): Array<{ relPath: string; operation: WaveFileOperation; previousPath?: string }> {
  const results: Array<{ relPath: string; operation: WaveFileOperation; previousPath?: string }> = [];
  const blocks = patchText.split(/^diff --git /m).slice(1);
  for (const block of blocks) {
    const firstLine = block.split(/\r?\n/, 1)[0] ?? "";
    const m = /^a\/(.+?)\s+b\/(.+)$/.exec(firstLine.trim());
    if (!m) continue;
    const oldPath = normalizeRepoRelPath(m[1]);
    const newPath = normalizeRepoRelPath(m[2]);
    const isNew = /^new file mode /m.test(block);
    const isDeleted = /^deleted file mode /m.test(block);
    const isRenamed = /^rename from /m.test(block) && /^rename to /m.test(block);
    if (isDeleted) {
      results.push({ relPath: oldPath, operation: "delete" });
    } else if (isRenamed) {
      results.push({ relPath: newPath, operation: "rename", previousPath: oldPath });
    } else if (isNew) {
      results.push({ relPath: newPath, operation: "create" });
    } else {
      results.push({ relPath: newPath, operation: "modify" });
    }
  }
  return results;
}

/**
 * Records authorized files integrated into `repoRoot` by a completed isolated subagent wave.
 */
export function recordIntegratedWaveOutput(params: {
  repoRoot: string;
  taskId: string;
  owner: string;
  touched: Array<{ relPath: string; operation: WaveFileOperation; previousPath?: string }>;
  nowMs?: number;
}): WaveManifestEntry[] {
  const key = repoKey(params.repoRoot);
  let state = repoManifests.get(key);
  if (!state) {
    state = { version: 0, entries: new Map() };
    repoManifests.set(key, state);
  }
  state.version += 1;
  const version = state.version;
  const now = params.nowMs ?? Date.now();
  const recorded: WaveManifestEntry[] = [];

  for (const item of params.touched) {
    const norm = normalizeRepoRelPath(item.relPath);
    if (!norm || isExcludedSecretOrDepPath(norm) || isBuildOrTestArtifactPath(norm)) continue;

    if (item.operation === "delete") {
      const entry: WaveManifestEntry = {
        relPath: norm,
        operation: "delete",
        hash: null,
        mode: null,
        taskId: params.taskId,
        owner: params.owner,
        version,
        recordedAt: now,
      };
      state.entries.set(norm, entry);
      recorded.push(entry);
      continue;
    }

    if (item.operation === "rename" && item.previousPath) {
      const prevNorm = normalizeRepoRelPath(item.previousPath);
      if (prevNorm && prevNorm !== norm) {
        state.entries.set(prevNorm, {
          relPath: prevNorm,
          operation: "delete",
          hash: null,
          mode: null,
          taskId: params.taskId,
          owner: params.owner,
          version,
          recordedAt: now,
        });
      }
    }

    const check = isSafeNonEscapingRegularFile(params.repoRoot, norm);
    if (!check.safe) continue;
    const entry: WaveManifestEntry = {
      relPath: norm,
      operation: item.operation,
      hash: check.hash,
      mode: check.mode,
      taskId: params.taskId,
      owner: params.owner,
      version,
      recordedAt: now,
      ...(item.previousPath ? { previousPath: normalizeRepoRelPath(item.previousPath) } : {}),
    };
    state.entries.set(norm, entry);
    recorded.push(entry);
  }

  return recorded;
}

export function getAuthorizedWaveManifest(repoRoot: string): WaveManifestEntry[] {
  const state = repoManifests.get(repoKey(repoRoot));
  if (!state) return [];
  return Array.from(state.entries.values()).sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export function clearWaveManifest(repoRoot: string): void {
  repoManifests.delete(repoKey(repoRoot));
}

/**
 * Materializes ONLY authorized wave-manifest files (and explicit allowlisted paths) into
 * the child's detached worktree, verifying byte hashes before & after copy to detect
 * mid-copy mutations (FK35C) and blocking escaping symlinks / private files (FK35B).
 */
export function materializeAuthorizedWaveBaseline(params: {
  repoRoot: string;
  wtDir: string;
  explicitIncludePaths?: string[];
  onBeforeEntryCopy?: (relPath: string) => void;
}):
  | { ok: true; materializedPaths: string[]; deletedPaths: string[] }
  | { ok: false; code: "baseline_drift" | "baseline_security_blocked" | "baseline_copy_failed"; error: string; path?: string } {
  const manifestEntries = getAuthorizedWaveManifest(params.repoRoot);
  const entryMap = new Map<string, WaveManifestEntry>(
    manifestEntries.map((e) => [e.relPath, e])
  );

  for (const rawInc of params.explicitIncludePaths ?? []) {
    const norm = normalizeRepoRelPath(rawInc);
    if (!norm || entryMap.has(norm)) continue;
    const check = isSafeNonEscapingRegularFile(params.repoRoot, norm);
    if (!check.safe) continue;
    entryMap.set(norm, {
      relPath: norm,
      operation: "create",
      hash: check.hash,
      mode: check.mode,
      taskId: "explicit-baseline",
      owner: "caller",
      version: 0,
      recordedAt: Date.now(),
    });
  }

  const ordered = Array.from(entryMap.values()).sort((a, b) =>
    a.relPath.localeCompare(b.relPath)
  );
  if (ordered.length === 0) {
    return { ok: true, materializedPaths: [], deletedPaths: [] };
  }

  // Phase 1: Capture pre-copy verified snapshot of all non-delete entries
  const preSnapshots = new Map<string, { expectedHash: string; existed: boolean }>();
  for (const entry of ordered) {
    if (entry.operation === "delete") {
      preSnapshots.set(entry.relPath, { expectedHash: "", existed: false });
      continue;
    }
    const check = isSafeNonEscapingRegularFile(params.repoRoot, entry.relPath);
    if (!check.safe) {
      // File may have been deleted cleanly by user/later step if missing; skip only if missing
      if (check.reason.startsWith("missing_file:")) continue;
      return {
        ok: false,
        code: "baseline_security_blocked",
        path: entry.relPath,
        error: `Refused to materialize unsafe baseline entry "${entry.relPath}" (${check.reason}).`,
      };
    }
    preSnapshots.set(entry.relPath, { expectedHash: check.hash, existed: true });
  }

  const materializedPaths: string[] = [];
  const deletedPaths: string[] = [];

  // Phase 2: Copy each entry into wtDir, checking for mid-copy drift
  for (const entry of ordered) {
    const snap = preSnapshots.get(entry.relPath);
    if (!snap) continue;

    if (params.onBeforeEntryCopy) {
      params.onBeforeEntryCopy(entry.relPath);
    }

    const destAbs = path.resolve(params.wtDir, entry.relPath);
    if (!isPathInsideRoot(params.wtDir, destAbs)) {
      return {
        ok: false,
        code: "baseline_security_blocked",
        path: entry.relPath,
        error: `Baseline destination escapes worktree: ${entry.relPath}`,
      };
    }

    if (!snap.existed) {
      if (fs.existsSync(destAbs)) {
        fs.rmSync(destAbs, { force: true });
        deletedPaths.push(entry.relPath);
      }
      continue;
    }

    // Re-read and verify byte hash has NOT drifted since Phase 1 snapshot (FK35C)
    const live = isSafeNonEscapingRegularFile(params.repoRoot, entry.relPath);
    if (!live.safe) {
      return {
        ok: false,
        code: "baseline_drift",
        path: entry.relPath,
        error: `Authorized baseline file "${entry.relPath}" became unavailable during copy (${live.reason}).`,
      };
    }
    if (live.hash !== snap.expectedHash) {
      return {
        ok: false,
        code: "baseline_drift",
        path: entry.relPath,
        error: `Authorized baseline file "${entry.relPath}" changed mid-copy (${snap.expectedHash.slice(0, 8)} -> ${live.hash.slice(0, 8)}); refusing mixed-state dispatch.`,
      };
    }

    try {
      fs.mkdirSync(path.dirname(destAbs), { recursive: true });
      fs.writeFileSync(destAbs, live.buf);
      const writtenHash = sha256Buffer(fs.readFileSync(destAbs));
      if (writtenHash !== snap.expectedHash) {
        return {
          ok: false,
          code: "baseline_copy_failed",
          path: entry.relPath,
          error: `Post-copy hash mismatch for "${entry.relPath}".`,
        };
      }
      materializedPaths.push(entry.relPath);
    } catch (err) {
      return {
        ok: false,
        code: "baseline_copy_failed",
        path: entry.relPath,
        error: `Failed to materialize "${entry.relPath}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  return { ok: true, materializedPaths, deletedPaths };
}
