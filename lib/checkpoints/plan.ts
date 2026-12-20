import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import {
  MAX_SNAPSHOT_BYTES,
  isLegacyEntry,
  isPathWithinWorkspace,
  isRealPathWithinWorkspace,
  pathKey,
  readDiskFileState,
  toRelativePath,
  type CheckpointFileEntry,
  type CheckpointOperation,
  type DiskFileState,
  type RollbackFileCategory,
  type RollbackPreviewScope,
  type WorkspaceCheckpoint,
} from "./types";
import { loadBlob } from "./storage";
import { buildPreviewScope, diskHashToken, matchesState } from "./scope";

export { checkPreviewScopeMismatch, diskHashToken, matchesState } from "./scope";

export interface PlannedStep {
  checkpoint: WorkspaceCheckpoint;
  entry: CheckpointFileEntry;
}

export interface PlannedPathAction {
  key: string;
  targetPath: string;
  relativePath: string;
  operation: CheckpointOperation;
  category: RollbackFileCategory;
  reason: string;
  checkpointIds: string[];
  applicableSteps: PlannedStep[];
  primaryCheckpoint: WorkspaceCheckpoint;
  primaryEntry: CheckpointFileEntry;
  canForceRestore: boolean;
  partialConflict: boolean;
  blockedReason?: string;
  currentDisk: DiskFileState;
  finalExisted: boolean;
  finalHash: string | null;
  finalBuf: Buffer | null;
  finalSizeBytes: number | null;
  finalIsBinary: boolean;
  backupValid: boolean;
}

export interface ConversationRollbackPlan {
  selected: WorkspaceCheckpoint[];
  actions: PlannedPathAction[];
  previewHashes: Record<string, string>;
  previewScope: RollbackPreviewScope;
}

type StepEvalResult =
  | { kind: "apply"; beforeBuf: Buffer | null; beforeHash: string | null; beforeExisted: boolean; beforeSize: number | null; isBinary: boolean }
  | { kind: "unchanged" }
  | { kind: "stop"; category: RollbackFileCategory; reason: string; canForceRestore: boolean; beforeBuf: Buffer | null; backupValid: boolean };

function legacyBeforeBuffer(entry: CheckpointFileEntry): Buffer | null {
  if (!entry.existedBefore || typeof entry.previousContent !== "string") return null;
  const buf = Buffer.from(entry.previousContent, "utf8");
  return buf.length <= MAX_SNAPSHOT_BYTES ? buf : null;
}

function conflictReason(entry: CheckpointFileEntry, existed: boolean): string {
  if (!entry.existedBefore && existed) return "created_file_modified";
  if ((entry.operation === "delete" || entry.operation === "rename") && !entry.afterExisted && existed) {
    return "deleted_file_recreated";
  }
  if (entry.afterExisted && !existed) return "file_deleted_externally";
  return "external_or_manual_edit";
}

function evaluateLegacyStep(entry: CheckpointFileEntry, allowLegacy?: boolean): StepEvalResult {
  const legacyBuf = legacyBeforeBuffer(entry);
  if (entry.existedBefore && !legacyBuf) {
    const reason = typeof entry.previousContent === "string" ? "backup_too_large" : "missing_backup";
    return { kind: "stop", category: "missing_backup", reason, canForceRestore: false, beforeBuf: null, backupValid: false };
  }
  if (!allowLegacy) {
    return { kind: "stop", category: "legacy_unverified", reason: "legacy_checkpoint_no_after_hash", canForceRestore: true, beforeBuf: legacyBuf, backupValid: true };
  }
  const h = legacyBuf ? crypto.createHash("sha256").update(legacyBuf).digest("hex") : null;
  return { kind: "apply", beforeBuf: legacyBuf, beforeHash: h, beforeExisted: entry.existedBefore, beforeSize: legacyBuf?.length ?? null, isBinary: false };
}

