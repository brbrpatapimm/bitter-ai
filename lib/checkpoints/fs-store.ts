import "server-only";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomicBuffer } from "@/lib/local-fs/atomic-write";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  CHECKPOINT_FORMAT_VERSION,
  MAX_CHECKPOINT_AGE_MS,
  MAX_CHECKPOINTS_PER_WORKSPACE,
  MAX_WORKSPACE_CHECKPOINT_BYTES,
  isValidCheckpointId,
  sha256Hex,
  type CheckpointOwner,
  type CheckpointRetentionInfo,
  type CheckpointSummary,
  type WorkspaceCheckpoint,
} from "./types";

// Serialize snapshot updates, recovery, and rollback per workspace across route handlers.
const checkpointRuntime = globalThis as typeof globalThis & {
  __bitterCheckpointLocks?: Map<string, Promise<unknown>>;
};
const checkpointWriteLocks = checkpointRuntime.__bitterCheckpointLocks ??= new Map();

export async function withCheckpointLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = checkpointWriteLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = prev.then(() => gate, () => gate);
  checkpointWriteLocks.set(lockKey, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (checkpointWriteLocks.get(lockKey) === tail) {
      checkpointWriteLocks.delete(lockKey);
    }
  }
}

export function getWorkspaceCheckpointDir(cwd: string, baseDataDir?: string): string {
  const normalized = path.resolve(cwd).toLowerCase();
  const hash = crypto.createHash("sha1").update(normalized).digest("hex").slice(0, 12);
  const root = baseDataDir ?? getBitterDataDir();
  return path.join(root, "checkpoints", hash);
}

export async function saveBlob(dir: string, buf: Buffer): Promise<{ blobRel: string; hash: string }> {
  const hash = sha256Hex(buf);
  const blobRel = `blobs/${hash}.bin`;
  const blobPath = path.join(dir, blobRel);
  try {
    const existing = await fs.readFile(blobPath);
    if (sha256Hex(existing) === hash) return { blobRel, hash };
  } catch {
    // Missing or unreadable blob; rewrite atomically below.
  }
  await writeFileAtomicBuffer(blobPath, buf);
  return { blobRel, hash };
}

export async function loadBlob(
  dir: string,
  blobRel: string | null | undefined,
  expectedHash: string | null | undefined
): Promise<Buffer | null> {
  if (!blobRel || !expectedHash) return null;
  const blobsRoot = path.resolve(dir, "blobs");
  const fullPath = path.resolve(dir, blobRel);
  const prefix = blobsRoot.endsWith(path.sep) ? blobsRoot : `${blobsRoot}${path.sep}`;
  if (!fullPath.startsWith(prefix)) return null;
  try {
    const buf = await fs.readFile(fullPath);
    return sha256Hex(buf) === expectedHash ? buf : null;
  } catch {
    return null;
  }
}

export async function saveConflictBackup(
  dir: string,
  targetPath: string,
  buf: Buffer
): Promise<string> {
  const backupDir = path.join(dir, "conflict-backups");
  await fs.mkdir(backupDir, { recursive: true });
  const hash8 = sha256Hex(buf).slice(0, 8);
  const safeBase = path.basename(targetPath).replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 48);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `${stamp}-${hash8}-${safeBase}`);
  await writeFileAtomicBuffer(backupPath, buf);
  return backupPath;
}

export function isCheckpointProtected(cp: WorkspaceCheckpoint): boolean {
  return cp.files.some(
    (entry) =>
      entry.operationStatus === "pending" ||
      entry.operationStatus === "recovered_unknown" ||
      entry.needsReview === true ||
      Boolean(entry.conflictBackupPath)
  );
}

export async function readAllCheckpointsRaw(
  dir: string,
  includeEmpty = false
): Promise<Array<{ fullPath: string; cp: WorkspaceCheckpoint; sizeBytes: number; mtimeMs: number }>> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const results: Array<{ fullPath: string; cp: WorkspaceCheckpoint; sizeBytes: number; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const fullPath = path.join(dir, entry.name);
    try {
      const [raw, st] = await Promise.all([fs.readFile(fullPath, "utf8"), fs.stat(fullPath)]);
      const cp = JSON.parse(raw) as WorkspaceCheckpoint;
      if (
        typeof cp?.id === "string" &&
        isValidCheckpointId(cp.id) &&
        entry.name === `${cp.id}.json` &&
        typeof cp.createdAt === "string" &&
        Array.isArray(cp.files) &&
        (includeEmpty || cp.files.length > 0)
      ) {
        results.push({ fullPath, cp, sizeBytes: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Skip corrupted checkpoint JSON
    }
  }
  results.sort((a, b) => b.cp.createdAt.localeCompare(a.cp.createdAt) || b.mtimeMs - a.mtimeMs);
  return results;
}

export async function readWorkspaceCheckpoints(
  cwd: string,
  baseDataDir?: string
): Promise<WorkspaceCheckpoint[]> {
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  const rows = await readAllCheckpointsRaw(dir, false);
  return rows.map((row) => row.cp);
}

export async function writeCheckpointJson(cpFile: string, cp: WorkspaceCheckpoint): Promise<void> {
  await writeFileAtomicBuffer(cpFile, JSON.stringify(cp, null, 2));
}

export async function readCheckpointJson(cpFile: string): Promise<WorkspaceCheckpoint | null> {
  try {
    const raw = await fs.readFile(cpFile, "utf8");
    const parsed = JSON.parse(raw) as WorkspaceCheckpoint;
    return typeof parsed?.id === "string" && Array.isArray(parsed.files) ? parsed : null;
  } catch {
    return null;
  }
}

async function measureDirBytes(dir: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += await measureDirBytes(full);
      else if (entry.isFile()) {
        const st = await fs.stat(full).catch(() => null);
        if (st) total += st.size;
      }
    }
  } catch {
    // ignore missing dir
  }
  return total;
}

