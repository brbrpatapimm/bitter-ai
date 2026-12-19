import "server-only";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";

const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_CHECKPOINTS_PER_WORKSPACE = 15;

// Serialize snapshot updates and rollback for each workspace across route handlers.
const checkpointRuntime = globalThis as typeof globalThis & {
  __bitterCheckpointLocks?: Map<string, Promise<unknown>>;
};
const checkpointWriteLocks = checkpointRuntime.__bitterCheckpointLocks ??= new Map();

async function withCheckpointLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = checkpointWriteLocks.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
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

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  await fs.writeFile(tmpPath, content, "utf8");
  try {
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EPERM" || code === "EBUSY" || code === "EXDEV") {
      await fs.writeFile(filePath, content, "utf8");
      await fs.unlink(tmpPath).catch(() => {});
      return;
    }
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

export interface CheckpointFileEntry {
  targetPath: string;
  existedBefore: boolean;
  previousContent: string | null;
  capturedAt?: number;
  lastCapturedAt?: number;
}

export interface CheckpointOwner {
  conversationId: string;
  userMessageId: string;
  workspaceCwd?: string;
}

export interface WorkspaceCheckpoint {
  id: string;
  cwd: string;
  createdAt: string;
  label: string;
  files: CheckpointFileEntry[];
  owner?: CheckpointOwner;
}

export interface CheckpointSummary {
  id: string;
  createdAt: string;
  label: string;
  fileCount: number;
  files: string[];
}

export interface RollbackResult {
  checkpointId: string;
  restored: string[];
  deleted: string[];
  skipped: string[];
}

function getWorkspaceCheckpointDir(cwd: string, baseDataDir?: string): string {
  const normalized = path.resolve(cwd).toLowerCase();
  const hash = crypto.createHash("sha1").update(normalized).digest("hex").slice(0, 12);
  const root = baseDataDir ?? getBitterDataDir();
  return path.join(root, "checkpoints", hash);
}

function isValidCheckpointId(checkpointId: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(checkpointId);
}

function isPathWithinWorkspace(targetPath: string, workspaceCwd: string): boolean {
  const root = path.resolve(workspaceCwd).toLowerCase();
  const target = path.resolve(targetPath).toLowerCase();
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target === root || target.startsWith(prefix);
}

async function pruneOldCheckpoints(dir: string): Promise<void> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const jsonFiles = entries.filter((e) => e.isFile() && e.name.endsWith(".json"));
    if (jsonFiles.length <= MAX_CHECKPOINTS_PER_WORKSPACE) return;

    const withStats = await Promise.all(
      jsonFiles.map(async (entry) => {
        const full = path.join(dir, entry.name);
        const st = await fs.stat(full);
        return { full, mtimeMs: st.mtimeMs };
      })
    );

    withStats.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const toRemove = withStats.slice(MAX_CHECKPOINTS_PER_WORKSPACE);
    await Promise.all(toRemove.map((item) => fs.unlink(item.full).catch(() => undefined)));
  } catch {
    // ignore cleanup errors
  }
}

/**
 * Ensures a dedicated checkpoint anchor exists before a queued prompt executes,
 * so each queued item has an isolated checkpoint for "Undo to this point".
 */
