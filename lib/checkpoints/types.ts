import "server-only";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const CHECKPOINT_FORMAT_VERSION = 2;
export const MAX_SNAPSHOT_BYTES = 512 * 1024;
export const MAX_CHECKPOINTS_PER_WORKSPACE = 15;
export const MAX_WORKSPACE_CHECKPOINT_BYTES = 100 * 1024 * 1024;
export const MAX_CHECKPOINT_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const DIFF_PREVIEW_MAX_BYTES = 64 * 1024;
export const DIFF_PREVIEW_MAX_LINES = 80;

export type CheckpointOperation = "edit" | "create" | "delete" | "rename";

export type CheckpointOperationStatus =
  | "pending"
  | "committed"
  | "failed"
  | "recovered_unknown";

export interface CheckpointFileEntry {
  targetPath: string;
  relativePath?: string;
  operation?: CheckpointOperation;
  operationStatus?: CheckpointOperationStatus;
  existedBefore: boolean;
  beforeHash?: string | null;
  beforeSizeBytes?: number | null;
  beforeBlob?: string | null;
  isBinary?: boolean;
  previousContent: string | null;
  afterExisted?: boolean;
  afterHash?: string | null;
  afterSizeBytes?: number | null;
  lastRecordedHash?: string | null;
  capturedAt?: number;
  lastCapturedAt?: number;
  committedAt?: number;
  failureReason?: string;
  needsReview?: boolean;
  conflictBackupPath?: string | null;
}

export interface CheckpointOwner {
  conversationId: string;
  userMessageId: string;
  workspaceCwd?: string;
}

export interface WorkspaceCheckpoint {
  version?: 1 | 2;
  id: string;
  cwd: string;
  createdAt: string;
  label: string;
  files: CheckpointFileEntry[];
  owner?: CheckpointOwner;
}

export interface CheckpointSummary {
  id: string;
  createdAt: string;
  label: string;
  fileCount: number;
  files: string[];
  version?: 1 | 2;
  hasPending?: boolean;
  hasConflicts?: boolean;
}

export interface CheckpointRetentionInfo {
  count: number;
  maxCount: number;
  totalBytes: number;
  maxBytes: number;
  maxAgeDays: number;
  protectedCount: number;
  oldestAt: string | null;
  newestAt: string | null;
}

export type RollbackStatus =
  | "completed"
  | "partial"
  | "conflict"
  | "unchanged"
  | "unavailable"
  | "failed";

export type RollbackFileCategory =
  | "restore"
  | "delete"
  | "conflict"
  | "legacy_unverified"
  | "incomplete_operation"
  | "missing_backup"
  | "unchanged";

export interface RollbackSkipDetail {
  targetPath: string;
  category: RollbackFileCategory;
  reason: string;
}

export interface RollbackResult {
  checkpointId: string;
  restored: string[];
  deleted: string[];
  skipped: string[];
  conflictFiles?: string[];
  unchangedFiles?: string[];
  failedFiles?: string[];
  skippedDetails?: RollbackSkipDetail[];
  backupPaths?: string[];
  status?: RollbackStatus;
}

export interface RollbackPreviewEntry {
  targetPath: string;
  relativePath: string;
  category: RollbackFileCategory;
  reason: string;
  operation: CheckpointOperation;
  checkpointId: string;
  canForceRestore: boolean;
  currentExisted: boolean;
  currentHash: string | null;
  currentSizeBytes: number;
  currentIsBinary: boolean;
  expectedExisted: boolean | null;
  expectedHash: string | null;
  beforeExisted: boolean;
  beforeSizeBytes: number | null;
  beforeIsBinary: boolean;
  diffPreview: string | null;
  diffTruncated: boolean;
}

export interface RollbackPreviewResult {
  checkpointIds: string[];
  matchedCheckpoints: number;
  entries: RollbackPreviewEntry[];
  previewHashes: Record<string, string>;
  summary: {
    restore: number;
    delete: number;
    conflict: number;
    legacyUnverified: number;
    incompleteOperation: number;
    missingBackup: number;
    unchanged: number;
  };
  retention: CheckpointRetentionInfo;
}

export interface ConversationRollbackResult {
  rolledBackCheckpoints: number;
  restoredFiles: string[];
  deletedFiles: string[];
  skippedFiles: string[];
  conflictFiles: string[];
  unchangedFiles: string[];
  failedFiles: string[];
  skippedDetails: RollbackSkipDetail[];
  backupPaths: string[];
  matchedCheckpoints: number;
  status: RollbackStatus;
}

