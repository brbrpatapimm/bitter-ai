import "server-only";

import path from "node:path";
import { createTwoFilesPatch } from "diff";
import {
  DIFF_PREVIEW_MAX_BYTES,
  DIFF_PREVIEW_MAX_LINES,
  MAX_SNAPSHOT_BYTES,
  MISSING_FILE_SENTINEL,
  isBinaryBuffer,
  isLegacyEntry,
  isPathWithinWorkspace,
  isRealPathWithinWorkspace,
  pathKey,
  readDiskFileState,
  toRelativePath,
  type CheckpointFileEntry,
  type DiskFileState,
  type RollbackFileCategory,
  type RollbackPreviewEntry,
  type RollbackPreviewResult,
  type WorkspaceCheckpoint,
} from "./types";
import {
  getWorkspaceCheckpointDir,
  getWorkspaceCheckpointRetention,
  loadBlob,
  readWorkspaceCheckpoints,
} from "./storage";

export interface ClassifiedEntry {
  category: RollbackFileCategory;
  reason: string;
  canForceRestore: boolean;
  disk: DiskFileState;
  beforeBuf: Buffer | null;
  backupValid: boolean;
}

export function diskHashToken(disk: DiskFileState): string {
  return disk.existed ? (disk.hash ?? "UNREADABLE") : MISSING_FILE_SENTINEL;
}

export function matchesState(disk: DiskFileState, existed: boolean, hash: string | null | undefined): boolean {
  if (disk.error) return false;
  return existed ? disk.existed && disk.hash === hash : !disk.existed;
}

export function collectOrderedSnapshots(checkpoints: WorkspaceCheckpoint[], selectedIds: Set<string>) {
  const snapshots = checkpoints.flatMap((checkpoint) =>
    checkpoint.files
      .filter((entry) => typeof entry?.targetPath === "string")
      .map((entry) => {
        const capturedAt = selectedIds.has(checkpoint.id)
          ? entry.capturedAt
          : entry.lastCapturedAt ?? entry.capturedAt;
        const time = typeof capturedAt === "number" && Number.isFinite(capturedAt)
          ? capturedAt
          : Number.POSITIVE_INFINITY;
        return { checkpoint, entry, time };
      })
  );
  snapshots.sort(
    (a, b) => b.time - a.time || Number(selectedIds.has(a.checkpoint.id)) - Number(selectedIds.has(b.checkpoint.id))
  );
  return snapshots;
}

function buildDiffPreview(
  beforeBuf: Buffer | null,
  currentBuf: Buffer | null,
  relPath: string,
  beforeExisted: boolean,
  currentExisted: boolean
): { diffPreview: string | null; diffTruncated: boolean } {
  const bBuf = beforeExisted ? beforeBuf : Buffer.alloc(0);
  const cBuf = currentExisted ? currentBuf : Buffer.alloc(0);
  if (!bBuf || !cBuf) return { diffPreview: null, diffTruncated: false };
  if (bBuf.length > DIFF_PREVIEW_MAX_BYTES || cBuf.length > DIFF_PREVIEW_MAX_BYTES) {
    return { diffPreview: null, diffTruncated: false };
  }
  if (isBinaryBuffer(bBuf) || isBinaryBuffer(cBuf)) {
    return { diffPreview: null, diffTruncated: false };
  }
  const patch = createTwoFilesPatch(
    currentExisted ? `current/${relPath}` : "/dev/null",
    beforeExisted ? `restore/${relPath}` : "/dev/null",
    cBuf.toString("utf8"),
    bBuf.toString("utf8"),
    "",
    "",
    { context: 2 }
  );
  const lines = patch.split(/\r?\n/);
  if (lines.length <= DIFF_PREVIEW_MAX_LINES) return { diffPreview: patch, diffTruncated: false };
  return { diffPreview: `${lines.slice(0, DIFF_PREVIEW_MAX_LINES).join("\n")}\n...`, diffTruncated: true };
}

function legacyBeforeBuffer(entry: CheckpointFileEntry): Buffer | null {
  if (!entry.existedBefore || typeof entry.previousContent !== "string") return null;
  const buf = Buffer.from(entry.previousContent, "utf8");
  return buf.length <= MAX_SNAPSHOT_BYTES ? buf : null;
}

