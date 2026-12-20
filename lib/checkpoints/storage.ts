import "server-only";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  CHECKPOINT_FORMAT_VERSION, MAX_SNAPSHOT_BYTES, hashExpectedContent, isLegacyEntry,
  isPathWithinWorkspace, isRealPathWithinWorkspace, isValidCheckpointId, mapWriteErrorReason,
  pathKey, readDiskFileState, toRelativePath,
  type CheckpointFileEntry, type CheckpointOperation, type CheckpointOwner,
  type CompleteSnapshotResult, type SnapshotRecordResult, type WorkspaceCheckpoint,
} from "./types";
import {
  getWorkspaceCheckpointDir, loadBlob, pruneOldCheckpoints, readCheckpointJson,
  saveBlob, withCheckpointLock, writeCheckpointJson,
} from "./fs-store";
import { resolveCheckpointCwdForTarget } from "./recovery";

export {
  ensureTurnCheckpoint, getWorkspaceCheckpointDir, getWorkspaceCheckpointRetention,
  listWorkspaceCheckpoints, loadBlob, readCheckpointJson, readWorkspaceCheckpoints,
  saveConflictBackup, withCheckpointLock, writeCheckpointJson,
} from "./fs-store";
export {
  ensureStartupCheckpointRecovery, markFileCheckpointFailed, readStartupRecoveryLog,
  recoverAllWorkspaceCheckpoints, recoverIncompleteCheckpoints,
} from "./recovery";

function resolveExpectedAfter(options: {
  expectedAfterExisted?: boolean;
  expectedAfterContent?: string | Buffer;
  expectedAfterHash?: string | null;
}): { existed: boolean; hash: string | null } | null {
  if (options.expectedAfterContent !== undefined) {
    return { existed: true, hash: hashExpectedContent(options.expectedAfterContent) };
  }
  if (options.expectedAfterExisted === false) {
    return { existed: false, hash: null };
  }
  if (options.expectedAfterHash !== undefined) {
    return { existed: options.expectedAfterHash !== null, hash: options.expectedAfterHash };
  }
  return null;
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

  if (entry.operationStatus === "recovered_unknown" || entry.needsReview === true) {
    return {
      recorded: false, reason: "concurrent_external_edit", backupValid: true,
      beforeHash: entry.beforeHash ?? null, existedBefore: entry.existedBefore,
    };
  }

  // Validate current disk against the last state owned by this turn (works across committed, pending, and failed retries).
  const hasCommittedWrite = typeof entry.afterExisted === "boolean";
  const expectedExisted = hasCommittedWrite ? Boolean(entry.afterExisted) : entry.existedBefore;
  const expectedHash = hasCommittedWrite ? entry.afterHash : entry.beforeHash;
  const matchesOwnedState = expectedExisted ? (disk.existed && disk.hash === expectedHash) : !disk.existed;
  if (!matchesOwnedState) {
    return {
      recorded: false, reason: "concurrent_external_edit", backupValid: true,
      beforeHash: entry.beforeHash ?? null, existedBefore: entry.existedBefore,
    };
  }

  return {
    recorded: false, reason: "already_snapshotted", backupValid: true,
    beforeHash: entry.beforeHash ?? null, existedBefore: entry.existedBefore,
    validatedBaseExisted: disk.existed, validatedBaseHash: disk.hash,
  };
}

async function recordNewSnapshotEntry(params: {
  dir: string; cpFile: string; existingCp: WorkspaceCheckpoint | null; checkpointId: string;
  checkpointCwd: string; resolvedTarget: string; label?: string; operation?: CheckpointOperation;
  owner?: CheckpointOwner; operationId: string; expected: { existed: boolean; hash: string | null } | null;
  renamedFrom?: string | null; renamedTo?: string | null;
}): Promise<SnapshotRecordResult> {
  const {
    dir, cpFile, existingCp, checkpointId, checkpointCwd, resolvedTarget,
    label, operation, owner, operationId, expected, renamedFrom, renamedTo,
  } = params;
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
    pendingOperationId: operationId,
    pendingBaseExisted: disk.existed,
    pendingBaseHash: disk.hash,
    expectedAfterExisted: expected ? expected.existed : null,
    expectedAfterHash: expected ? expected.hash : null,
    ...(renamedFrom ? { renamedFrom } : {}),
    ...(renamedTo ? { renamedTo } : {}),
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
  return {
    recorded: true,
    operationId,
    backupValid: true,
    beforeHash: disk.hash,
    existedBefore: disk.existed,
    validatedBaseExisted: disk.existed,
    validatedBaseHash: disk.hash,
  };
}