export async function ensureTurnCheckpoint(options: {
  checkpointId: string;
  cwd: string;
  label?: string;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<{ created: boolean; checkpointId: string }> {
  const { checkpointId, cwd, label, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) {
    return { created: false, checkpointId };
  }
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);

  return withCheckpointLock(dir, async () => {
    try {
      await fs.access(cpFile);
      return { created: false, checkpointId };
    } catch {
      const initial: WorkspaceCheckpoint = {
        id: checkpointId,
        cwd: path.resolve(cwd),
        createdAt: new Date().toISOString(),
        label: label?.trim() || "Queued prompt checkpoint",
        files: [],
        owner,
      };
      await writeFileAtomic(cpFile, JSON.stringify(initial, null, 2));
      await pruneOldCheckpoints(dir);
      return { created: true, checkpointId };
    }
  });
}

/**
 * Records a pre-mutation snapshot for a file within a workspace checkpoint.
 * Keeps the earliest pre-turn state if the same file is touched multiple times under the same checkpointId.
 */
export async function recordFileCheckpointSnapshot(options: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  label?: string;
  owner?: CheckpointOwner;
  baseDataDir?: string;
}): Promise<{ recorded: boolean; reason?: string }> {
  const { checkpointId, cwd, targetPath, label, owner, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) {
    return { recorded: false, reason: "invalid_checkpoint_id" };
  }

  const resolvedTarget = path.resolve(targetPath);
  if (!isPathWithinWorkspace(resolvedTarget, cwd)) {
    return { recorded: false, reason: "outside_workspace" };
  }
  const checkpointCwd = owner?.workspaceCwd && isPathWithinWorkspace(resolvedTarget, owner.workspaceCwd)
    ? owner.workspaceCwd
    : cwd;
  const dir = getWorkspaceCheckpointDir(checkpointCwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);

  return withCheckpointLock(dir, async () => {
    let existingCheckpoint: WorkspaceCheckpoint | null = null;
    try {
      const raw = await fs.readFile(cpFile, "utf8");
      existingCheckpoint = JSON.parse(raw) as WorkspaceCheckpoint;
    } catch {
      existingCheckpoint = null;
    }

    const existingEntry = existingCheckpoint?.files.find(
      (f) => path.resolve(f.targetPath).toLowerCase() === resolvedTarget.toLowerCase()
    );
    if (existingCheckpoint && existingEntry) {
      existingEntry.lastCapturedAt = performance.timeOrigin + performance.now();
      await writeFileAtomic(cpFile, JSON.stringify(existingCheckpoint, null, 2));
      return { recorded: false, reason: "already_snapshotted" };
    }

    let existedBefore = false;
    let previousContent: string | null = null;

    try {
      const st = await fs.stat(resolvedTarget);
      if (!st.isFile()) {
        return { recorded: false, reason: "not_a_regular_file" };
      }
      if (st.size > MAX_SNAPSHOT_BYTES) {
        return { recorded: false, reason: "file_too_large" };
      }
      previousContent = await fs.readFile(resolvedTarget, "utf8");
      existedBefore = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        return { recorded: false, reason: "unreadable_file" };
      }
    }

    const updated: WorkspaceCheckpoint = existingCheckpoint ?? {
      id: checkpointId,
      cwd: path.resolve(checkpointCwd),
      createdAt: new Date().toISOString(),
      label: label?.trim() || "Auto snapshot before file modification",
      files: [],
      owner,
    };

    updated.files.push({
      targetPath: resolvedTarget,
      existedBefore,
      previousContent,
      capturedAt: performance.timeOrigin + performance.now(),
    });

    await writeFileAtomic(cpFile, JSON.stringify(updated, null, 2));
    await pruneOldCheckpoints(dir);
    return { recorded: true };
  });
}

async function readWorkspaceCheckpoints(
  cwd: string,
  baseDataDir?: string
): Promise<WorkspaceCheckpoint[]> {
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const parsed: WorkspaceCheckpoint[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const raw = await fs.readFile(path.join(dir, entry.name), "utf8");
        const cp = JSON.parse(raw) as WorkspaceCheckpoint;
        if (typeof cp?.id === "string" && isValidCheckpointId(cp.id) && entry.name === `${cp.id}.json` &&
            typeof cp.createdAt === "string" && Array.isArray(cp.files) && cp.files.length > 0) {
          parsed.push(cp);
        }
      } catch {
        // skip corrupted snapshot
      }
    }

    parsed.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return parsed;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** Lists up to the latest 15 checkpoints for a workspace, newest first. */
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
  }));
}

interface ConversationRollbackScope {
  cwd: string;
  conversationId: string;
  removedMessageIds: ReadonlySet<string>;
  keptMessageIds: ReadonlySet<string>;
  baseDataDir?: string;
}

export async function rollbackConversationCheckpoints(options: ConversationRollbackScope) {
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, () => rollbackConversationSnapshots(options));
}

