import "server-only";

export type {
  FileBatchImpact,
  FileBatchJournal,
  FileBatchJournalEntry,
  FileBatchOpInput,
  FileBatchOpKind,
  FileBatchPlan,
  FileBatchPostState,
  FileBatchPreflightError,
  FileBatchRecoveryReport,
  FileBatchResult,
  PreparedBatchOp,
} from "./types";

export {
  applyTextEditPreservingFormat,
  detectUnsupportedTextEncoding,
  planFileBatch,
} from "./preflight";

export {
  executeFileBatch,
  hashBufferForBatch,
  recoverPendingFileBatches,
  type ExecuteFileBatchOptions,
} from "./executor";