function classifyLegacyEntry(entry: CheckpointFileEntry, disk: DiskFileState, allowLegacy?: boolean): ClassifiedEntry {
  const legacyBuf = legacyBeforeBuffer(entry);
  const valid = !entry.existedBefore || legacyBuf !== null;
  if (!valid) {
    const reason = entry.existedBefore && typeof entry.previousContent === "string" ? "backup_too_large" : "missing_backup";
    return { category: "missing_backup", reason, canForceRestore: false, disk, beforeBuf: null, backupValid: false };
  }
  if (allowLegacy) {
    return { category: entry.existedBefore ? "restore" : "delete", reason: "legacy_explicit_override", canForceRestore: true, disk, beforeBuf: legacyBuf, backupValid: true };
  }
  return { category: "legacy_unverified", reason: "legacy_checkpoint_no_after_hash", canForceRestore: true, disk, beforeBuf: legacyBuf, backupValid: true };
}

function conflictReason(entry: CheckpointFileEntry, disk: DiskFileState): string {
  if (!entry.existedBefore && disk.existed) return "created_file_modified";
  if (entry.operation === "delete" && disk.existed) return "deleted_file_recreated";
  if (entry.afterExisted && !disk.existed) return "file_deleted_externally";
  return "external_or_manual_edit";
}

export async function classifyEntry(
  dir: string,
  cwd: string,
  entry: CheckpointFileEntry,
  options?: { allowLegacy?: boolean; readCurrentContent?: boolean }
): Promise<ClassifiedEntry> {
  const target = path.resolve(entry.targetPath);
  const disk = await readDiskFileState(target, { readContent: options?.readCurrentContent ?? false });
  if (typeof entry.existedBefore !== "boolean" || !isPathWithinWorkspace(target, cwd)) {
    return { category: "missing_backup", reason: "outside_workspace", canForceRestore: false, disk, beforeBuf: null, backupValid: false };
  }
  if (!(await isRealPathWithinWorkspace(target, cwd))) {
    return { category: "missing_backup", reason: "symlink_escape", canForceRestore: false, disk, beforeBuf: null, backupValid: false };
  }
  if (isLegacyEntry(entry)) return classifyLegacyEntry(entry, disk, options?.allowLegacy);

  const beforeBuf = entry.existedBefore ? await loadBlob(dir, entry.beforeBlob, entry.beforeHash) : null;
  const backupValid = !entry.existedBefore || beforeBuf !== null;
  if (disk.error) return { category: "conflict", reason: disk.error, canForceRestore: false, disk, beforeBuf, backupValid };
  if (matchesState(disk, entry.existedBefore, entry.beforeHash)) {
    return { category: "unchanged", reason: "already_at_before_state", canForceRestore: false, disk, beforeBuf, backupValid };
  }
  if (entry.operationStatus !== "committed") {
    const reason = entry.failureReason ?? (entry.operationStatus === "failed" ? "operation_failed_disk_changed" : "incomplete_operation_needs_review");
    return { category: "incomplete_operation", reason, canForceRestore: backupValid, disk, beforeBuf, backupValid };
  }
  if (!backupValid) {
    return { category: "missing_backup", reason: "corrupt_or_missing_backup", canForceRestore: false, disk, beforeBuf: null, backupValid: false };
  }
  if (typeof entry.afterExisted === "boolean" && matchesState(disk, entry.afterExisted, entry.afterHash)) {
    return { category: entry.existedBefore ? "restore" : "delete", reason: entry.existedBefore ? "verified_restore" : "verified_delete", canForceRestore: true, disk, beforeBuf, backupValid: true };
  }
  return { category: "conflict", reason: conflictReason(entry, disk), canForceRestore: backupValid, disk, beforeBuf, backupValid };
}

function buildPreviewSummary(entries: RollbackPreviewEntry[]) {
  const count = (cat: RollbackFileCategory) => entries.filter((e) => e.category === cat).length;
  return {
    restore: count("restore"),
    delete: count("delete"),
    conflict: count("conflict"),
    legacyUnverified: count("legacy_unverified"),
    incompleteOperation: count("incomplete_operation"),
    missingBackup: count("missing_backup"),
    unchanged: count("unchanged"),
  };
}

