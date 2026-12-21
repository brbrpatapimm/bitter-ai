import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  completeFileCheckpointSnapshot,
  markFileCheckpointFailed,
  recordFileCheckpointSnapshot,
  recoverIncompleteCheckpoints,
  type CheckpointOwner,
} from "@/lib/checkpoints";
import { getWorkspaceCheckpointDir } from "@/lib/checkpoints/fs-store";
import { readDiskFileState, sha256Hex } from "@/lib/checkpoints/types";
import { writeFileAtomicBuffer } from "@/lib/local-fs/atomic-write";
import { invalidateNavigationForPaths } from "@/lib/lsp-engine";
import { planFileBatch } from "./preflight";
import type {
  FileBatchJournal,
  FileBatchOpInput,
  FileBatchPostState,
  FileBatchRecoveryReport,
  FileBatchResult,
  PreparedBatchOp,
} from "./types";

export interface ExecuteFileBatchOptions {
  cwd: string;
  operations: FileBatchOpInput[];
  batchId?: string;
  checkpointId?: string;
  owner?: CheckpointOwner;
  baseDataDir?: string;
  forbiddenTargets?: readonly string[];
  label?: string;
  /** Optional lifecycle hook (e.g. for deterministic failure/crash testing). */
  beforeApplyOp?: (op: PreparedBatchOp, index: number) => Promise<void> | void;
  /** Optional hook run right after op disk write before journal/checkpoint completion. */
  afterWriteOp?: (op: PreparedBatchOp, index: number) => Promise<void> | void;
}

function getJournalPath(cwd: string, batchId: string, baseDataDir?: string): string {
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  return path.join(dir, `batch-${batchId}.json`);
}

async function saveJournal(journalPath: string, journal: FileBatchJournal): Promise<void> {
  journal.updatedAt = new Date().toISOString();
  await writeFileAtomicBuffer(journalPath, JSON.stringify(journal, null, 2));
}

async function verifyExpectedDisk(
  targetPath: string,
  expectedExisted: boolean,
  expectedHash: string | null
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const fresh = await readDiskFileState(targetPath, { readContent: false });
  if (fresh.error) return { ok: false, reason: fresh.error };
  if (expectedExisted) {
    if (!fresh.existed || fresh.hash !== expectedHash) {
      return { ok: false, reason: "concurrent_external_edit" };
    }
  } else if (fresh.existed) {
    return { ok: false, reason: "target_created_concurrently" };
  }
  return { ok: true };
}

