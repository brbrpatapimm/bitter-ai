import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomicBuffer } from "@/lib/local-fs/atomic-write";
import {
  isValidCheckpointId,
  mapWriteErrorReason,
  pathKey,
  readDiskFileState,
  type CheckpointFileEntry,
  type ConversationRollbackResult,
  type RollbackResult,
  type RollbackSkipDetail,
  type RollbackStatus,
} from "./types";
import {
  getWorkspaceCheckpointDir,
  listWorkspaceCheckpoints,
  readCheckpointJson,
  readWorkspaceCheckpoints,
  saveConflictBackup,
  withCheckpointLock,
  writeCheckpointJson,
} from "./storage";
import {
  classifyEntry,
  collectOrderedSnapshots,
  diskHashToken,
  matchesState,
  previewConversationRollback,
  type ClassifiedEntry,
} from "./rollback-preview";

export { previewConversationRollback };

export interface ConversationRollbackScope {
  cwd: string;
  conversationId: string;
  removedMessageIds: ReadonlySet<string>;
  keptMessageIds: ReadonlySet<string>;
  baseDataDir?: string;
  previewHashes?: Record<string, string>;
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

function needsExplicitForce(classified: ClassifiedEntry): boolean {
  return (
    classified.category === "conflict" ||
    classified.category === "legacy_unverified" ||
    classified.category === "incomplete_operation"
  );
}

async function applyClassifiedEntry(
  dir: string,
  target: string,
  entry: CheckpointFileEntry,
  classified: ClassifiedEntry,
  forced: boolean
): Promise<{ ok: boolean; action?: "restored" | "deleted"; backupPath?: string; error?: string }> {
  let backupPath: string | undefined;
  try {
    if (forced && classified.disk.existed && classified.disk.contentBuf) {
      backupPath = await saveConflictBackup(dir, target, classified.disk.contentBuf);
      entry.conflictBackupPath = backupPath;
    }
    if (entry.existedBefore) {
      if (!classified.beforeBuf) return { ok: false, error: "missing_backup" };
      await fs.mkdir(path.dirname(target), { recursive: true });
      await writeFileAtomicBuffer(target, classified.beforeBuf);
      return { ok: true, action: "restored", backupPath };
    }
    if (!forced) {
      const fresh = await readDiskFileState(target, { readContent: false });
      if (!matchesState(fresh, entry.afterExisted ?? true, entry.afterHash)) {
        return { ok: false, error: "changed_during_rollback" };
      }
    }
    await fs.unlink(target);
    return { ok: true, action: "deleted", backupPath };
  } catch (err) {
    return { ok: false, error: mapWriteErrorReason(err), backupPath };
  }
}

interface RollbackAccumulator {
  protectedPaths: Set<string>;
  previewChecked: Set<string>;
  applied: Set<string>;
  restored: Map<string, string>;
  deleted: Map<string, string>;
  skipped: Map<string, string>;
  conflicts: Map<string, string>;
  unchanged: Map<string, string>;
  failed: Map<string, string>;
  skippedDetails: Map<string, RollbackSkipDetail>;
  backupPaths: string[];
}

function createAccumulator(): RollbackAccumulator {
  return {
    protectedPaths: new Set(),
    previewChecked: new Set(),
    applied: new Set(),
    restored: new Map(),
    deleted: new Map(),
    skipped: new Map(),
    conflicts: new Map(),
    unchanged: new Map(),
    failed: new Map(),
    skippedDetails: new Map(),
    backupPaths: [],
  };
}

function recordSkip(acc: RollbackAccumulator, key: string, target: string, detail: RollbackSkipDetail): void {
  acc.protectedPaths.add(key);
  acc.skipped.set(key, target);
  if (detail.category !== "missing_backup") acc.conflicts.set(key, target);
  acc.skippedDetails.set(key, detail);
}

async function processConversationEntry(params: {
  dir: string;
  cwd: string;
  checkpointId: string;
  checkpointSave: () => Promise<void>;
  entry: CheckpointFileEntry;
  acc: RollbackAccumulator;
  forceSet: Set<string>;
  previewHashes?: Record<string, string>;
  allowLegacy?: boolean;
}): Promise<void> {
  const { dir, cwd, checkpointId, checkpointSave, entry, acc, forceSet, previewHashes, allowLegacy } = params;
  const target = path.resolve(entry.targetPath);
  const key = pathKey(target);
  if (acc.protectedPaths.has(key)) {
    if (!acc.skipped.has(key)) {
      recordSkip(acc, key, target, { targetPath: target, category: "conflict", reason: "blocked_by_newer_conflict_or_edit" });
    }
    return;
  }
  const forced = forceSet.has(key);
  const classified = await classifyEntry(dir, cwd, entry, { allowLegacy, readCurrentContent: forced });

  if (previewHashes && key in previewHashes && !acc.previewChecked.has(key)) {
    acc.previewChecked.add(key);
    if (diskHashToken(classified.disk) !== previewHashes[key]) {
      recordSkip(acc, key, target, { targetPath: target, category: "conflict", reason: "changed_since_preview" });
      return;
    }
  }
  if (classified.category === "unchanged") {
    if (!acc.restored.has(key) && !acc.deleted.has(key)) acc.unchanged.set(key, target);
    return;
  }
  const requiresForce = needsExplicitForce(classified);
  if (classified.category === "missing_backup" || (requiresForce && (!forced || !classified.canForceRestore))) {
    recordSkip(acc, key, target, { targetPath: target, category: classified.category, reason: classified.reason });
    return;
  }
  const outcome = await applyClassifiedEntry(dir, target, entry, classified, forced && requiresForce);
  if (outcome.backupPath) {
    acc.backupPaths.push(outcome.backupPath);
    await checkpointSave().catch(() => undefined);
  }
  if (!outcome.ok) {
    acc.failed.set(key, target);
    recordSkip(acc, key, target, { targetPath: target, category: "conflict", reason: outcome.error ?? "write_failed" });
    return;
  }
  acc.unchanged.delete(key);
  if (outcome.action === "restored") { acc.deleted.delete(key); acc.restored.set(key, target); }
  else if (outcome.action === "deleted") { acc.restored.delete(key); acc.deleted.set(key, target); }
  acc.applied.add(checkpointId);
}

export async function rollbackConversationCheckpoints(
  options: ConversationRollbackScope
): Promise<ConversationRollbackResult> {
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, async () => {
    const forceSet = new Set((options.forcePaths ?? []).map((p) => pathKey(p)));
    const checkpoints = await readWorkspaceCheckpoints(options.cwd, options.baseDataDir);
    const selected = checkpoints.filter(
      (cp) => cp.owner?.conversationId === options.conversationId && options.removedMessageIds.has(cp.owner.userMessageId)
    );
    const selectedIds = new Set(selected.map((cp) => cp.id));
    const acc = createAccumulator();

    for (const { checkpoint, entry } of collectOrderedSnapshots(checkpoints, selectedIds)) {
      const key = pathKey(entry.targetPath);
      if (!selectedIds.has(checkpoint.id)) {
        if (checkpoint.owner?.conversationId !== options.conversationId || options.keptMessageIds.has(checkpoint.owner.userMessageId)) {
          acc.protectedPaths.add(key);
        }
        continue;
      }
      await processConversationEntry({
        dir, cwd: options.cwd, checkpointId: checkpoint.id, entry, acc, forceSet,
        checkpointSave: () => writeCheckpointJson(path.join(dir, `${checkpoint.id}.json`), checkpoint),
        previewHashes: options.previewHashes, allowLegacy: options.allowLegacy,
      });
    }
    return {
      rolledBackCheckpoints: acc.applied.size,
      restoredFiles: Array.from(acc.restored.values()),
      deletedFiles: Array.from(acc.deleted.values()),
      skippedFiles: Array.from(acc.skipped.values()),
      conflictFiles: Array.from(acc.conflicts.values()),
      unchangedFiles: Array.from(acc.unchanged.values()),
      failedFiles: Array.from(acc.failed.values()),
      skippedDetails: Array.from(acc.skippedDetails.values()),
      backupPaths: acc.backupPaths,
      matchedCheckpoints: selected.length,
      status: computeRollbackStatus({
        matchedCheckpoints: selected.length, appliedCount: acc.restored.size + acc.deleted.size,
        conflictCount: acc.conflicts.size, skippedCount: acc.skipped.size,
        failedCount: acc.failed.size, unchangedCount: acc.unchanged.size,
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
    const acc = createAccumulator();
    for (const rawEntry of checkpoint.files) {
      if (!rawEntry || typeof rawEntry !== "object" || typeof rawEntry.targetPath !== "string") continue;
      await processConversationEntry({
        dir, cwd: options.cwd, checkpointId: checkpoint.id, entry: rawEntry, acc, forceSet,
        checkpointSave: () => writeCheckpointJson(cpFile, checkpoint),
        previewHashes: options.previewHashes, allowLegacy: options.allowLegacy,
      });
    }
    return {
      checkpointId: checkpoint.id,
      restored: Array.from(acc.restored.values()),
      deleted: Array.from(acc.deleted.values()),
      skipped: Array.from(acc.skipped.values()),
      conflictFiles: Array.from(acc.conflicts.values()),
      unchangedFiles: Array.from(acc.unchanged.values()),
      failedFiles: Array.from(acc.failed.values()),
      skippedDetails: Array.from(acc.skippedDetails.values()),
      backupPaths: acc.backupPaths,
      status: computeRollbackStatus({
        matchedCheckpoints: 1, appliedCount: acc.restored.size + acc.deleted.size,
        conflictCount: acc.conflicts.size, skippedCount: acc.skipped.size,
        failedCount: acc.failed.size, unchangedCount: acc.unchanged.size,
      }),
    };
  });
}
