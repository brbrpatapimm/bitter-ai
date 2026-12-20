import "server-only";

import path from "node:path";
import {
  isValidCheckpointId,
  pathKey,
  readDiskFileState,
  type CheckpointFileEntry,
  type CheckpointOwner,
  type RecoveryReport,
} from "./types";
import {
  getWorkspaceCheckpointDir,
  readAllCheckpointsRaw,
  readCheckpointJson,
  withCheckpointLock,
  writeCheckpointJson,
} from "./fs-store";

export function resolveCheckpointCwdForTarget(
  cwd: string,
  targetPath: string,
  owner?: CheckpointOwner
): string {
  const resolved = path.resolve(targetPath);
  const root = owner?.workspaceCwd ? path.resolve(owner.workspaceCwd).toLowerCase() : null;
  if (root) {
    const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    const targetLower = resolved.toLowerCase();
    if (targetLower === root || targetLower.startsWith(prefix)) return owner!.workspaceCwd!;
  }
  return cwd;
}

export function resolvePendingEntryStatus(
  entry: CheckpointFileEntry,
  disk: Awaited<ReturnType<typeof readDiskFileState>>,
  reason?: string
): "committed" | "failed" | "recovered_unknown" {
  const matchesBefore = !disk.error && disk.existed === entry.existedBefore && (!disk.existed || disk.hash === entry.beforeHash);
  const matchesAfter = !disk.error && typeof entry.afterExisted === "boolean" &&
    disk.existed === entry.afterExisted && (!disk.existed || disk.hash === entry.afterHash);
  if (matchesAfter || (matchesBefore && typeof entry.afterExisted === "boolean" && reason)) {
    entry.operationStatus = "committed";
    entry.committedAt = performance.timeOrigin + performance.now();
    if (reason) entry.failureReason = reason;
    else delete entry.failureReason;
    return "committed";
  }
  if (matchesBefore) {
    entry.operationStatus = "failed";
    entry.failureReason = reason ?? "recovered_not_applied";
    return "failed";
  }
  entry.operationStatus = "recovered_unknown";
  entry.needsReview = true;
  entry.failureReason = reason ?? "disk_diverged_during_crash";
  return "recovered_unknown";
}

export async function markFileCheckpointFailed(options: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  reason?: string;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<void> {
  const { checkpointId, cwd, targetPath, reason, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return;
  const resolvedTarget = path.resolve(targetPath);
  const dir = getWorkspaceCheckpointDir(resolveCheckpointCwdForTarget(cwd, resolvedTarget, owner), baseDataDir);
  const cpFile = path.join(dir, `${checkpointId}.json`);
  await withCheckpointLock(dir, async () => {
    const cp = await readCheckpointJson(cpFile);
    const entry = cp?.files.find((f) => pathKey(f.targetPath) === pathKey(resolvedTarget));
    if (!cp || !entry || entry.operationStatus !== "pending") return;
    const disk = await readDiskFileState(resolvedTarget, { readContent: false });
    resolvePendingEntryStatus(entry, disk, reason ?? "write_failed");
    await writeCheckpointJson(cpFile, cp);
  }).catch(() => undefined);
}

export async function recoverIncompleteCheckpoints(options: {
  cwd: string;
  baseDataDir?: string;
}): Promise<RecoveryReport> {
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, async () => {
    const rows = await readAllCheckpointsRaw(dir, false);
    const report: RecoveryReport = { checked: 0, recoveredCommitted: 0, recoveredFailed: 0, flaggedUnknown: 0, recoveredPaths: [] };
    for (const row of rows) {
      let dirty = false;
      for (const entry of row.cp.files) {
        if (entry.operationStatus !== "pending") continue;
        report.checked += 1;
        const disk = await readDiskFileState(entry.targetPath, { readContent: false });
        const status = resolvePendingEntryStatus(entry, disk);
        if (status === "committed") report.recoveredCommitted += 1;
        else if (status === "failed") report.recoveredFailed += 1;
        else report.flaggedUnknown += 1;
        report.recoveredPaths.push(entry.targetPath);
        dirty = true;
      }
      if (dirty) await writeCheckpointJson(row.fullPath, row.cp);
    }
    return report;
  });
}