async function collectUnreferencedBlobs(dir: string, activeCps: WorkspaceCheckpoint[]): Promise<void> {
  const referenced = new Set<string>();
  for (const cp of activeCps) {
    for (const f of cp.files) {
      if (f.beforeBlob) referenced.add(path.resolve(dir, f.beforeBlob).toLowerCase());
    }
  }
  const blobsDir = path.join(dir, "blobs");
  try {
    const entries = await fs.readdir(blobsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const full = path.resolve(blobsDir, entry.name);
      if (!referenced.has(full.toLowerCase())) {
        await fs.unlink(full).catch(() => undefined);
      }
    }
  } catch {
    // ignore missing blobs dir
  }
}

export async function pruneOldCheckpoints(dir: string): Promise<void> {
  try {
    const all = await readAllCheckpointsRaw(dir, true);
    const now = Date.now();
    const keep: typeof all = [];
    const remove: typeof all = [];
    for (const item of all) {
      const ageMs = now - (Date.parse(item.cp.createdAt) || item.mtimeMs);
      if (isCheckpointProtected(item.cp)) {
        keep.push(item);
      } else if (keep.length >= MAX_CHECKPOINTS_PER_WORKSPACE || ageMs > MAX_CHECKPOINT_AGE_MS) {
        remove.push(item);
      } else {
        keep.push(item);
      }
    }
    await Promise.all(remove.map((item) => fs.unlink(item.fullPath).catch(() => undefined)));
    await collectUnreferencedBlobs(dir, keep.map((item) => item.cp));

    let totalBytes = await measureDirBytes(dir);
    while (totalBytes > MAX_WORKSPACE_CHECKPOINT_BYTES) {
      const candidateIdx = keep
        .map((item, idx) => ({ item, idx }))
        .reverse()
        .find(({ item }) => !isCheckpointProtected(item.cp))?.idx;
      if (candidateIdx === undefined) break;
      const [evicted] = keep.splice(candidateIdx, 1);
      await fs.unlink(evicted.fullPath).catch(() => undefined);
      await collectUnreferencedBlobs(dir, keep.map((item) => item.cp));
      totalBytes = await measureDirBytes(dir);
    }
  } catch {
    // ignore cleanup errors
  }
}

export async function getWorkspaceCheckpointRetention(
  cwd: string,
  baseDataDir?: string
): Promise<CheckpointRetentionInfo> {
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  const rows = await readAllCheckpointsRaw(dir, false).catch(() => []);
  const totalBytes = await measureDirBytes(dir);
  return {
    count: rows.length,
    maxCount: MAX_CHECKPOINTS_PER_WORKSPACE,
    totalBytes,
    maxBytes: MAX_WORKSPACE_CHECKPOINT_BYTES,
    maxAgeDays: Math.round(MAX_CHECKPOINT_AGE_MS / (24 * 60 * 60 * 1000)),
    protectedCount: rows.filter((r) => isCheckpointProtected(r.cp)).length,
    oldestAt: rows.length > 0 ? rows[rows.length - 1].cp.createdAt : null,
    newestAt: rows.length > 0 ? rows[0].cp.createdAt : null,
  };
}

export async function ensureTurnCheckpoint(options: {
  checkpointId: string;
  cwd: string;
  label?: string;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<{ created: boolean; checkpointId: string }> {
  const { checkpointId, cwd, label, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) return { created: false, checkpointId };
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);
  return withCheckpointLock(dir, async () => {
    try {
      await fs.access(cpFile);
      return { created: false, checkpointId };
    } catch {
      const initial: WorkspaceCheckpoint = {
        version: CHECKPOINT_FORMAT_VERSION,
        id: checkpointId,
        cwd: path.resolve(cwd),
        createdAt: new Date().toISOString(),
        label: label?.trim() || "Queued prompt checkpoint",
        files: [],
        owner,
      };
      await writeCheckpointJson(cpFile, initial);
      await pruneOldCheckpoints(dir);
      return { created: true, checkpointId };
    }
  });
}

export async function listWorkspaceCheckpoints(
  cwd: string,
  baseDataDir?: string
): Promise<CheckpointSummary[]> {
  const checkpoints = await readWorkspaceCheckpoints(cwd, baseDataDir).catch(() => []);
  return checkpoints.slice(0, MAX_CHECKPOINTS_PER_WORKSPACE).map((cp) => ({
    id: cp.id,
    createdAt: cp.createdAt,
    label: cp.label,
    fileCount: cp.files.length,
    files: cp.files.map((f) => f.targetPath),
    version: cp.version ?? 1,
    hasPending: cp.files.some((f) => f.operationStatus === "pending"),
    hasConflicts: cp.files.some((f) => f.needsReview === true),
  }));
}
