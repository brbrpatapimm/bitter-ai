import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  completeFileCheckpointSnapshot,
  markFileCheckpointFailed,
  recordFileCheckpointSnapshot,
  type CheckpointOwner,
} from "@/lib/checkpoints";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { writeFileAtomicSync, type ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import { invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { withGitRootMergeLock } from "@/lib/workflow/git/merge-lock";
import { fingerprintFileOnDisk, readHeadBlobFingerprint, sha256Buffer } from "./baseline";
import type {
  TournamentApplyConflict,
  WorktreeDelta,
  WorkspaceFileFingerprint,
  WorkspaceStartManifest,
} from "./types";

interface TouchedApplyRecord {
  rel: string;
  dest: string;
  existedBefore: boolean;
  beforeBuf: Buffer | null;
  writtenHash: string | null;
  existedAfter: boolean;
}

export interface WorktreeApplyOutcome {
  ok: boolean;
  conflict: boolean;
  conflicts: TournamentApplyConflict[];
  partialApply: boolean;
  appliedFiles: string[];
  rolledBackFiles: string[];
  failedFiles: string[];
  error?: string;
}

export interface ApplyWorktreeDeltaParams {
  winnerDelta: WorktreeDelta;
  winnerModelId: string;
  gitTopLevel: string;
  cwd: string;
  checkpointId: string;
  checkpointOwner?: CheckpointOwner;
  startManifest?: WorkspaceStartManifest;
}

function checkPreApplyConflicts(
  winnerDelta: WorktreeDelta,
  gitTopLevel: string,
  startManifest?: WorkspaceStartManifest
): { conflicts: TournamentApplyConflict[]; expectedMap: Map<string, WorkspaceFileFingerprint> } {
  const conflicts: TournamentApplyConflict[] = [];
  const expectedMap = new Map<string, WorkspaceFileFingerprint>();
  const allPaths = Array.from(new Set([...winnerDelta.changedFiles, ...winnerDelta.deletedFiles]));

  for (const rel of allPaths) {
    const cur = fingerprintFileOnDisk(gitTopLevel, rel).fp;
    if (cur.isSymlink) {
      conflicts.push({ path: rel, reason: "target_is_symlink" });
      continue;
    }
    if (!startManifest) {
      expectedMap.set(rel, cur);
      continue;
    }
    const expectedFp = startManifest.startOverlay.get(rel)
      ?? readHeadBlobFingerprint(gitTopLevel, startManifest.headOid, rel).fp;
    expectedMap.set(rel, expectedFp);

    const matches = cur.existed === expectedFp.existed && (!cur.existed || cur.hash === expectedFp.hash);
    if (!matches) {
      conflicts.push({ path: rel, reason: "workspace_changed_during_tournament" });
    }
  }
  return { conflicts, expectedMap };
}

function rollbackTouchedFilesSafely(touched: TouchedApplyRecord[]): { rolledBack: string[]; remaining: string[] } {
  const rolledBack: string[] = [];
  const remaining: string[] = [];
  for (let i = touched.length - 1; i >= 0; i--) {
    const rec = touched[i];
    try {
      const existsNow = fs.existsSync(rec.dest);
      const curHash = existsNow && !fs.lstatSync(rec.dest).isSymbolicLink()
        ? sha256Buffer(fs.readFileSync(rec.dest))
        : null;
      const stillOwned = rec.existedAfter ? (existsNow && curHash === rec.writtenHash) : !existsNow;
      if (!stillOwned) { remaining.push(rec.rel); continue; }

      if (rec.existedBefore && rec.beforeBuf) {
        fs.mkdirSync(path.dirname(rec.dest), { recursive: true });
        writeFileAtomicSync(rec.dest, rec.beforeBuf, {
          expectedBase: rec.existedAfter ? { existed: true, hash: rec.writtenHash } : { existed: false, hash: null },
        });
      } else if (!rec.existedBefore && existsNow) {
        fs.rmSync(rec.dest, { force: true });
      }
      rolledBack.push(rec.rel);
    } catch {
      remaining.push(rec.rel);
    }
  }
  return { rolledBack, remaining };
}

function canApplySnapshot(snap: { recorded: boolean; reason?: string; backupValid?: boolean }): boolean {
  return snap.recorded || (snap.reason === "already_snapshotted" && snap.backupValid !== false);
}

async function applySingleChangedFile(
  rel: string,
  expected: WorkspaceFileFingerprint,
  params: ApplyWorktreeDeltaParams
): Promise<{ ok: true; record: TouchedApplyRecord } | { ok: false; reason: string }> {
  const dest = path.join(params.gitTopLevel, rel);
  const buf = params.winnerDelta.fileContents.get(rel);
  if (!buf) return { ok: false, reason: "missing_delta_buffer" };
  const beforeBuf = expected.existed && fs.existsSync(dest) ? fs.readFileSync(dest) : null;
  const op = expected.existed ? "edit" : "create";
  const checkpointCwd = params.gitTopLevel;
  const snapshot = await recordFileCheckpointSnapshot({
    checkpointId: params.checkpointId, owner: params.checkpointOwner, cwd: checkpointCwd,
    targetPath: dest, operation: op, expectedAfterContent: buf,
    label: `Pre-tournament snapshot (${params.winnerModelId})`,
  });
  if (!canApplySnapshot(snapshot)) return { ok: false, reason: snapshot.reason ?? "snapshot_blocked" };
  try {
    const expectedBase: ExpectedFileBase = { existed: expected.existed, hash: expected.hash };
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    writeFileAtomicSync(dest, buf, { expectedBase });
    const completion = await completeFileCheckpointSnapshot({
      checkpointId: params.checkpointId, owner: params.checkpointOwner, cwd: checkpointCwd,
      targetPath: dest, operation: op, operationId: snapshot.operationId, expectedAfterContent: buf,
    });
    if (!completion.completed) return { ok: false, reason: completion.reason ?? "post_write_conflict" };
    invalidateDiagnosticsCache(dest, params.cwd);
    reindexFileInCodeGraph(params.cwd, dest);
    return {
      ok: true,
      record: { rel, dest, existedBefore: expected.existed, beforeBuf, writtenHash: sha256Buffer(buf), existedAfter: true },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "write_failed";
    await markFileCheckpointFailed({
      checkpointId: params.checkpointId, owner: params.checkpointOwner, cwd: checkpointCwd,
      targetPath: dest, operationId: snapshot.operationId, reason: msg,
    });
    return { ok: false, reason: msg };
  }
}

async function applySingleDeletedFile(
  rel: string,
  expected: WorkspaceFileFingerprint,
  params: ApplyWorktreeDeltaParams
): Promise<{ ok: true; record: TouchedApplyRecord | null } | { ok: false; reason: string }> {
  const dest = path.join(params.gitTopLevel, rel);
  if (!fs.existsSync(dest)) return { ok: true, record: null };
  const beforeBuf = fs.readFileSync(dest);
  const checkpointCwd = params.gitTopLevel;
  const snapshot = await recordFileCheckpointSnapshot({
    checkpointId: params.checkpointId, owner: params.checkpointOwner, cwd: checkpointCwd,
    targetPath: dest, operation: "delete", expectedAfterExisted: false,
    label: `Pre-tournament delete snapshot (${params.winnerModelId})`,
  });
  if (!canApplySnapshot(snapshot)) return { ok: false, reason: snapshot.reason ?? "snapshot_blocked" };
  try {
    const curHash = crypto.createHash("sha256").update(fs.readFileSync(dest)).digest("hex");
    if (expected.hash && curHash !== expected.hash) throw new Error("target_changed_before_delete");
    fs.rmSync(dest, { force: true });
    const completion = await completeFileCheckpointSnapshot({
      checkpointId: params.checkpointId, owner: params.checkpointOwner, cwd: checkpointCwd,
      targetPath: dest, operation: "delete", operationId: snapshot.operationId, expectedAfterExisted: false,
    });
    if (!completion.completed) return { ok: false, reason: completion.reason ?? "post_delete_conflict" };
    invalidateDiagnosticsCache(dest, params.cwd);
    reindexFileInCodeGraph(params.cwd, dest);
    return { ok: true, record: { rel, dest, existedBefore: true, beforeBuf, writtenHash: null, existedAfter: false } };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "delete_failed";
    await markFileCheckpointFailed({
      checkpointId: params.checkpointId, owner: params.checkpointOwner, cwd: checkpointCwd,
      targetPath: dest, operationId: snapshot.operationId, reason: msg,
    });
    return { ok: false, reason: msg };
  }
}

export async function applyWinningWorktreeDeltaDetailed(
  params: ApplyWorktreeDeltaParams
): Promise<WorktreeApplyOutcome> {
  return withGitRootMergeLock(params.gitTopLevel, async () => {
    const { conflicts, expectedMap } = checkPreApplyConflicts(params.winnerDelta, params.gitTopLevel, params.startManifest);
    if (conflicts.length > 0) {
      return {
        ok: false, conflict: true, conflicts, partialApply: false,
        appliedFiles: [], rolledBackFiles: [], failedFiles: [],
        error: `Workspace changed before applying winner (${conflicts.map((c) => c.path).join(", ")}).`,
      };
    }

    const touched: TouchedApplyRecord[] = [];
    const abortWithRollback = (rel: string, reason: string): WorktreeApplyOutcome => {
      const rb = rollbackTouchedFilesSafely(touched);
      return {
        ok: false, conflict: false, conflicts: [], partialApply: true,
        appliedFiles: rb.remaining, rolledBackFiles: rb.rolledBack, failedFiles: [rel],
        error: `Partial apply failed on ${rel}: ${reason}`,
      };
    };

    for (const rel of params.winnerDelta.changedFiles) {
      const res = await applySingleChangedFile(rel, expectedMap.get(rel)!, params);
      if (!res.ok) return abortWithRollback(rel, res.reason);
      touched.push(res.record);
    }
    for (const rel of params.winnerDelta.deletedFiles) {
      const res = await applySingleDeletedFile(rel, expectedMap.get(rel)!, params);
      if (!res.ok) return abortWithRollback(rel, res.reason);
      if (res.record) touched.push(res.record);
    }
    return {
      ok: true, conflict: false, conflicts: [], partialApply: false,
      appliedFiles: touched.map((t) => t.rel), rolledBackFiles: [], failedFiles: [],
    };
  });
}

export async function applyWinningWorktreeDelta(params: ApplyWorktreeDeltaParams): Promise<string[]> {
  const outcome = await applyWinningWorktreeDeltaDetailed(params);
  return outcome.appliedFiles;
}