async function evaluateStepAgainstVirtualState(params: {
  dir: string;
  cwd: string;
  entry: CheckpointFileEntry;
  simExisted: boolean;
  simHash: string | null;
  allowLegacy?: boolean;
}): Promise<StepEvalResult> {
  const { dir, cwd, entry, simExisted, simHash, allowLegacy } = params;
  const target = path.resolve(entry.targetPath);
  if (typeof entry.existedBefore !== "boolean" || !isPathWithinWorkspace(target, cwd)) {
    return { kind: "stop", category: "missing_backup", reason: "outside_workspace", canForceRestore: false, beforeBuf: null, backupValid: false };
  }
  if (!(await isRealPathWithinWorkspace(target, cwd))) {
    return { kind: "stop", category: "missing_backup", reason: "symlink_escape", canForceRestore: false, beforeBuf: null, backupValid: false };
  }
  if (isLegacyEntry(entry)) return evaluateLegacyStep(entry, allowLegacy);

  const beforeBuf = entry.existedBefore ? await loadBlob(dir, entry.beforeBlob, entry.beforeHash) : null;
  const backupValid = !entry.existedBefore || beforeBuf !== null;
  if (matchesState(simExisted, simHash, entry.existedBefore, entry.beforeHash)) return { kind: "unchanged" };
  if (entry.operationStatus !== "committed") {
    const isPostWriteConflict = entry.failureReason === "concurrent_external_edit_after_write";
    const reason = entry.failureReason ?? (entry.operationStatus === "failed" ? "operation_failed_disk_changed" : "incomplete_operation_needs_review");
    return { kind: "stop", category: isPostWriteConflict ? "conflict" : "incomplete_operation", reason, canForceRestore: backupValid, beforeBuf, backupValid };
  }
  if (!backupValid) {
    return { kind: "stop", category: "missing_backup", reason: "corrupt_or_missing_backup", canForceRestore: false, beforeBuf: null, backupValid: false };
  }
  if (typeof entry.afterExisted === "boolean" && matchesState(simExisted, simHash, entry.afterExisted, entry.afterHash)) {
    return {
      kind: "apply", beforeBuf, beforeHash: entry.beforeHash ?? null, beforeExisted: entry.existedBefore,
      beforeSize: entry.beforeSizeBytes ?? (beforeBuf?.length ?? null), isBinary: Boolean(entry.isBinary),
    };
  }
  return { kind: "stop", category: "conflict", reason: conflictReason(entry, simExisted), canForceRestore: backupValid, beforeBuf, backupValid };
}

function makeBlockedAction(params: {
  key: string;
  targetPath: string;
  relativePath: string;
  steps: PlannedStep[];
  disk: DiskFileState;
  reason: string;
}): PlannedPathAction {
  const { key, targetPath, relativePath, steps, disk, reason } = params;
  const newest = steps[0]!;
  return {
    key, targetPath, relativePath,
    operation: newest.entry.operation ?? (newest.entry.existedBefore ? "edit" : "create"),
    category: "conflict", reason,
    checkpointIds: steps.map((s) => s.checkpoint.id),
    applicableSteps: [], primaryCheckpoint: newest.checkpoint, primaryEntry: newest.entry,
    canForceRestore: false, partialConflict: false, currentDisk: disk,
    finalExisted: disk.existed, finalHash: disk.hash, finalBuf: null,
    finalSizeBytes: newest.entry.beforeSizeBytes ?? null,
    finalIsBinary: Boolean(newest.entry.isBinary), backupValid: false,
  };
}

