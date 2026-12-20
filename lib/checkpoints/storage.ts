import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import {
  CHECKPOINT_FORMAT_VERSION,
  MAX_CHECKPOINTS_PER_WORKSPACE,
  MAX_SNAPSHOT_BYTES,
  isLegacyEntry,
  isPathWithinWorkspace,
  isRealPathWithinWorkspace,
  isValidCheckpointId,
  mapWriteErrorReason,
  pathKey,
  readDiskFileState,
  toRelativePath,
  type CheckpointFileEntry,
  type CheckpointOperation,
  type CheckpointOwner,
  type CheckpointSummary,
  type CompleteSnapshotResult,
  type SnapshotRecordResult,
  type WorkspaceCheckpoint,
} from "./types";
import {
  getWorkspaceCheckpointDir,
  loadBlob,
  pruneOldCheckpoints,
  readCheckpointJson,
  readWorkspaceCheckpoints,
  saveBlob,
  withCheckpointLock,
  writeCheckpointJson,
} from "./fs-store";
import { resolveCheckpointCwdForTarget } from "./recovery";

export {
  getWorkspaceCheckpointDir,
  getWorkspaceCheckpointRetention,
  loadBlob,
  readCheckpointJson,
  readWorkspaceCheckpoints,
  saveConflictBackup,
  withCheckpointLock,
  writeCheckpointJson,
} from "./fs-store";
export { markFileCheckpointFailed, recoverIncompleteCheckpoints } from "./recovery";