async function performCaseOnlyRename(fromPath: string, toPath: string, proposedBuf: Buffer, baseHash: string | null): Promise<void> {
  const check = await verifyExpectedDisk(fromPath, true, baseHash);
  if (!check.ok) throw new Error(check.reason);
  const dir = path.dirname(fromPath);
  const tmpName = path.join(dir, `.bitter-case-rename-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
  await fsp.rename(fromPath, tmpName);
  try {
    await writeFileAtomicBuffer(tmpName, proposedBuf);
    await fsp.rename(tmpName, toPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpName) && !fs.existsSync(fromPath)) {
        await fsp.rename(tmpName, fromPath);
      }
    } catch {
      // Best-effort restore
    }
    throw err;
  }
}

async function applyPreparedOp(op: PreparedBatchOp): Promise<{ afterExisted: boolean; afterHash: string | null }> {
  if (op.kind === "create") {
    await writeFileAtomicBuffer(op.path, op.proposedBuf!, {
      exclusiveCreate: true,
      verifyBeforeReplace: () => verifyExpectedDisk(op.path, false, null),
    });
    return { afterExisted: true, afterHash: op.expectedAfterHash };
  }

  if (op.kind === "edit") {
    await writeFileAtomicBuffer(op.path, op.proposedBuf!, {
      verifyBeforeReplace: () => verifyExpectedDisk(op.path, true, op.baseHash),
    });
    return { afterExisted: true, afterHash: op.expectedAfterHash };
  }

  if (op.kind === "delete") {
    const check = await verifyExpectedDisk(op.path, true, op.baseHash);
    if (!check.ok) throw new Error(check.reason);
    await fsp.unlink(op.path);
    return { afterExisted: false, afterHash: null };
  }

  // rename
  const dest = op.toPath!;
  if (op.caseOnlyRename) {
    await performCaseOnlyRename(op.path, dest, op.proposedBuf!, op.baseHash);
    return { afterExisted: true, afterHash: op.expectedAfterHash };
  }

  const srcCheck = await verifyExpectedDisk(op.path, true, op.baseHash);
  if (!srcCheck.ok) throw new Error(srcCheck.reason);
  const dstCheck = await verifyExpectedDisk(dest, false, null);
  if (!dstCheck.ok) throw new Error(dstCheck.reason);

  const bytesChanged = op.expectedAfterHash !== op.baseHash;
  if (bytesChanged) {
    await writeFileAtomicBuffer(dest, op.proposedBuf!, {
      exclusiveCreate: true,
      verifyBeforeReplace: () => verifyExpectedDisk(dest, false, null),
    });
    await fsp.unlink(op.path);
  } else {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.rename(op.path, dest);
  }
  return { afterExisted: true, afterHash: op.expectedAfterHash };
}

async function rollbackSinglePostState(post: FileBatchPostState): Promise<"restored" | "conflicted"> {
  if (post.kind === "create") {
    const check = await verifyExpectedDisk(post.path, true, post.afterHash);
    if (!check.ok) return "conflicted";
    await fsp.unlink(post.path);
    return "restored";
  }

  if (post.kind === "edit") {
    const check = await verifyExpectedDisk(post.path, true, post.afterHash);
    if (!check.ok || !post.baseBuf) return "conflicted";
    await writeFileAtomicBuffer(post.path, post.baseBuf, {
      verifyBeforeReplace: () => verifyExpectedDisk(post.path, true, post.afterHash),
    });
    return "restored";
  }

  if (post.kind === "delete") {
    const check = await verifyExpectedDisk(post.path, false, null);
    if (!check.ok || !post.baseBuf) return "conflicted";
    await writeFileAtomicBuffer(post.path, post.baseBuf, {
      exclusiveCreate: true,
      verifyBeforeReplace: () => verifyExpectedDisk(post.path, false, null),
    });
    return "restored";
  }

  // rename rollback
  const dest = post.toPath!;
  const destCheck = await verifyExpectedDisk(dest, true, post.afterHash);
  if (!destCheck.ok || !post.baseBuf) return "conflicted";

  if (post.caseOnlyRename) {
    await performCaseOnlyRename(dest, post.path, post.baseBuf, post.afterHash);
    return "restored";
  }

  const origCheck = await verifyExpectedDisk(post.path, false, null);
  if (!origCheck.ok) return "conflicted";
  await writeFileAtomicBuffer(post.path, post.baseBuf, {
    exclusiveCreate: true,
    verifyBeforeReplace: () => verifyExpectedDisk(post.path, false, null),
  });
  await fsp.unlink(dest);
  return "restored";
}

function collectTouchedPaths(ops: PreparedBatchOp[]): string[] {
  const out = new Set<string>();
  for (const op of ops) {
    out.add(op.path);
    if (op.toPath) out.add(op.toPath);
  }
  return Array.from(out);
}

export async function executeFileBatch(options: ExecuteFileBatchOptions): Promise<FileBatchResult> {
  const plan = await planFileBatch({
    cwd: options.cwd,
    operations: options.operations,
    batchId: options.batchId,
    checkpointId: options.checkpointId,
    forbiddenTargets: options.forbiddenTargets,
  });

  if (!plan.ok) {
    return {
      ok: false,
      status: "preflight_rejected",
      batchId: plan.batchId,
      checkpointId: plan.checkpointId,
      impact: plan.impact,
      applied: [],
      restored: [],
      skipped: options.operations.map((o) => o.path),
      conflicted: [],
      failed: plan.preflightErrors.map((e) => ({ path: e.path, reason: e.reason })),
      preflightErrors: plan.preflightErrors,
      error: plan.preflightErrors.map((e) => e.detail).join("; "),
    };
  }

  const journalPath = getJournalPath(plan.cwd, plan.batchId, options.baseDataDir);
  const journal: FileBatchJournal = {
    version: 1,
    batchId: plan.batchId,
    checkpointId: plan.checkpointId,
    cwd: plan.cwd,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: "pending",
    owner: options.owner,
    entries: plan.operations.map((op) => ({
      opId: op.id,
      kind: op.kind,
      path: op.path,
      ...(op.toPath ? { toPath: op.toPath } : {}),
      baseExisted: op.baseExisted,
      baseHash: op.baseHash,
      expectedAfterExisted: op.expectedAfterExisted,
      expectedAfterHash: op.expectedAfterHash,
      state: "pending",
    })),
  };
  await saveJournal(journalPath, journal);

  const completedPosts: FileBatchPostState[] = [];
  const applied: string[] = [];
  const skipped: string[] = [];
  const failed: Array<{ path: string; reason: string }> = [];
  let failedIndex = -1;
  let failureMessage = "";

  for (let i = 0; i < plan.operations.length; i++) {
    const op = plan.operations[i];
    const cpLabel = options.label ?? `File batch ${plan.batchId}`;

    // Record checkpoint pending snapshot(s) before side effect
    const snap = await recordFileCheckpointSnapshot({
      checkpointId: plan.checkpointId,
      owner: options.owner,
      cwd: plan.cwd,
      baseDataDir: options.baseDataDir,
      targetPath: op.path,
      operation: op.kind === "rename" && !op.caseOnlyRename ? "delete" : op.kind,
      expectedAfterExisted: op.kind === "rename" && !op.caseOnlyRename ? false : op.expectedAfterExisted,
      expectedAfterHash: op.kind === "rename" && !op.caseOnlyRename ? null : op.expectedAfterHash,
      renamedTo: op.toPath ?? null,
      label: cpLabel,
    });

    if (!snap.recorded && !(snap.reason === "already_snapshotted" && snap.backupValid !== false)) {
      failedIndex = i;
      failureMessage = `Checkpoint snapshot failed for ${op.relativePath}: ${snap.reason ?? "unknown"}`;
      failed.push({ path: op.path, reason: snap.reason ?? "checkpoint_failed" });
      journal.entries[i].state = "failed";
      journal.entries[i].reason = failureMessage;
      break;
    }

    let destSnapOpId: string | undefined;
    if (op.kind === "rename" && !op.caseOnlyRename && op.toPath) {
      const destSnap = await recordFileCheckpointSnapshot({
        checkpointId: plan.checkpointId,
        owner: options.owner,
        cwd: plan.cwd,
        baseDataDir: options.baseDataDir,
        targetPath: op.toPath,
        operation: "create",
        expectedAfterExisted: true,
        expectedAfterHash: op.expectedAfterHash,
        renamedFrom: op.path,
        label: cpLabel,
      });
      if (!destSnap.recorded && !(destSnap.reason === "already_snapshotted" && destSnap.backupValid !== false)) {
        failedIndex = i;
        failureMessage = `Destination checkpoint snapshot failed for ${op.toRelativePath}: ${destSnap.reason ?? "unknown"}`;
        failed.push({ path: op.toPath, reason: destSnap.reason ?? "checkpoint_failed" });
        journal.entries[i].state = "failed";
        journal.entries[i].reason = failureMessage;
        break;
      }
      destSnapOpId = destSnap.operationId;
    }

    try {
      if (options.beforeApplyOp) await options.beforeApplyOp(op, i);
      const postRes = await applyPreparedOp(op);
      if (options.afterWriteOp) await options.afterWriteOp(op, i);

      if (op.kind === "rename" && !op.caseOnlyRename && op.toPath) {
        await completeFileCheckpointSnapshot({
          checkpointId: plan.checkpointId,
          owner: options.owner,
          cwd: plan.cwd,
          baseDataDir: options.baseDataDir,
          targetPath: op.path,
          operation: "delete",
          operationId: snap.operationId,
          expectedAfterExisted: false,
        });
        await completeFileCheckpointSnapshot({
          checkpointId: plan.checkpointId,
          owner: options.owner,
          cwd: plan.cwd,
          baseDataDir: options.baseDataDir,
          targetPath: op.toPath,
          operation: "create",
          operationId: destSnapOpId,
          expectedAfterContent: op.proposedBuf!,
        });
      } else {
        await completeFileCheckpointSnapshot({
          checkpointId: plan.checkpointId,
          owner: options.owner,
          cwd: plan.cwd,
          baseDataDir: options.baseDataDir,
          targetPath: op.caseOnlyRename && op.toPath ? op.toPath : op.path,
          operation: op.kind,
          operationId: snap.operationId,
          expectedAfterExisted: postRes.afterExisted,
          ...(op.proposedBuf ? { expectedAfterContent: op.proposedBuf } : {}),
        });
      }

      completedPosts.push({
        opId: op.id,
        kind: op.kind,
        path: op.path,
        toPath: op.toPath,
        caseOnlyRename: op.caseOnlyRename,
        baseExisted: op.baseExisted,
        baseHash: op.baseHash,
        baseBuf: op.baseBuf,
        afterExisted: postRes.afterExisted,
        afterHash: postRes.afterHash,
        checkpointOpId: snap.operationId,
        destCheckpointOpId: destSnapOpId,
      });
      applied.push(op.toPath ?? op.path);
      journal.entries[i].state = "committed";
      journal.entries[i].afterHash = postRes.afterHash;
      await saveJournal(journalPath, journal);
    } catch (err) {
      failedIndex = i;
      failureMessage = err instanceof Error ? err.message : String(err);
      failed.push({ path: op.toPath ?? op.path, reason: failureMessage });
      journal.entries[i].state = "failed";
      journal.entries[i].reason = failureMessage;
      await markFileCheckpointFailed({
        checkpointId: plan.checkpointId,
        owner: options.owner,
        cwd: plan.cwd,
        baseDataDir: options.baseDataDir,
        targetPath: op.path,
        operationId: snap.operationId,
        reason: failureMessage,
      });
      if (op.toPath && destSnapOpId) {
        await markFileCheckpointFailed({
          checkpointId: plan.checkpointId,
          owner: options.owner,
          cwd: plan.cwd,
          baseDataDir: options.baseDataDir,
          targetPath: op.toPath,
          operationId: destSnapOpId,
          reason: failureMessage,
        });
      }
      break;
    }
  }

  const touchedPaths = collectTouchedPaths(plan.operations);

  if (failedIndex === -1) {
    journal.status = "committed";
    await saveJournal(journalPath, journal);
    invalidateNavigationForPaths(plan.cwd, touchedPaths, options.baseDataDir);
    return {
      ok: true,
      status: "completed",
      batchId: plan.batchId,
      checkpointId: plan.checkpointId,
      impact: plan.impact,
      applied,
      restored: [],
      skipped: [],
      conflicted: [],
      failed: [],
    };
  }

  for (let s = failedIndex + 1; s < plan.operations.length; s++) {
    const skippedPath = plan.operations[s].toPath ?? plan.operations[s].path;
    skipped.push(skippedPath);
    journal.entries[s].state = "skipped";
  }

  const restored: string[] = [];
  const conflicted: string[] = [];
  for (let r = completedPosts.length - 1; r >= 0; r--) {
    const post = completedPosts[r];
    const targetLabel = post.toPath ?? post.path;
    try {
      const outcome = await rollbackSinglePostState(post);
      if (outcome === "restored") {
        restored.push(post.path);
        const jEntry = journal.entries.find((e) => e.opId === post.opId);
        if (jEntry) jEntry.state = "restored";
      } else {
        conflicted.push(targetLabel);
        const jEntry = journal.entries.find((e) => e.opId === post.opId);
        if (jEntry) {
          jEntry.state = "conflicted";
          jEntry.reason = "external_modification_preserved";
        }
      }
    } catch (err) {
      conflicted.push(targetLabel);
      const jEntry = journal.entries.find((e) => e.opId === post.opId);
      if (jEntry) {
        jEntry.state = "conflicted";
        jEntry.reason = err instanceof Error ? err.message : String(err);
      }
    }
  }

  const status = conflicted.length > 0 ? "partial_conflict" : "rolled_back";
  journal.status = status;
  await saveJournal(journalPath, journal);
  invalidateNavigationForPaths(plan.cwd, touchedPaths, options.baseDataDir);

  return {
    ok: false,
    status,
    batchId: plan.batchId,
    checkpointId: plan.checkpointId,
    impact: plan.impact,
    applied: conflicted.length > 0 ? [...conflicted] : [],
    restored,
    skipped,
    conflicted,
    failed,
    error: failureMessage,
  };
}

export async function recoverPendingFileBatches(options: {
  cwd: string;
  baseDataDir?: string;
}): Promise<FileBatchRecoveryReport> {
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  const report: FileBatchRecoveryReport = {
    batchesChecked: 0,
    recoveredCommitted: 0,
    recoveredFailed: 0,
    flaggedUnknown: 0,
    recoveredBatchIds: [],
  };

  let files: string[] = [];
  try {
    files = (await fsp.readdir(dir)).filter((f) => f.startsWith("batch-") && f.endsWith(".json"));
  } catch {
    await recoverIncompleteCheckpoints(options);
    return report;
  }

  for (const file of files) {
    const full = path.join(dir, file);
    let journal: FileBatchJournal;
    try {
      journal = JSON.parse(await fsp.readFile(full, "utf8")) as FileBatchJournal;
    } catch {
      continue;
    }
    if (journal.status !== "pending") continue;
    report.batchesChecked += 1;
    report.recoveredBatchIds.push(journal.batchId);

    for (const entry of journal.entries) {
      if (entry.state !== "pending") continue;
      const checkPath = entry.toPath ?? entry.path;
      const disk = await readDiskFileState(checkPath, { readContent: false });
      const matchesExpectedAfter = entry.expectedAfterExisted
        ? disk.existed && disk.hash === entry.expectedAfterHash
        : !disk.existed;
      const matchesBase = entry.baseExisted
        ? disk.existed && disk.hash === entry.baseHash
        : !disk.existed;

      if (matchesExpectedAfter) {
        entry.state = "committed";
        entry.afterHash = disk.hash;
        report.recoveredCommitted += 1;
      } else if (matchesBase) {
        entry.state = "failed";
        entry.reason = "recovered_not_applied";
        report.recoveredFailed += 1;
      } else {
        entry.state = "conflicted";
        entry.reason = "disk_diverged_during_crash";
        report.flaggedUnknown += 1;
      }
    }
    journal.status = "recovered";
    await saveJournal(full, journal);
  }

  await recoverIncompleteCheckpoints(options);
  return report;
}

export function hashBufferForBatch(buf: Buffer): string {
  return sha256Hex(buf);
}