function buildStoppedOrUnchangedAction(params: {
  key: string;
  targetPath: string;
  relativePath: string;
  steps: PlannedStep[];
  disk: DiskFileState;
  stopped: (Extract<StepEvalResult, { kind: "stop" }> & { step: PlannedStep }) | null;
}): PlannedPathAction {
  const { key, targetPath, relativePath, steps, disk, stopped } = params;
  const newest = steps[0]!;
  const baseOp = newest.entry.operation ?? (newest.entry.existedBefore ? "edit" : "create");
  if (!stopped) {
    return {
      key, targetPath, relativePath, operation: baseOp, category: "unchanged", reason: "already_at_before_state",
      checkpointIds: steps.map((s) => s.checkpoint.id), applicableSteps: [], primaryCheckpoint: newest.checkpoint, primaryEntry: newest.entry,
      canForceRestore: false, partialConflict: false, currentDisk: disk,
      finalExisted: disk.existed, finalHash: disk.hash, finalBuf: null, finalSizeBytes: disk.existed ? disk.sizeBytes : null,
      finalIsBinary: disk.isBinary, backupValid: true,
    };
  }
  return {
    key, targetPath, relativePath, operation: stopped.step.entry.operation ?? baseOp,
    category: stopped.category, reason: stopped.reason,
    checkpointIds: steps.map((s) => s.checkpoint.id), applicableSteps: [],
    primaryCheckpoint: stopped.step.checkpoint, primaryEntry: stopped.step.entry,
    canForceRestore: stopped.canForceRestore, partialConflict: false, currentDisk: disk,
    finalExisted: stopped.step.entry.existedBefore, finalHash: stopped.step.entry.beforeHash ?? null,
    finalBuf: stopped.beforeBuf, finalSizeBytes: stopped.step.entry.beforeSizeBytes ?? (stopped.beforeBuf?.length ?? null),
    finalIsBinary: Boolean(stopped.step.entry.isBinary), backupValid: stopped.backupValid,
  };
}

function buildAppliedChainAction(params: {
  key: string;
  targetPath: string;
  relativePath: string;
  newest: PlannedStep;
  applicableSteps: PlannedStep[];
  stopped: (Extract<StepEvalResult, { kind: "stop" }> & { step: PlannedStep }) | null;
  disk: DiskFileState;
  sim: { existed: boolean; hash: string | null; buf: Buffer | null; size: number | null; isBinary: boolean };
}): PlannedPathAction {
  const { key, targetPath, relativePath, newest, applicableSteps, stopped, disk, sim } = params;
  const oldestApplied = applicableSteps[applicableSteps.length - 1]!;
  const isNoop = matchesState(disk.existed, disk.hash, sim.existed, sim.hash);
  const baseOp = newest.entry.operation ?? (newest.entry.existedBefore ? "edit" : "create");
  const resolvedReason = stopped
    ? "partial_chain_stopped_at_conflict"
    : sim.existed ? "verified_restore" : "verified_delete";
  return {
    key, targetPath, relativePath,
    operation: isNoop ? (oldestApplied.entry.operation ?? baseOp) : (sim.existed ? "edit" : "create"),
    category: isNoop ? "unchanged" : (sim.existed ? "restore" : "delete"),
    reason: isNoop ? "already_at_before_state" : resolvedReason,
    checkpointIds: applicableSteps.map((s) => s.checkpoint.id),
    applicableSteps, primaryCheckpoint: oldestApplied.checkpoint, primaryEntry: oldestApplied.entry,
    canForceRestore: !isNoop, partialConflict: Boolean(stopped), blockedReason: stopped?.reason,
    currentDisk: disk, finalExisted: sim.existed, finalHash: sim.hash, finalBuf: sim.buf,
    finalSizeBytes: sim.size, finalIsBinary: sim.isBinary, backupValid: true,
  };
}

