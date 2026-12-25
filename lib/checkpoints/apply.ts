import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import { clearAllCodeGraphSyncTimers } from "@/lib/code-graph/db";
import { notifyLspFileChanged } from "@/lib/lsp-engine";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import { writeFileAtomicBuffer } from "@/lib/local-fs/atomic-write";
import { mapWriteErrorReason, readDiskFileState, type RollbackSkipDetail } from "./types";
import { saveConflictBackup, writeCheckpointJson } from "./storage";
import { diskHashToken, matchesState, type PlannedPathAction } from "./plan";

export interface ApplySummary {
  appliedCheckpoints: Set<string>;
  restored: string[];
  deleted: string[];
  skipped: string[];
  conflicts: string[];
  unchanged: string[];
  failed: string[];
  skippedDetails: RollbackSkipDetail[];
  backupPaths: string[];
}

export function createApplySummary(): ApplySummary {
  return {
    appliedCheckpoints: new Set(),
    restored: [], deleted: [], skipped: [], conflicts: [], unchanged: [], failed: [],
    skippedDetails: [], backupPaths: [],
  };
}

function needsExplicitForce(action: PlannedPathAction): boolean {
  return (
    action.category === "conflict" ||
    action.category === "legacy_unverified" ||
    action.category === "incomplete_operation"
  );
}

async function backupBeforeForce(
  dir: string,
  action: PlannedPathAction,
  expectedPreviewToken?: string
): Promise<{ ok: true; backupPath?: string; existed: boolean; hash: string | null } | { ok: false; error: string }> {
  const fresh = await readDiskFileState(action.targetPath, { readContent: true });
  if (fresh.error) return { ok: false, error: fresh.error };
  if (expectedPreviewToken && diskHashToken(fresh) !== expectedPreviewToken) {
    return { ok: false, error: "changed_since_preview" };
  }
  if (!fresh.existed || !fresh.contentBuf) {
    return { ok: true, existed: false, hash: null };
  }
  const backupPath = await saveConflictBackup(dir, action.targetPath, fresh.contentBuf);
  action.primaryEntry.conflictBackupPath = backupPath;
  return { ok: true, backupPath, existed: true, hash: fresh.hash };
}

async function applyPlannedAction(
  dir: string,
  action: PlannedPathAction,
  forced: boolean,
  expectedPreviewToken?: string
): Promise<{ ok: boolean; conflict?: boolean; action?: "restored" | "deleted"; backupPath?: string; error?: string }> {
  const target = action.targetPath;
  let backupPath: string | undefined;
  let expectedDiskExisted = action.currentDisk.existed;
  let expectedDiskHash = action.currentDisk.hash;

  try {
    if (forced && action.currentDisk.existed) {
      const backed = await backupBeforeForce(dir, action, expectedPreviewToken);
      if (!backed.ok) return { ok: false, conflict: true, error: backed.error };
      backupPath = backed.backupPath;
      expectedDiskExisted = backed.existed;
      expectedDiskHash = backed.hash;
    }

    const verifyTargetUnchanged = async (): Promise<{ ok: true } | { ok: false; reason: string }> => {
      const fresh = await readDiskFileState(target, { readContent: false });
      if (fresh.error) return { ok: false, reason: fresh.error };
      if (expectedPreviewToken && diskHashToken(fresh) !== expectedPreviewToken) {
        return { ok: false, reason: "changed_since_preview" };
      }
      if (!matchesState(fresh.existed, fresh.hash, expectedDiskExisted, expectedDiskHash)) {
        return { ok: false, reason: "changed_during_rollback" };
      }
      return { ok: true };
    };

    if (action.finalExisted) {
      if (!action.finalBuf) return { ok: false, error: "missing_backup", backupPath };
      await fs.mkdir(path.dirname(target), { recursive: true });
      await writeFileAtomicBuffer(target, action.finalBuf, {
        verifyBeforeReplace: verifyTargetUnchanged,
        exclusiveCreate: !expectedDiskExisted,
      });
      return { ok: true, action: "restored", backupPath };
    }

    const preDeleteCheck = await verifyTargetUnchanged();
    if (!preDeleteCheck.ok) return { ok: false, conflict: true, error: preDeleteCheck.reason, backupPath };
    await fs.unlink(target);
    return { ok: true, action: "deleted", backupPath };
  } catch (err) {
    const isConflict = (err as { code?: string })?.code === "ATOMIC_WRITE_CONFLICT";
    return { ok: false, conflict: isConflict, error: mapWriteErrorReason(err), backupPath };
  }
}

function pushSkipConflict(summary: ApplySummary, targetPath: string, category: PlannedPathAction["category"], reason: string): void {
  summary.skipped.push(targetPath);
  if (category !== "missing_backup") summary.conflicts.push(targetPath);
  summary.skippedDetails.push({ targetPath, category, reason });
}

function recordAppliedOutcome(params: {
  action: PlannedPathAction;
  outcome: { ok: boolean; conflict?: boolean; action?: "restored" | "deleted"; error?: string };
  summary: ApplySummary;
}): void {
  const { action, outcome, summary } = params;
  if (!outcome.ok) {
    if (!outcome.conflict) summary.failed.push(action.targetPath);
    pushSkipConflict(summary, action.targetPath, "conflict", outcome.error ?? "write_failed");
    return;
  }
  if (outcome.action === "restored") summary.restored.push(action.targetPath);
  else if (outcome.action === "deleted") summary.deleted.push(action.targetPath);
  try {
    notifyLspFileChanged(action.targetPath, path.dirname(action.targetPath));
    clearAllCodeGraphSyncTimers();
  } catch {
    // Non-fatal navigation cache invalidation
  }
  for (const cpId of action.checkpointIds) summary.appliedCheckpoints.add(cpId);
  if (action.partialConflict) {
    pushSkipConflict(summary, action.targetPath, "conflict", action.blockedReason ?? "conflict_in_earlier_turn");
  }
}

export async function executePlannedAction(params: {
  dir: string;
  action: PlannedPathAction;
  summary: ApplySummary;
  forceSet: Set<string>;
  previewHashes?: Record<string, string>;
}): Promise<void> {
  const { dir, action, summary, forceSet, previewHashes } = params;
  const expectedPreviewToken = previewHashes ? previewHashes[action.key] : undefined;
  if (expectedPreviewToken && diskHashToken(action.currentDisk) !== expectedPreviewToken) {
    pushSkipConflict(summary, action.targetPath, "conflict", "changed_since_preview");
    return;
  }
  if (action.category === "unchanged") {
    summary.unchanged.push(action.targetPath);
    if (action.partialConflict) {
      pushSkipConflict(summary, action.targetPath, "conflict", action.blockedReason ?? "conflict_in_earlier_turn");
    }
    return;
  }

  const forced = forceSet.has(action.key);
  const requiresForce = needsExplicitForce(action);
  if (action.category === "missing_backup" || (requiresForce && (!forced || !action.canForceRestore))) {
    pushSkipConflict(summary, action.targetPath, action.category, action.reason);
    return;
  }

  const outcome = await applyPlannedAction(dir, action, forced && requiresForce, expectedPreviewToken);
  if (outcome.backupPath) {
    summary.backupPaths.push(outcome.backupPath);
    await writeCheckpointJson(path.join(dir, `${action.primaryCheckpoint.id}.json`), action.primaryCheckpoint).catch((err) => {
      reportSwallowedError("checkpoints", "persist_after_apply", err);
      return undefined;
    });
  }
  recordAppliedOutcome({ action, outcome, summary });
}
