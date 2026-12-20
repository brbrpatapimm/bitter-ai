import "server-only";

import { createTwoFilesPatch } from "diff";
import {
  DIFF_PREVIEW_MAX_BYTES,
  DIFF_PREVIEW_MAX_LINES,
  isBinaryBuffer,
  type RollbackFileCategory,
  type RollbackPreviewEntry,
  type RollbackPreviewResult,
  type RollbackPreviewScope,
} from "./types";
import {
  getWorkspaceCheckpointDir,
  getWorkspaceCheckpointRetention,
  readWorkspaceCheckpoints,
  withCheckpointLock,
} from "./storage";
import {
  buildConversationRollbackPlan,
  checkPreviewScopeMismatch,
  type PlannedPathAction,
} from "./plan";

function buildDiffPreview(action: PlannedPathAction): { diffPreview: string | null; diffTruncated: boolean } {
  if (!action.backupValid) return { diffPreview: null, diffTruncated: false };
  const bBuf = action.finalExisted ? action.finalBuf : Buffer.alloc(0);
  const cBuf = action.currentDisk.existed ? action.currentDisk.contentBuf : Buffer.alloc(0);
  if (!bBuf || !cBuf) return { diffPreview: null, diffTruncated: false };
  if (bBuf.length > DIFF_PREVIEW_MAX_BYTES || cBuf.length > DIFF_PREVIEW_MAX_BYTES) {
    return { diffPreview: null, diffTruncated: false };
  }
  if (isBinaryBuffer(bBuf) || isBinaryBuffer(cBuf)) {
    return { diffPreview: null, diffTruncated: false };
  }
  const patch = createTwoFilesPatch(
    action.currentDisk.existed ? `current/${action.relativePath}` : "/dev/null",
    action.finalExisted ? `restore/${action.relativePath}` : "/dev/null",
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

function buildPreviewSummary(entries: RollbackPreviewEntry[]) {
  const count = (cat: RollbackFileCategory) => entries.filter((e) => e.category === cat).length;
  return {
    restore: count("restore"),
    delete: count("delete"),
    conflict: count("conflict") + entries.filter((e) => e.partialConflict && e.category !== "conflict").length,
    legacyUnverified: count("legacy_unverified"),
    incompleteOperation: count("incomplete_operation"),
    missingBackup: count("missing_backup"),
    unchanged: count("unchanged"),
  };
}

function toPreviewEntry(action: PlannedPathAction): RollbackPreviewEntry {
  const diff = buildDiffPreview(action);
  return {
    targetPath: action.targetPath,
    relativePath: action.relativePath,
    category: action.category,
    reason: action.reason,
    operation: action.operation,
    checkpointId: action.primaryCheckpoint.id,
    checkpointIds: action.checkpointIds,
    ...(action.partialConflict ? { partialConflict: true, blockedReason: action.blockedReason } : {}),
    canForceRestore: action.canForceRestore,
    currentExisted: action.currentDisk.existed,
    currentHash: action.currentDisk.hash,
    currentSizeBytes: action.currentDisk.sizeBytes,
    currentIsBinary: action.currentDisk.isBinary,
    expectedExisted: action.primaryEntry.afterExisted ?? null,
    expectedHash: action.primaryEntry.afterHash ?? null,
    beforeExisted: action.finalExisted,
    beforeSizeBytes: action.finalSizeBytes,
    beforeIsBinary: Boolean(action.finalIsBinary || (action.finalBuf && isBinaryBuffer(action.finalBuf))),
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
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, async () => {
    const checkpoints = await readWorkspaceCheckpoints(options.cwd, options.baseDataDir);
    const plan = await buildConversationRollbackPlan({
      dir,
      cwd: options.cwd,
      conversationId: options.conversationId,
      removedMessageIds: options.removedMessageIds,
      keptMessageIds: options.keptMessageIds,
      checkpoints,
      allowLegacy: options.allowLegacy,
      readCurrentContent: true,
    });
    const entries = plan.actions.map(toPreviewEntry);
    return {
      checkpointIds: plan.selected.map((cp) => cp.id),
      matchedCheckpoints: plan.selected.length,
      entries,
      previewHashes: plan.previewHashes,
      previewScope: plan.previewScope,
      summary: buildPreviewSummary(entries),
      retention: await getWorkspaceCheckpointRetention(options.cwd, options.baseDataDir),
    };
  });
}

export async function validateRollbackPreviewScope(options: {
  cwd: string;
  conversationId: string;
  removedMessageIds: ReadonlySet<string>;
  keptMessageIds: ReadonlySet<string>;
  previewHashes?: Record<string, string>;
  previewScope?: RollbackPreviewScope;
  baseDataDir?: string;
}): Promise<{ ok: boolean; reason?: string; unpreviewedKeys?: string[] }> {
  if (!options.previewHashes && !options.previewScope) return { ok: true };
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, async () => {
    const checkpoints = await readWorkspaceCheckpoints(options.cwd, options.baseDataDir);
    const plan = await buildConversationRollbackPlan({
      dir,
      cwd: options.cwd,
      conversationId: options.conversationId,
      removedMessageIds: options.removedMessageIds,
      keptMessageIds: options.keptMessageIds,
      checkpoints,
      readCurrentContent: false,
    });
    const scopeCheck = checkPreviewScopeMismatch({
      currentScope: plan.previewScope,
      plannedKeys: plan.actions.map((a) => a.key),
      previewHashes: options.previewHashes,
      previewScope: options.previewScope,
    });
    if (scopeCheck.mismatch) {
      return { ok: false, reason: scopeCheck.reason, unpreviewedKeys: scopeCheck.unpreviewedKeys };
    }
    return { ok: true };
  });
}
