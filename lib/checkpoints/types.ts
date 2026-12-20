import "server-only";

export {
  MISSING_FILE_SENTINEL,
  hashExpectedContent,
  isBinaryBuffer,
  isLegacyEntry,
  isPathWithinWorkspace,
  isRealPathWithinWorkspace,
  isValidCheckpointId,
  mapWriteErrorReason,
  pathKey,
  readDiskFileState,
  sha256Hex,
  toRelativePath,
} from "./utils";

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
  pendingOperationId?: string | null;
  pendingBaseExisted?: boolean | null;
  pendingBaseHash?: string | null;
  expectedAfterExisted?: boolean | null;
  expectedAfterHash?: string | null;
  renamedFrom?: string | null;
  renamedTo?: string | null;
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

export interface RollbackPreviewScope {
  conversationId: string;
  removedMessageIds: string[];
  checkpointVersions: Record<string, string>;
  filePaths: string[];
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
  scopeChanged?: boolean;
  requiresFreshPreview?: boolean;
  status?: RollbackStatus;
}

export interface RollbackPreviewEntry {
  targetPath: string;
  relativePath: string;
  category: RollbackFileCategory;
  reason: string;
  operation: CheckpointOperation;
  checkpointId: string;
  checkpointIds?: string[];
  partialConflict?: boolean;
  blockedReason?: string;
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
  previewScope: RollbackPreviewScope;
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
  scopeChanged?: boolean;
  requiresFreshPreview?: boolean;
  status: RollbackStatus;
}

export interface SnapshotRecordResult {
  recorded: boolean;
  operationId?: string;
  reason?: string;
  backupValid?: boolean;
  beforeHash?: string | null;
  existedBefore?: boolean;
  validatedBaseExisted?: boolean;
  validatedBaseHash?: string | null;
}

export interface CompleteSnapshotResult {
  completed: boolean;
  conflict?: boolean;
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

export interface StartupRecoveryReport extends RecoveryReport {
  workspacesScanned: number;
  ranAt: string;
  pid: number;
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
