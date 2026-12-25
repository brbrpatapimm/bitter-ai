import "server-only";

import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomicBuffer } from "@/lib/local-fs/atomic-write";
import { getBitterDataDir } from "@/lib/mcp-store";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import {
  isValidCheckpointId,
  pathKey,
  readDiskFileState,
  type CheckpointFileEntry,
  type CheckpointOwner,
  type RecoveryReport,
  type StartupRecoveryReport,
} from "./types";
import {
  getWorkspaceCheckpointDir,
  readAllCheckpointsRaw,
  readCheckpointJson,
  withCheckpointLock,
  writeCheckpointJson,
} from "./fs-store";

const MAX_STARTUP_LOG_ENTRIES = 20;

const startupRecoveryRuntime = globalThis as typeof globalThis & {
  __bitterStartupCheckpointRecovery?: Promise<StartupRecoveryReport>;
};

export function resolveCheckpointCwdForTarget(
  cwd: string,
  targetPath: string,
  owner?: CheckpointOwner
): string {
  const resolved = path.resolve(targetPath);
  const root = owner?.workspaceCwd ? path.resolve(owner.workspaceCwd).toLowerCase() : null;
  if (root) {
    const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    const targetLower = resolved.toLowerCase();
    if (targetLower === root || targetLower.startsWith(prefix)) return owner!.workspaceCwd!;
  }
  return cwd;
}

function diskMatches(
  disk: Awaited<ReturnType<typeof readDiskFileState>>,
  existed: boolean | null | undefined,
  hash: string | null | undefined
): boolean {
  if (disk.error || typeof existed !== "boolean") return false;
  return existed ? disk.existed && disk.hash === hash : !disk.existed;
}

export function resolvePendingEntryStatus(
  entry: CheckpointFileEntry,
  disk: Awaited<ReturnType<typeof readDiskFileState>>,
  reason?: string
): "committed" | "failed" | "recovered_unknown" {
  const hasKnownAfter = typeof entry.afterExisted === "boolean";
  const matchesBefore = diskMatches(disk, entry.existedBefore, entry.beforeHash);
  const matchesAfter = diskMatches(disk, entry.afterExisted, entry.afterHash);
  const matchesExpectedAfter = !reason && diskMatches(disk, entry.expectedAfterExisted, entry.expectedAfterHash);

  entry.pendingOperationId = null;
  entry.pendingBaseExisted = null;
  entry.pendingBaseHash = null;
  entry.expectedAfterExisted = null;
  entry.expectedAfterHash = null;

  if (matchesAfter || matchesExpectedAfter) {
    entry.operationStatus = "committed";
    entry.afterExisted = disk.existed;
    entry.afterHash = disk.hash;
    entry.afterSizeBytes = disk.existed ? disk.sizeBytes : null;
    entry.lastRecordedHash = disk.hash;
    entry.committedAt = performance.timeOrigin + performance.now();
    if (reason) entry.failureReason = reason;
    else delete entry.failureReason;
    return "committed";
  }
  if (matchesBefore && !hasKnownAfter) {
    entry.operationStatus = "failed";
    entry.failureReason = reason ?? "recovered_not_applied";
    return "failed";
  }
  entry.operationStatus = "recovered_unknown";
  entry.needsReview = true;
  entry.failureReason = reason ?? "disk_diverged_during_crash";
  return "recovered_unknown";
}

