import "server-only";

import path from "node:path";
import {
  isValidCheckpointId,
  pathKey,
  type ConversationRollbackResult,
  type RollbackPreviewScope,
  type RollbackResult,
  type RollbackStatus,
} from "./types";
import {
  getWorkspaceCheckpointDir,
  listWorkspaceCheckpoints,
  readCheckpointJson,
  readWorkspaceCheckpoints,
  withCheckpointLock,
} from "./storage";
import {
  buildConversationRollbackPlan,
  checkPreviewScopeMismatch,
  planSinglePathChain,
  type PlannedPathAction,
} from "./plan";
import { createApplySummary, executePlannedAction } from "./apply";
import { previewConversationRollback, validateRollbackPreviewScope } from "./rollback-preview";

export { previewConversationRollback, validateRollbackPreviewScope };

export interface ConversationRollbackScope {
  cwd: string;
  conversationId: string;
  removedMessageIds: ReadonlySet<string>;
  keptMessageIds: ReadonlySet<string>;
  baseDataDir?: string;
  previewHashes?: Record<string, string>;
  previewScope?: RollbackPreviewScope;
  forcePaths?: string[];
  allowLegacy?: boolean;
}

function computeRollbackStatus(params: {
  matchedCheckpoints: number;
  appliedCount: number;
  conflictCount: number;
  skippedCount: number;
  failedCount: number;
  unchangedCount: number;
}): RollbackStatus {
  const { matchedCheckpoints, appliedCount, conflictCount, skippedCount, failedCount, unchangedCount } = params;
  if (matchedCheckpoints === 0) return "unavailable";
  if (failedCount > 0 && appliedCount === 0) return "failed";
  if (failedCount > 0 || (appliedCount > 0 && (conflictCount > 0 || skippedCount > 0))) return "partial";
  if (conflictCount > 0) return "conflict";
  if (skippedCount > 0) return "unavailable";
  if (appliedCount > 0) return "completed";
  return unchangedCount > 0 ? "unchanged" : "unavailable";
}

export async function rollbackConversationCheckpoints(
  options: ConversationRollbackScope
): Promise<ConversationRollbackResult> {
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, async () => {
    const forceSet = new Set((options.forcePaths ?? []).map((p) => pathKey(p)));
    const checkpoints = await readWorkspaceCheckpoints(options.cwd, options.baseDataDir);
    const plan = await buildConversationRollbackPlan({
      dir, cwd: options.cwd,
      conversationId: options.conversationId,
      removedMessageIds: options.removedMessageIds,
      keptMessageIds: options.keptMessageIds,
      checkpoints,
      allowLegacy: options.allowLegacy,
      readCurrentContent: false,
    });

    const scopeCheck = checkPreviewScopeMismatch({
      currentScope: plan.previewScope,
      plannedKeys: plan.actions.map((a) => a.key),
      previewHashes: options.previewHashes,
      previewScope: options.previewScope,
    });
    if (scopeCheck.mismatch) {
      const unpreviewedSet = new Set(scopeCheck.unpreviewedKeys);
      const conflictPaths = plan.actions.filter((a) => unpreviewedSet.has(a.key)).map((a) => a.targetPath);
      const allPaths = plan.actions.map((a) => a.targetPath);
      return {
        rolledBackCheckpoints: 0,
        restoredFiles: [], deletedFiles: [],
        skippedFiles: allPaths,
        conflictFiles: conflictPaths.length > 0 ? conflictPaths : allPaths,
        unchangedFiles: [], failedFiles: [],
        skippedDetails: plan.actions.map((a) => ({
          targetPath: a.targetPath,
          category: "conflict",
          reason: unpreviewedSet.has(a.key) ? (scopeCheck.reason ?? "unpreviewed_file_scope_changed") : "preview_scope_changed",
        })),
        backupPaths: [],
        matchedCheckpoints: plan.selected.length,
        scopeChanged: true,
        requiresFreshPreview: true,
        status: "conflict",
      };
    }

    const summary = createApplySummary();
    for (const action of plan.actions) {
      await executePlannedAction({ dir, action, summary, forceSet, previewHashes: options.previewHashes });
    }
    return {
      rolledBackCheckpoints: summary.appliedCheckpoints.size,
      restoredFiles: summary.restored,
      deletedFiles: summary.deleted,
      skippedFiles: summary.skipped,
      conflictFiles: summary.conflicts,
      unchangedFiles: summary.unchanged,
      failedFiles: summary.failed,
      skippedDetails: summary.skippedDetails,
      backupPaths: summary.backupPaths,
      matchedCheckpoints: plan.selected.length,
      status: computeRollbackStatus({
        matchedCheckpoints: plan.selected.length,
        appliedCount: summary.restored.length + summary.deleted.length,
        conflictCount: summary.conflicts.length,
        skippedCount: summary.skipped.length,
        failedCount: summary.failed.length,
        unchangedCount: summary.unchanged.length,
      }),
    };
  });
}

