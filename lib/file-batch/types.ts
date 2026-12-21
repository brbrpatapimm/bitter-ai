import "server-only";
import type { CheckpointOwner } from "@/lib/checkpoints";

export type FileBatchOpKind = "create" | "edit" | "rename" | "delete";

export interface FileBatchOpInput {
  id?: string;
  kind: FileBatchOpKind;
  path: string;
  /** Destination path for `rename` operations. */
  toPath?: string;
  /** File content for `create` operations. */
  content?: string | Buffer;
  /** Target snippet for `edit` (or optional in-flight text edit during `rename`). */
  target?: string;
  /** Replacement snippet for `edit` (or optional in-flight text edit during `rename`). */
  replacement?: string;
  replaceAll?: boolean;
  /** Marks this op as an import-reference update in impact preview. */
  isImportUpdate?: boolean;
}

export interface PreparedBatchOp {
  id: string;
  index: number;
  kind: FileBatchOpKind;
  path: string;
  relativePath: string;
  toPath?: string;
  toRelativePath?: string;
  caseOnlyRename: boolean;
  isImportUpdate: boolean;
  baseExisted: boolean;
  baseHash: string | null;
  baseBuf: Buffer | null;
  expectedAfterExisted: boolean;
  expectedAfterHash: string | null;
  proposedBuf: Buffer | null;
  /** For renames where source is removed and destination is created. */
  destBaseExisted?: boolean;
  destBaseHash?: string | null;
}

export interface FileBatchPreflightError {
  opId?: string;
  path: string;
  reason: string;
  detail: string;
}

export interface FileBatchImpact {
  creates: string[];
  edits: string[];
  renames: Array<{ from: string; to: string; caseOnly: boolean }>;
  deletes: string[];
  importUpdates: string[];
  excluded: Array<{ path: string; reason: string }>;
}

export interface FileBatchPlan {
  ok: boolean;
  batchId: string;
  checkpointId: string;
  cwd: string;
  operations: PreparedBatchOp[];
  impact: FileBatchImpact;
  preflightErrors: FileBatchPreflightError[];
}

export interface FileBatchPostState {
  opId: string;
  kind: FileBatchOpKind;
  path: string;
  toPath?: string;
  caseOnlyRename: boolean;
  baseExisted: boolean;
  baseHash: string | null;
  baseBuf: Buffer | null;
  afterExisted: boolean;
  afterHash: string | null;
  checkpointOpId?: string;
  destCheckpointOpId?: string;
}

export interface FileBatchResult {
  ok: boolean;
  status: "completed" | "rolled_back" | "partial_conflict" | "preflight_rejected";
  batchId: string;
  checkpointId: string;
  impact: FileBatchImpact;
  applied: string[];
  restored: string[];
  skipped: string[];
  conflicted: string[];
  failed: Array<{ path: string; reason: string }>;
  preflightErrors?: FileBatchPreflightError[];
  error?: string;
}

export interface FileBatchJournalEntry {
  opId: string;
  kind: FileBatchOpKind;
  path: string;
  toPath?: string;
  baseExisted: boolean;
  baseHash: string | null;
  expectedAfterExisted: boolean;
  expectedAfterHash: string | null;
  state: "pending" | "committed" | "restored" | "conflicted" | "failed" | "skipped";
  afterHash?: string | null;
  reason?: string;
}

export interface FileBatchJournal {
  version: 1;
  batchId: string;
  checkpointId: string;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  status: "pending" | "committed" | "rolled_back" | "partial_conflict" | "recovered";
  owner?: CheckpointOwner;
  entries: FileBatchJournalEntry[];
}

export interface FileBatchRecoveryReport {
  batchesChecked: number;
  recoveredCommitted: number;
  recoveredFailed: number;
  flaggedUnknown: number;
  recoveredBatchIds: string[];
}