export async function planSinglePathChain(params: {
  dir: string;
  cwd: string;
  steps: PlannedStep[];
  protectedByNewerExternal: boolean;
  allowLegacy?: boolean;
  readCurrentContent?: boolean;
}): Promise<PlannedPathAction> {
  const { dir, cwd, steps, protectedByNewerExternal, allowLegacy, readCurrentContent } = params;
  const newest = steps[0]!;
  const targetPath = path.resolve(newest.entry.targetPath);
  const key = pathKey(targetPath);
  const relativePath = newest.entry.relativePath ?? toRelativePath(targetPath, cwd);
  const disk = await readDiskFileState(targetPath, { readContent: readCurrentContent ?? false });

  if (protectedByNewerExternal) {
    return makeBlockedAction({ key, targetPath, relativePath, steps, disk, reason: "modified_by_newer_turn_or_chat" });
  }
  if (disk.error) {
    return makeBlockedAction({ key, targetPath, relativePath, steps, disk, reason: disk.error });
  }

  let sim = {
    existed: disk.existed, hash: disk.hash, buf: disk.contentBuf,
    size: disk.existed ? disk.sizeBytes : null, isBinary: disk.isBinary,
  };
  const applicableSteps: PlannedStep[] = [];
  let stopped: (Extract<StepEvalResult, { kind: "stop" }> & { step: PlannedStep }) | null = null;

  for (const step of steps) {
    const res = await evaluateStepAgainstVirtualState({ dir, cwd, entry: step.entry, simExisted: sim.existed, simHash: sim.hash, allowLegacy });
    if (res.kind === "unchanged") continue;
    if (res.kind === "apply") {
      applicableSteps.push(step);
      sim = { existed: res.beforeExisted, hash: res.beforeHash, buf: res.beforeBuf, size: res.beforeSize, isBinary: res.isBinary };
      continue;
    }
    stopped = { ...res, step };
    break;
  }

  if (applicableSteps.length === 0) {
    return buildStoppedOrUnchangedAction({ key, targetPath, relativePath, steps, disk, stopped });
  }
  return buildAppliedChainAction({ key, targetPath, relativePath, newest, applicableSteps, stopped, disk, sim });
}

export async function buildConversationRollbackPlan(options: {
  dir: string;
  cwd: string;
  conversationId: string;
  removedMessageIds: ReadonlySet<string>;
  keptMessageIds: ReadonlySet<string>;
  checkpoints: WorkspaceCheckpoint[];
  allowLegacy?: boolean;
  readCurrentContent?: boolean;
}): Promise<ConversationRollbackPlan> {
  const { dir, cwd, conversationId, removedMessageIds, keptMessageIds, checkpoints, allowLegacy, readCurrentContent } = options;
  const selected = checkpoints.filter(
    (cp) => cp.owner?.conversationId === conversationId && removedMessageIds.has(cp.owner.userMessageId)
  );
  const selectedIds = new Set(selected.map((cp) => cp.id));

  const snapshots = checkpoints.flatMap((checkpoint) =>
    checkpoint.files
      .filter((entry) => typeof entry?.targetPath === "string")
      .map((entry) => {
        const capturedAt = selectedIds.has(checkpoint.id) ? entry.capturedAt : entry.lastCapturedAt ?? entry.capturedAt;
        const time = typeof capturedAt === "number" && Number.isFinite(capturedAt) ? capturedAt : Number.POSITIVE_INFINITY;
        return { checkpoint, entry, time };
      })
  );
  snapshots.sort((a, b) => b.time - a.time || Number(selectedIds.has(a.checkpoint.id)) - Number(selectedIds.has(b.checkpoint.id)));

  const protectedPaths = new Set<string>();
  const chainsByKey = new Map<string, { protectedByExternal: boolean; steps: PlannedStep[] }>();
  for (const { checkpoint, entry } of snapshots) {
    const key = pathKey(entry.targetPath);
    if (!selectedIds.has(checkpoint.id)) {
      if (checkpoint.owner?.conversationId !== conversationId || keptMessageIds.has(checkpoint.owner.userMessageId)) {
        if (!chainsByKey.has(key)) protectedPaths.add(key);
      }
      continue;
    }
    const existing = chainsByKey.get(key);
    if (existing) existing.steps.push({ checkpoint, entry });
    else chainsByKey.set(key, { protectedByExternal: protectedPaths.has(key), steps: [{ checkpoint, entry }] });
  }

  const actions: PlannedPathAction[] = [];
  const previewHashes: Record<string, string> = {};
  for (const chain of chainsByKey.values()) {
    const planned = await planSinglePathChain({
      dir, cwd, steps: chain.steps, protectedByNewerExternal: chain.protectedByExternal, allowLegacy, readCurrentContent,
    });
    actions.push(planned);
    previewHashes[planned.key] = diskHashToken(planned.currentDisk);
  }

  return {
    selected,
    actions,
    previewHashes,
    previewScope: buildPreviewScope(conversationId, removedMessageIds, selected, actions.map((a) => a.key)),
  };
}