function makePreviewItem(
  cwd: string,
  checkpointId: string,
  entry: CheckpointFileEntry,
  classified: ClassifiedEntry,
  diff: { diffPreview: string | null; diffTruncated: boolean }
): RollbackPreviewEntry {
  const relativePath = entry.relativePath ?? toRelativePath(entry.targetPath, cwd);
  return {
    targetPath: path.resolve(entry.targetPath),
    relativePath,
    category: classified.category,
    reason: classified.reason,
    operation: entry.operation ?? (entry.existedBefore ? "edit" : "create"),
    checkpointId,
    canForceRestore: classified.canForceRestore,
    currentExisted: classified.disk.existed,
    currentHash: classified.disk.hash,
    currentSizeBytes: classified.disk.sizeBytes,
    currentIsBinary: classified.disk.isBinary,
    expectedExisted: entry.afterExisted ?? null,
    expectedHash: entry.afterHash ?? null,
    beforeExisted: entry.existedBefore,
    beforeSizeBytes: entry.beforeSizeBytes ?? (classified.beforeBuf?.length ?? null),
    beforeIsBinary: Boolean(entry.isBinary || (classified.beforeBuf && isBinaryBuffer(classified.beforeBuf))),
    diffPreview: diff.diffPreview,
    diffTruncated: diff.diffTruncated,
  };
}

export async function previewConversationRollback(options: {
  cwd: string;
  conversationId: string;
  removedMessageIds: ReadonlySet<string>;
  keptMessageIds: ReadonlySet<string>;
  baseDataDir?: string;
  allowLegacy?: boolean;
}): Promise<RollbackPreviewResult> {
  const { cwd, conversationId, removedMessageIds, keptMessageIds, baseDataDir, allowLegacy } = options;
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  const checkpoints = await readWorkspaceCheckpoints(cwd, baseDataDir);
  const selected = checkpoints.filter(
    (cp) => cp.owner?.conversationId === conversationId && removedMessageIds.has(cp.owner.userMessageId)
  );
  const selectedIds = new Set(selected.map((cp) => cp.id));
  const protectedPaths = new Set<string>();
  const latestByKey = new Map<string, RollbackPreviewEntry>();
  const previewHashes: Record<string, string> = {};

  for (const { checkpoint, entry } of collectOrderedSnapshots(checkpoints, selectedIds)) {
    const key = pathKey(entry.targetPath);
    if (!selectedIds.has(checkpoint.id)) {
      if (checkpoint.owner?.conversationId !== conversationId || keptMessageIds.has(checkpoint.owner.userMessageId)) {
        protectedPaths.add(key);
      }
      continue;
    }
    if (latestByKey.has(key)) continue;
    if (protectedPaths.has(key)) {
      const disk = await readDiskFileState(entry.targetPath, { readContent: false });
      previewHashes[key] = diskHashToken(disk);
      latestByKey.set(key, makePreviewItem(cwd, checkpoint.id, entry, {
        category: "conflict", reason: "modified_by_newer_turn_or_chat", canForceRestore: false, disk, beforeBuf: null, backupValid: false,
      }, { diffPreview: null, diffTruncated: false }));
      continue;
    }
    const classified = await classifyEntry(dir, cwd, entry, { allowLegacy, readCurrentContent: true });
    previewHashes[key] = diskHashToken(classified.disk);
    const diff = classified.backupValid
      ? buildDiffPreview(classified.beforeBuf, classified.disk.contentBuf, entry.relativePath ?? toRelativePath(entry.targetPath, cwd), entry.existedBefore, classified.disk.existed)
      : { diffPreview: null, diffTruncated: false };
    latestByKey.set(key, makePreviewItem(cwd, checkpoint.id, entry, classified, diff));
  }

  const entries = Array.from(latestByKey.values());
  return {
    checkpointIds: selected.map((cp) => cp.id),
    matchedCheckpoints: selected.length,
    entries,
    previewHashes,
    summary: buildPreviewSummary(entries),
    retention: await getWorkspaceCheckpointRetention(cwd, baseDataDir),
  };
}