export async function ensureTurnCheckpoint(options: {
  checkpointId: string;
  cwd: string;
  label?: string;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<{ created: boolean; checkpointId: string }> {
  const { checkpointId, cwd, label, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return { created: false, checkpointId };
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);
  return withCheckpointLock(dir, async () => {
    try {
      await fs.access(cpFile);
      return { created: false, checkpointId };
    } catch {
      const initial: WorkspaceCheckpoint = {
        version: CHECKPOINT_FORMAT_VERSION,
        id: checkpointId,
        cwd: path.resolve(cwd),
        createdAt: new Date().toISOString(),
        label: label?.trim() || "Queued prompt checkpoint",
        files: [],
        owner,
      };
      await writeCheckpointJson(cpFile, initial);
      await pruneOldCheckpoints(dir);
      return { created: true, checkpointId };
    }
  });
}

async function handleExistingSnapshotEntry(
  dir: string,
  resolvedTarget: string,
  entry: CheckpointFileEntry
): Promise<SnapshotRecordResult> {
  if (!isLegacyEntry(entry) && entry.existedBefore) {
    const blob = await loadBlob(dir, entry.beforeBlob, entry.beforeHash);
    if (!blob) return { recorded: false, reason: "corrupt_backup", backupValid: false };
  }
  const disk = await readDiskFileState(resolvedTarget, { readContent: false });
  if (disk.error) return { recorded: false, reason: disk.error, backupValid: true };
  if (entry.operationStatus === "committed" && typeof entry.afterExisted === "boolean") {
    const matchesAfter = disk.existed === entry.afterExisted && (!disk.existed || disk.hash === entry.afterHash);
    if (!matchesAfter) {
      return { recorded: false, reason: "concurrent_external_edit", backupValid: true, beforeHash: entry.beforeHash ?? null, existedBefore: entry.existedBefore };
    }
  } else if (entry.operationStatus === "pending") {
    const matchesBefore = disk.existed === entry.existedBefore && (!disk.existed || disk.hash === entry.beforeHash);
    if (!matchesBefore) {
      return { recorded: false, reason: "concurrent_external_edit", backupValid: true, beforeHash: entry.beforeHash ?? null, existedBefore: entry.existedBefore };
    }
  }
  return { recorded: false, reason: "already_snapshotted", backupValid: true, beforeHash: entry.beforeHash ?? null, existedBefore: entry.existedBefore };
}

export async function recordFileCheckpointSnapshot(options: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  label?: string;
  operation?: CheckpointOperation;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<SnapshotRecordResult> {
  const { checkpointId, cwd, targetPath, label, operation, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return { recorded: false, reason: "invalid_checkpoint_id" };
  const resolvedTarget = path.resolve(targetPath);
  if (!isPathWithinWorkspace(resolvedTarget, cwd)) return { recorded: false, reason: "outside_workspace" };
  if (!(await isRealPathWithinWorkspace(resolvedTarget, cwd))) return { recorded: false, reason: "symlink_escape" };

  const checkpointCwd = resolveCheckpointCwdForTarget(cwd, resolvedTarget, owner);
  const dir = getWorkspaceCheckpointDir(checkpointCwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);

  return withCheckpointLock(dir, async () => {
    const existingCp = await readCheckpointJson(cpFile);
    const existingEntry = existingCp?.files.find((f) => pathKey(f.targetPath) === pathKey(resolvedTarget));
    if (existingCp && existingEntry) {
      const reused = await handleExistingSnapshotEntry(dir, resolvedTarget, existingEntry);
      if (reused.reason === "already_snapshotted") {
        existingEntry.lastCapturedAt = performance.timeOrigin + performance.now();
        existingEntry.operationStatus = "pending";
        try { await writeCheckpointJson(cpFile, existingCp); } catch (err) {
          return { recorded: false, reason: mapWriteErrorReason(err), backupValid: true };
        }
      }
      return reused;
    }

    const disk = await readDiskFileState(resolvedTarget, { maxBytes: MAX_SNAPSHOT_BYTES, readContent: true });
    if (disk.error) return { recorded: false, reason: disk.error, backupValid: false };

    let beforeBlob: string | null = null;
    if (disk.existed && disk.contentBuf) {
      try { beforeBlob = (await saveBlob(dir, disk.contentBuf)).blobRel; } catch (err) {
        return { recorded: false, reason: mapWriteErrorReason(err), backupValid: false };
      }
    }
    const updated: WorkspaceCheckpoint = existingCp ?? {
      version: CHECKPOINT_FORMAT_VERSION,
      id: checkpointId,
      cwd: path.resolve(checkpointCwd),
      createdAt: new Date().toISOString(),
      label: label?.trim() || "Auto snapshot before file modification",
      files: [],
      owner,
    };
    updated.version = CHECKPOINT_FORMAT_VERSION;
    const nowPerf = performance.timeOrigin + performance.now();
    updated.files.push({
      targetPath: resolvedTarget,
      relativePath: toRelativePath(resolvedTarget, checkpointCwd),
      operation: operation ?? (disk.existed ? "edit" : "create"),
      operationStatus: "pending",
      existedBefore: disk.existed,
      beforeHash: disk.hash,
      beforeSizeBytes: disk.existed ? disk.sizeBytes : null,
      beforeBlob,
      isBinary: disk.isBinary,
      previousContent: null,
      capturedAt: nowPerf,
      lastCapturedAt: nowPerf,
    });
    try { await writeCheckpointJson(cpFile, updated); } catch (err) {
      return { recorded: false, reason: mapWriteErrorReason(err), backupValid: false };
    }
    await pruneOldCheckpoints(dir);
    return { recorded: true, backupValid: true, beforeHash: disk.hash, existedBefore: disk.existed };
  });
}

export async function completeFileCheckpointSnapshot(options: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  operation?: CheckpointOperation;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<CompleteSnapshotResult> {
  const { checkpointId, cwd, targetPath, operation, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return { completed: false, reason: "invalid_checkpoint_id" };
  const resolvedTarget = path.resolve(targetPath);
  const checkpointCwd = resolveCheckpointCwdForTarget(cwd, resolvedTarget, owner);
  const dir = getWorkspaceCheckpointDir(checkpointCwd, baseDataDir);
  const cpFile = path.join(dir, `${checkpointId}.json`);
  return withCheckpointLock(dir, async () => {
    const cp = await readCheckpointJson(cpFile);
    if (!cp) return { completed: false, reason: "checkpoint_not_found" };
    const entry = cp.files.find((f) => pathKey(f.targetPath) === pathKey(resolvedTarget));
    if (!entry) return { completed: false, reason: "entry_not_found" };
    const disk = await readDiskFileState(resolvedTarget, { readContent: false });
    if (disk.error) return { completed: false, reason: disk.error };
    const nowPerf = performance.timeOrigin + performance.now();
    entry.afterExisted = disk.existed;
    entry.afterHash = disk.hash;
    entry.afterSizeBytes = disk.existed ? disk.sizeBytes : null;
    entry.lastRecordedHash = disk.hash;
    entry.operationStatus = "committed";
    entry.committedAt = nowPerf;
    entry.lastCapturedAt = nowPerf;
    delete entry.failureReason;
    entry.needsReview = false;
    if (operation) entry.operation = operation;
    await writeCheckpointJson(cpFile, cp);
    return { completed: true, afterExisted: disk.existed, afterHash: disk.hash, afterSizeBytes: disk.sizeBytes };
  });
}

export async function listWorkspaceCheckpoints(
  cwd: string,
  baseDataDir?: string
): Promise<CheckpointSummary[]> {
  const checkpoints = await readWorkspaceCheckpoints(cwd, baseDataDir).catch(() => []);
  return checkpoints.slice(0, MAX_CHECKPOINTS_PER_WORKSPACE).map((cp) => ({
    id: cp.id,
    createdAt: cp.createdAt,
    label: cp.label,
    fileCount: cp.files.length,
    files: cp.files.map((f) => f.targetPath),
    version: cp.version ?? 1,
    hasPending: cp.files.some((f) => f.operationStatus === "pending"),
    hasConflicts: cp.files.some((f) => f.needsReview === true),
  }));
}
