import "server-only";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";

const MAX_SNAPSHOT_BYTES = 512 * 1024;
const MAX_CHECKPOINTS_PER_WORKSPACE = 15;

// Per-checkpoint async mutex prevents concurrent parallel tool edits from
// racing on read-modify-write and losing rollback entries.
const checkpointWriteLocks = new Map<string, Promise<unknown>>();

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
}

export interface WorkspaceCheckpoint {
  id: string;
  cwd: string;
  createdAt: string;
  label: string;
  files: CheckpointFileEntry[];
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
  baseDataDir?: string;
}): Promise<{ created: boolean; checkpointId: string }> {
  const { checkpointId, cwd, label, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) {
    return { created: false, checkpointId };
  }
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);

  return withCheckpointLock(cpFile.toLowerCase(), async () => {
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
  baseDataDir?: string;
}): Promise<{ recorded: boolean; reason?: string }> {
  const { checkpointId, cwd, targetPath, label, baseDataDir } = options;
  if (!isValidCheckpointId(checkpointId)) {
    return { recorded: false, reason: "invalid_checkpoint_id" };
  }

  const resolvedTarget = path.resolve(targetPath);
  if (!isPathWithinWorkspace(resolvedTarget, cwd)) {
    return { recorded: false, reason: "outside_workspace" };
  }
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  await fs.mkdir(dir, { recursive: true });
  const cpFile = path.join(dir, `${checkpointId}.json`);

  return withCheckpointLock(cpFile.toLowerCase(), async () => {
    let existingCheckpoint: WorkspaceCheckpoint | null = null;
    try {
      const raw = await fs.readFile(cpFile, "utf8");
      existingCheckpoint = JSON.parse(raw) as WorkspaceCheckpoint;
    } catch {
      existingCheckpoint = null;
    }

    if (
      existingCheckpoint?.files.some(
        (f) => path.resolve(f.targetPath).toLowerCase() === resolvedTarget.toLowerCase()
      )
    ) {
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
    } catch {
      existedBefore = false;
      previousContent = null;
    }

    const updated: WorkspaceCheckpoint = existingCheckpoint ?? {
      id: checkpointId,
      cwd: path.resolve(cwd),
      createdAt: new Date().toISOString(),
      label: label?.trim() || "Auto snapshot before file modification",
      files: [],
    };

    updated.files.push({
      targetPath: resolvedTarget,
      existedBefore,
      previousContent,
    });

    await writeFileAtomic(cpFile, JSON.stringify(updated, null, 2));
    await pruneOldCheckpoints(dir);
    return { recorded: true };
  });
}

/**
 * Lists up to the latest 15 checkpoints for a given workspace cwd, newest first.
 */
export async function listWorkspaceCheckpoints(
  cwd: string,
  baseDataDir?: string
): Promise<CheckpointSummary[]> {
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const parsed: WorkspaceCheckpoint[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const raw = await fs.readFile(path.join(dir, entry.name), "utf8");
        const cp = JSON.parse(raw) as WorkspaceCheckpoint;
        if (cp?.id && Array.isArray(cp.files) && cp.files.length > 0) {
          parsed.push(cp);
        }
      } catch {
        // skip corrupted snapshot
      }
    }

    parsed.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return parsed.slice(0, MAX_CHECKPOINTS_PER_WORKSPACE).map((cp) => ({
      id: cp.id,
      createdAt: cp.createdAt,
      label: cp.label,
      fileCount: cp.files.length,
      files: cp.files.map((f) => f.targetPath),
    }));
  } catch {
    return [];
  }
}

/**
 * Rolls back workspace files to a specified checkpoint (or the most recent checkpoint if omitted).
 */
export async function rollbackToCheckpoint(options: {
  cwd: string;
  checkpointId?: string;
  baseDataDir?: string;
}): Promise<RollbackResult> {
  const { cwd, checkpointId, baseDataDir } = options;
  const dir = getWorkspaceCheckpointDir(cwd, baseDataDir);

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

  const restored: string[] = [];
  const deleted: string[] = [];
  const skipped: string[] = [];

  for (const rawEntry of checkpoint.files) {
    if (
      !rawEntry ||
      typeof rawEntry !== "object" ||
      typeof rawEntry.targetPath !== "string" ||
      typeof rawEntry.existedBefore !== "boolean"
    ) {
      continue;
    }
    const target = path.resolve(rawEntry.targetPath);
    if (!isPathWithinWorkspace(target, cwd)) {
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
    checkpointId: checkpoint.id,
    restored,
    deleted,
    skipped,
  };
}