async function rollbackConversationSnapshots(options: ConversationRollbackScope) {
  const { cwd, conversationId, removedMessageIds, keptMessageIds, baseDataDir } = options;
  const checkpoints = await readWorkspaceCheckpoints(cwd, baseDataDir);
  const selected = checkpoints.filter((cp) =>
    cp.owner?.conversationId === conversationId && removedMessageIds.has(cp.owner.userMessageId)
  );
  const selectedIds = new Set(selected.map((cp) => cp.id));
  const pathKey = (target: string) => {
    const resolved = path.resolve(target);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const snapshots = checkpoints.flatMap((checkpoint) => checkpoint.files
    .filter((entry) => typeof entry?.targetPath === "string")
    .map((entry) => {
      const capturedAt = selectedIds.has(checkpoint.id)
        ? entry.capturedAt
        : entry.lastCapturedAt ?? entry.capturedAt;
      // Legacy checkpoints only recorded the time at which the checkpoint was opened.
      // Their per-file ordering is unknown, so preserve overlapping files.
      const time = typeof capturedAt === "number" && Number.isFinite(capturedAt)
        ? capturedAt
        : Number.POSITIVE_INFINITY;
      return { checkpoint, entry, time };
    }));
  // Process newest snapshots first. An equally recent snapshot outside the rewind
  // takes precedence, since its ordering relative to these edits is unknown.
  snapshots.sort((a, b) =>
    b.time - a.time ||
    Number(selectedIds.has(a.checkpoint.id)) - Number(selectedIds.has(b.checkpoint.id))
  );
  const protectedPaths = new Set<string>();
  const applied = new Set<string>();
  const restored = new Map<string, string>();
  const deleted = new Map<string, string>();
  const skipped = new Map<string, string>();
  for (const { checkpoint, entry } of snapshots) {
    const key = pathKey(entry.targetPath);
    if (!selectedIds.has(checkpoint.id)) {
      if (checkpoint.owner?.conversationId !== conversationId ||
          keptMessageIds.has(checkpoint.owner.userMessageId)) {
        protectedPaths.add(key);
      }
      continue;
    }
    if (protectedPaths.has(key)) {
      skipped.set(key, entry.targetPath);
      continue;
    }
    const result = await restoreCheckpointFiles(cwd, checkpoint.id, [entry]);
    if (result.skipped.length > 0) {
      protectedPaths.add(key);
      skipped.set(key, entry.targetPath);
      continue;
    }
    if (result.restored.length > 0) {
      deleted.delete(key);
      restored.set(key, result.restored[0]);
      applied.add(checkpoint.id);
    } else if (result.deleted.length > 0) {
      restored.delete(key);
      deleted.set(key, result.deleted[0]);
      applied.add(checkpoint.id);
    }
  }
  return {
    rolledBackCheckpoints: applied.size,
    restoredFiles: Array.from(restored.values()),
    deletedFiles: Array.from(deleted.values()),
    skippedFiles: Array.from(skipped.values()),
    matchedCheckpoints: selected.length,
  };
}

/**
 * Rolls back workspace files to a specified checkpoint (or the most recent checkpoint if omitted).
 */
export async function rollbackToCheckpoint(options: {
  cwd: string;
  checkpointId?: string;
  baseDataDir?: string;
}): Promise<RollbackResult> {
  const dir = getWorkspaceCheckpointDir(options.cwd, options.baseDataDir);
  return withCheckpointLock(dir, () => rollbackWorkspaceCheckpoint(dir, options));
}

async function rollbackWorkspaceCheckpoint(
  dir: string,
  { cwd, checkpointId, baseDataDir }: Parameters<typeof rollbackToCheckpoint>[0]
): Promise<RollbackResult> {
  let targetId = checkpointId;
  if (!targetId) {
    const list = await listWorkspaceCheckpoints(cwd, baseDataDir);
    if (list.length === 0) {
      throw new Error("No checkpoints available for this workspace.");
    }
    targetId = list[0].id;
  }

  if (!isValidCheckpointId(targetId)) {
    throw new Error("Invalid checkpoint ID.");
  }

  const cpFile = path.join(dir, `${targetId}.json`);
  const raw = await fs.readFile(cpFile, "utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as WorkspaceCheckpoint).id !== "string" ||
    !Array.isArray((parsed as WorkspaceCheckpoint).files)
  ) {
    throw new Error("Invalid checkpoint file format.");
  }
  const checkpoint = parsed as WorkspaceCheckpoint;
  return restoreCheckpointFiles(cwd, checkpoint.id, checkpoint.files);
}

async function restoreCheckpointFiles(
  cwd: string,
  checkpointId: string,
  files: CheckpointFileEntry[]
): Promise<RollbackResult> {
  const restored: string[] = [];
  const deleted: string[] = [];
  const skipped: string[] = [];

  for (const rawEntry of files) {
    if (
      !rawEntry ||
      typeof rawEntry !== "object" ||
      typeof rawEntry.targetPath !== "string"
    ) {
      continue;
    }
    const target = path.resolve(rawEntry.targetPath);
    if (typeof rawEntry.existedBefore !== "boolean" || !isPathWithinWorkspace(target, cwd)) {
      skipped.push(target);
      continue;
    }
    try {
      if (rawEntry.existedBefore && typeof rawEntry.previousContent === "string") {
        if (Buffer.byteLength(rawEntry.previousContent, "utf8") > MAX_SNAPSHOT_BYTES) {
          skipped.push(target);
          continue;
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, rawEntry.previousContent, "utf8");
        restored.push(target);
      } else if (!rawEntry.existedBefore) {
        try {
          await fs.unlink(target);
          deleted.push(target);
        } catch {
          skipped.push(target);
        }
      } else {
        skipped.push(target);
      }
    } catch {
      skipped.push(target);
    }
  }

  return {
    checkpointId,
    restored,
    deleted,
    skipped,
  };
}