export interface SnapshotRecordResult {
  recorded: boolean;
  reason?: string;
  backupValid?: boolean;
  beforeHash?: string | null;
  existedBefore?: boolean;
}

export interface CompleteSnapshotResult {
  completed: boolean;
  afterExisted?: boolean;
  afterHash?: string | null;
  afterSizeBytes?: number;
  reason?: string;
}

export interface RecoveryReport {
  checked: number;
  recoveredCommitted: number;
  recoveredFailed: number;
  flaggedUnknown: number;
  recoveredPaths: string[];
}

export interface DiskFileState {
  existed: boolean;
  isRegularFile: boolean;
  hash: string | null;
  sizeBytes: number;
  contentBuf: Buffer | null;
  isBinary: boolean;
  error?: string;
}

export const MISSING_FILE_SENTINEL = "__MISSING__";

export function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function pathKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function toRelativePath(targetPath: string, workspaceCwd: string): string {
  const rel = path.relative(path.resolve(workspaceCwd), path.resolve(targetPath));
  return rel ? rel.replace(/\\/g, "/") : path.basename(targetPath);
}

export function isValidCheckpointId(checkpointId: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(checkpointId);
}

export function isPathWithinWorkspace(targetPath: string, workspaceCwd: string): boolean {
  const root = path.resolve(workspaceCwd).toLowerCase();
  const target = path.resolve(targetPath).toLowerCase();
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target === root || target.startsWith(prefix);
}

export async function isRealPathWithinWorkspace(
  targetPath: string,
  workspaceCwd: string
): Promise<boolean> {
  if (!isPathWithinWorkspace(targetPath, workspaceCwd)) return false;
  let realRoot: string;
  try {
    realRoot = await fs.realpath(workspaceCwd);
  } catch {
    return isPathWithinWorkspace(targetPath, workspaceCwd);
  }

  let cursor = path.resolve(targetPath);
  const trailing: string[] = [];
  for (;;) {
    try {
      const realCursor = await fs.realpath(cursor);
      const rebuilt = trailing.length > 0
        ? path.join(realCursor, ...trailing.reverse())
        : realCursor;
      return isPathWithinWorkspace(rebuilt, realRoot);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return false;
      const parent = path.dirname(cursor);
      if (parent === cursor) return false;
      trailing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function mapWriteErrorReason(err: unknown): string {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === "ENOSPC") return "disk_full";
  if (code === "EBUSY" || code === "ETXTBSY") return "file_locked";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "permission_denied";
  if (code === "EXDEV") return "cross_device_rename_failed";
  return err instanceof Error && err.message ? err.message : "write_failed";
}

export function isLegacyEntry(entry: CheckpointFileEntry): boolean {
  return entry.operationStatus === undefined;
}

export async function readDiskFileState(
  targetPath: string,
  options?: { maxBytes?: number; readContent?: boolean }
): Promise<DiskFileState> {
  const maxBytes = options?.maxBytes;
  const readContent = options?.readContent ?? true;
  try {
    const st = await fs.lstat(targetPath);
    if (st.isSymbolicLink()) {
      return { existed: true, isRegularFile: false, hash: null, sizeBytes: st.size, contentBuf: null, isBinary: false, error: "symlink_not_supported" };
    }
    if (!st.isFile()) {
      return { existed: true, isRegularFile: false, hash: null, sizeBytes: st.size, contentBuf: null, isBinary: false, error: "not_a_regular_file" };
    }
    if (typeof maxBytes === "number" && st.size > maxBytes) {
      return { existed: true, isRegularFile: true, hash: null, sizeBytes: st.size, contentBuf: null, isBinary: false, error: "file_too_large" };
    }
    const buf = await fs.readFile(targetPath);
    return {
      existed: true,
      isRegularFile: true,
      hash: sha256Hex(buf),
      sizeBytes: buf.length,
      contentBuf: readContent ? buf : null,
      isBinary: isBinaryBuffer(buf),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { existed: false, isRegularFile: false, hash: null, sizeBytes: 0, contentBuf: null, isBinary: false };
    }
    return {
      existed: true,
      isRegularFile: false,
      hash: null,
      sizeBytes: 0,
      contentBuf: null,
      isBinary: false,
      error: mapWriteErrorReason(err) === "write_failed" ? "unreadable_file" : mapWriteErrorReason(err),
    };
  }
}
