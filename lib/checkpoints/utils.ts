import "server-only";

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { CheckpointFileEntry, DiskFileState } from "./types";

export const MISSING_FILE_SENTINEL = "__MISSING__";

export function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function hashExpectedContent(content: string | Buffer): string {
  return sha256Hex(Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8"));
}

export function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function pathKey(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function toRelativePath(targetPath: string, workspaceCwd: string): string {
  const rel = path.relative(path.resolve(workspaceCwd), path.resolve(targetPath));
  return rel ? rel.replace(/\\/g, "/") : path.basename(targetPath);
}

export function isValidCheckpointId(checkpointId: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(checkpointId);
}

export function isPathWithinWorkspace(targetPath: string, workspaceCwd: string): boolean {
  const root = path.resolve(workspaceCwd).toLowerCase();
  const target = path.resolve(targetPath).toLowerCase();
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return target === root || target.startsWith(prefix);
}

export async function isRealPathWithinWorkspace(
  targetPath: string,
  workspaceCwd: string
): Promise<boolean> {
  if (!isPathWithinWorkspace(targetPath, workspaceCwd)) return false;
  let realRoot: string;
  try {
    realRoot = await fs.realpath(workspaceCwd);
  } catch {
    return isPathWithinWorkspace(targetPath, workspaceCwd);
  }

  let cursor = path.resolve(targetPath);
  const trailing: string[] = [];
  for (;;) {
    try {
      const realCursor = await fs.realpath(cursor);
      const rebuilt = trailing.length > 0
        ? path.join(realCursor, ...trailing.reverse())
        : realCursor;
      return isPathWithinWorkspace(rebuilt, realRoot);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") return false;
      const parent = path.dirname(cursor);
      if (parent === cursor) return false;
      trailing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function mapWriteErrorReason(err: unknown): string {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === "ATOMIC_WRITE_CONFLICT") {
    return (err as { reason?: string }).reason ?? "changed_during_rollback";
  }
  if (code === "ENOSPC") return "disk_full";
  if (code === "EBUSY" || code === "ETXTBSY") return "file_locked";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "permission_denied";
  if (code === "EXDEV") return "cross_device_rename_failed";
  return err instanceof Error && err.message ? err.message : "write_failed";
}

export function isLegacyEntry(entry: CheckpointFileEntry): boolean {
  return entry.operationStatus === undefined;
}

export async function readDiskFileState(
  targetPath: string,
  options?: { maxBytes?: number; readContent?: boolean }
): Promise<DiskFileState> {
  const maxBytes = options?.maxBytes;
  const readContent = options?.readContent ?? true;
  try {
    const st = await fs.lstat(targetPath);
    if (st.isSymbolicLink()) {
      return { existed: true, isRegularFile: false, hash: null, sizeBytes: st.size, contentBuf: null, isBinary: false, error: "symlink_not_supported" };
    }
    if (!st.isFile()) {
      return { existed: true, isRegularFile: false, hash: null, sizeBytes: st.size, contentBuf: null, isBinary: false, error: "not_a_regular_file" };
    }
    if (typeof maxBytes === "number" && st.size > maxBytes) {
      return { existed: true, isRegularFile: true, hash: null, sizeBytes: st.size, contentBuf: null, isBinary: false, error: "file_too_large" };
    }
    const buf = await fs.readFile(targetPath);
    return {
      existed: true,
      isRegularFile: true,
      hash: sha256Hex(buf),
      sizeBytes: buf.length,
      contentBuf: readContent ? buf : null,
      isBinary: isBinaryBuffer(buf),
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { existed: false, isRegularFile: false, hash: null, sizeBytes: 0, contentBuf: null, isBinary: false };
    }
    const mapped = mapWriteErrorReason(err);
    return {
      existed: true,
      isRegularFile: false,
      hash: null,
      sizeBytes: 0,
      contentBuf: null,
      isBinary: false,
      error: mapped === "write_failed" ? "unreadable_file" : mapped,
    };
  }
}