export async function rollbackToCheckpoint(options: {
  cwd: string;
  checkpointId?: string;
  baseDataDir?: string;
  previewHashes?: Record<string, string>;
  forcePaths?: string[];
  allowLegacy?: boolean;
}): Promise<RollbackResult> {
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, async () => {
    let targetId = options.checkpointId;
    if (!targetId) {
      const list = await listWorkspaceCheckpoints(options.cwd, options.baseDataDir);
      if (list.length === 0) throw new Error("No checkpoints available for this workspace.");
      targetId = list[0].id;
    }
    if (!isValidCheckpointId(targetId)) throw new Error("Invalid checkpoint ID.");
    const cpFile = path.join(dir, `${targetId}.json`);
    const checkpoint = await readCheckpointJson(cpFile);
    if (!checkpoint) throw new Error("Invalid checkpoint file format.");

    const forceSet = new Set((options.forcePaths ?? []).map((p) => pathKey(p)));
    const actions: PlannedPathAction[] = [];
    for (const rawEntry of checkpoint.files) {
      if (!rawEntry || typeof rawEntry !== "object" || typeof rawEntry.targetPath !== "string") continue;
      actions.push(await planSinglePathChain({
        dir, cwd: options.cwd,
        steps: [{ checkpoint, entry: rawEntry }],
        protectedByNewerExternal: false,
        allowLegacy: options.allowLegacy,
        readCurrentContent: false,
      }));
    }

    if (options.previewHashes) {
      const prevSet = new Set(Object.keys(options.previewHashes));
      const added = actions.filter((a) => !prevSet.has(a.key));
      if (added.length > 0) {
        return {
          checkpointId: checkpoint.id,
          restored: [], deleted: [],
          skipped: actions.map((a) => a.targetPath),
          conflictFiles: added.map((a) => a.targetPath),
          unchangedFiles: [], failedFiles: [],
          skippedDetails: actions.map((a) => ({
            targetPath: a.targetPath,
            category: "conflict",
            reason: !prevSet.has(a.key) ? "unpreviewed_file_scope_changed" : "preview_scope_changed",
          })),
          backupPaths: [],
          scopeChanged: true,
          requiresFreshPreview: true,
          status: "conflict",
        };
      }
    }

    const summary = createApplySummary();
    for (const action of actions) {
      await executePlannedAction({ dir, action, summary, forceSet, previewHashes: options.previewHashes });
    }
    return {
      checkpointId: checkpoint.id,
      restored: summary.restored,
      deleted: summary.deleted,
      skipped: summary.skipped,
      conflictFiles: summary.conflicts,
      unchangedFiles: summary.unchanged,
      failedFiles: summary.failed,
      skippedDetails: summary.skippedDetails,
      backupPaths: summary.backupPaths,
      status: computeRollbackStatus({
        matchedCheckpoints: 1,
        appliedCount: summary.restored.length + summary.deleted.length,
        conflictCount: summary.conflicts.length,
        skippedCount: summary.skipped.length,
        failedCount: summary.failed.length,
        unchangedCount: summary.unchanged.length,
      }),
    };
  });
}