export async function recordFileCheckpointSnapshot(options: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  label?: string;
  operation?: CheckpointOperation;
  owner?: CheckpointOwner;
  expectedAfterExisted?: boolean;
  expectedAfterContent?: string | Buffer;
  expectedAfterHash?: string | null;
  renamedFrom?: string | null;
  renamedTo?: string | null;
  baseDataDir?: string;
}): Promise<SnapshotRecordResult> {
  const { checkpointId, cwd, targetPath, label, operation, owner, renamedFrom, renamedTo, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return { recorded: false, reason: "invalid_checkpoint_id" };
  const resolvedTarget = path.resolve(targetPath);
  if (!isPathWithinWorkspace(resolvedTarget, cwd)) return { recorded: false, reason: "outside_workspace" };
  if (!(await isRealPathWithinWorkspace(resolvedTarget, cwd))) return { recorded: false, reason: "symlink_escape" };

  const checkpointCwd = resolveCheckpointCwdForTarget(cwd, resolvedTarget, owner);
  const dir = getWorkspaceCheckpointDir(checkpointCwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);
  const expected = resolveExpectedAfter(options);
  const operationId = crypto.randomUUID();

  return withCheckpointLock(dir, async () => {
    const existingCp = await readCheckpointJson(cpFile);
    const existingEntry = existingCp?.files.find((f) => pathKey(f.targetPath) === pathKey(resolvedTarget));
    if (existingCp && existingEntry) {
      const reused = await handleExistingSnapshotEntry(dir, resolvedTarget, existingEntry);
      if (reused.reason !== "already_snapshotted") return reused;
      existingEntry.lastCapturedAt = performance.timeOrigin + performance.now();
      existingEntry.operationStatus = "pending";
      existingEntry.pendingOperationId = operationId;
      existingEntry.pendingBaseExisted = reused.validatedBaseExisted ?? null;
      existingEntry.pendingBaseHash = reused.validatedBaseHash ?? null;
      existingEntry.expectedAfterExisted = expected ? expected.existed : null;
      existingEntry.expectedAfterHash = expected ? expected.hash : null;
      try { await writeCheckpointJson(cpFile, existingCp); } catch (err) {
        return { recorded: false, reason: mapWriteErrorReason(err), backupValid: true };
      }
      return { ...reused, operationId };
    }
    return recordNewSnapshotEntry({
      dir, cpFile, existingCp, checkpointId, checkpointCwd, resolvedTarget,
      label, operation, owner, operationId, expected, renamedFrom, renamedTo,
    });
  });
}

function applyCompletionToEntry(params: {
  entry: CheckpointFileEntry;
  disk: Awaited<ReturnType<typeof readDiskFileState>>;
  expected: { existed: boolean; hash: string | null } | null;
  operation?: CheckpointOperation;
}): CompleteSnapshotResult {
  const { entry, disk, expected, operation } = params;
  const nowPerf = performance.timeOrigin + performance.now();
  entry.pendingOperationId = null;
  entry.pendingBaseExisted = null;
  entry.pendingBaseHash = null;
  entry.expectedAfterExisted = null;
  entry.expectedAfterHash = null;
  if (operation) entry.operation = operation;

  if (expected) {
    const matchesExpected = disk.existed === expected.existed && (!expected.existed || disk.hash === expected.hash);
    if (!matchesExpected) {
      entry.afterExisted = expected.existed;
      entry.afterHash = expected.hash;
      entry.afterSizeBytes = null;
      entry.operationStatus = "recovered_unknown";
      entry.needsReview = true;
      entry.failureReason = "concurrent_external_edit_after_write";
      entry.lastCapturedAt = nowPerf;
      return {
        completed: false, conflict: true, reason: "concurrent_external_edit_after_write",
        afterExisted: expected.existed, afterHash: expected.hash,
      };
    }
  }

  entry.afterExisted = disk.existed;
  entry.afterHash = disk.hash;
  entry.afterSizeBytes = disk.existed ? disk.sizeBytes : null;
  entry.lastRecordedHash = disk.hash;
  entry.operationStatus = "committed";
  entry.committedAt = nowPerf;
  entry.lastCapturedAt = nowPerf;
  delete entry.failureReason;
  entry.needsReview = false;
  return { completed: true, afterExisted: disk.existed, afterHash: disk.hash, afterSizeBytes: disk.sizeBytes };
}

export async function completeFileCheckpointSnapshot(options: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  operation?: CheckpointOperation;
  operationId?: string;
  expectedAfterExisted?: boolean;
  expectedAfterContent?: string | Buffer;
  expectedAfterHash?: string | null;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<CompleteSnapshotResult> {
  const { checkpointId, cwd, targetPath, operation, operationId, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return { completed: false, reason: "invalid_checkpoint_id" };
  const resolvedTarget = path.resolve(targetPath);
  const dir = getWorkspaceCheckpointDir(resolveCheckpointCwdForTarget(cwd, resolvedTarget, owner), baseDataDir);
  const cpFile = path.join(dir, `${checkpointId}.json`);
  const explicitExpected = resolveExpectedAfter(options);

  return withCheckpointLock(dir, async () => {
    const cp = await readCheckpointJson(cpFile);
    if (!cp) return { completed: false, reason: "checkpoint_not_found" };
    const entry = cp.files.find((f) => pathKey(f.targetPath) === pathKey(resolvedTarget));
    if (!entry) return { completed: false, reason: "entry_not_found" };
    if (operationId && entry.pendingOperationId && entry.pendingOperationId !== operationId) {
      return { completed: false, conflict: true, reason: "operation_id_mismatch" };
    }
    const disk = await readDiskFileState(resolvedTarget, { readContent: false });
    if (disk.error) return { completed: false, reason: disk.error };
    const expected = explicitExpected ?? (
      typeof entry.expectedAfterExisted === "boolean"
        ? { existed: entry.expectedAfterExisted, hash: entry.expectedAfterHash ?? null }
        : null
    );
    const result = applyCompletionToEntry({ entry, disk, expected, operation });
    await writeCheckpointJson(cpFile, cp);
    return result;
  });
}