export async function markFileCheckpointFailed(options: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  operationId?: string;
  reason?: string;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<void> {
  const { checkpointId, cwd, targetPath, operationId, reason, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return;
  const resolvedTarget = path.resolve(targetPath);
  const dir = getWorkspaceCheckpointDir(resolveCheckpointCwdForTarget(cwd, resolvedTarget, owner), baseDataDir);
  const cpFile = path.join(dir, `${checkpointId}.json`);
  await withCheckpointLock(dir, async () => {
    const cp = await readCheckpointJson(cpFile);
    const entry = cp?.files.find((f) => pathKey(f.targetPath) === pathKey(resolvedTarget));
    if (!cp || !entry || entry.operationStatus !== "pending") return;
    if (operationId && entry.pendingOperationId && entry.pendingOperationId !== operationId) return;
    const disk = await readDiskFileState(resolvedTarget, { readContent: false });
    resolvePendingEntryStatus(entry, disk, reason ?? "write_failed");
    await writeCheckpointJson(cpFile, cp);
  }).catch((err) => {
    reportSwallowedError("checkpoints", "mark_pending_failed", err);
    return undefined;
  });
}

async function recoverIncompleteInDir(dir: string): Promise<RecoveryReport> {
  return withCheckpointLock(dir, async () => {
    const rows = await readAllCheckpointsRaw(dir, false);
    const report: RecoveryReport = {
      checked: 0, recoveredCommitted: 0, recoveredFailed: 0, flaggedUnknown: 0, recoveredPaths: [],
    };
    for (const row of rows) {
      let dirty = false;
      for (const entry of row.cp.files) {
        if (entry.operationStatus !== "pending") continue;
        report.checked += 1;
        const disk = await readDiskFileState(entry.targetPath, { readContent: false });
        const status = resolvePendingEntryStatus(entry, disk);
        if (status === "committed") report.recoveredCommitted += 1;
        else if (status === "failed") report.recoveredFailed += 1;
        else report.flaggedUnknown += 1;
        report.recoveredPaths.push(entry.targetPath);
        dirty = true;
      }
      if (dirty) await writeCheckpointJson(row.fullPath, row.cp);
    }
    return report;
  });
}

export async function recoverIncompleteCheckpoints(options: {
  cwd: string;
  baseDataDir?: string;
}): Promise<RecoveryReport> {
  return recoverIncompleteInDir(getWorkspaceCheckpointDir(options.cwd, options.baseDataDir));
}

function getStartupRecoveryLogPath(baseDataDir?: string): string {
  const root = baseDataDir ?? getBitterDataDir();
  return path.join(root, "checkpoints", "startup-recovery-log.json");
}

export async function readStartupRecoveryLog(baseDataDir?: string): Promise<StartupRecoveryReport[]> {
  try {
    const raw = await fs.readFile(getStartupRecoveryLogPath(baseDataDir), "utf8");
    const parsed = JSON.parse(raw) as { runs?: StartupRecoveryReport[] };
    return Array.isArray(parsed?.runs) ? parsed.runs : [];
  } catch {
    return [];
  }
}

async function appendStartupRecoveryLog(report: StartupRecoveryReport, baseDataDir?: string): Promise<void> {
  const logPath = getStartupRecoveryLogPath(baseDataDir);
  await withCheckpointLock(logPath, async () => {
    const existing = await readStartupRecoveryLog(baseDataDir);
    const next = [...existing, report].slice(-MAX_STARTUP_LOG_ENTRIES);
    await writeFileAtomicBuffer(logPath, JSON.stringify({ version: 1, runs: next }, null, 2));
  }).catch((err) => {
    reportSwallowedError("checkpoints", "append_startup_recovery_log", err);
    return undefined;
  });
}

export async function recoverAllWorkspaceCheckpoints(options?: {
  baseDataDir?: string;
  recordBootLog?: boolean;
}): Promise<StartupRecoveryReport> {
  const root = options?.baseDataDir ?? getBitterDataDir();
  const checkpointsRoot = path.join(root, "checkpoints");
  const aggregate: StartupRecoveryReport = {
    workspacesScanned: 0,
    checked: 0,
    recoveredCommitted: 0,
    recoveredFailed: 0,
    flaggedUnknown: 0,
    recoveredPaths: [],
    ranAt: new Date().toISOString(),
    pid: process.pid,
  };
  let dirents;
  try {
    dirents = await fs.readdir(checkpointsRoot, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
    if (options?.recordBootLog) await appendStartupRecoveryLog(aggregate, options.baseDataDir);
    return aggregate;
  }
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    const wsDir = path.join(checkpointsRoot, dirent.name);
    aggregate.workspacesScanned += 1;
    const sub = await recoverIncompleteInDir(wsDir);
    aggregate.checked += sub.checked;
    aggregate.recoveredCommitted += sub.recoveredCommitted;
    aggregate.recoveredFailed += sub.recoveredFailed;
    aggregate.flaggedUnknown += sub.flaggedUnknown;
    aggregate.recoveredPaths.push(...sub.recoveredPaths);
  }
  if (options?.recordBootLog) {
    await appendStartupRecoveryLog(aggregate, options.baseDataDir);
  }
  return aggregate;
}

export function ensureStartupCheckpointRecovery(options?: {
  baseDataDir?: string;
  force?: boolean;
}): Promise<StartupRecoveryReport> {
  if (!options?.force && startupRecoveryRuntime.__bitterStartupCheckpointRecovery) {
    return startupRecoveryRuntime.__bitterStartupCheckpointRecovery;
  }
  const run = recoverAllWorkspaceCheckpoints({
    baseDataDir: options?.baseDataDir,
    recordBootLog: true,
  });
  if (!options?.force) {
    startupRecoveryRuntime.__bitterStartupCheckpointRecovery = run;
  }
  return run;
}
