import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

export class AtomicWriteConflictError extends Error {
  readonly code = "ATOMIC_WRITE_CONFLICT";
  readonly reason: string;

  constructor(reason: string) {
    super(`Atomic replace aborted due to concurrent change: ${reason}`);
    this.name = "AtomicWriteConflictError";
    this.reason = reason;
  }
}

export interface ExpectedFileBase {
  existed: boolean;
  hash: string | null;
}

export interface AtomicWriteSyncOptions {
  expectedBase?: ExpectedFileBase;
}

export interface AtomicWriteOptions {
  /**
   * Verified immediately before each publish attempt (including Windows transient lock retries).
   * Returning `{ ok: false, reason }` aborts replacement and cleans up the temp file without touching targetPath.
   */
  verifyBeforeReplace?: () => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** When true, publishes using kernel-atomic exclusive create (hardlink / wx) so an emerging file is never overwritten. */
  exclusiveCreate?: boolean;
}

function buildTempPath(targetPath: string): string {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  return path.join(dir, `.${base}.bitter-tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
}

function sha256HexSync(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function isLinkUnsupported(code: string | undefined): boolean {
  return code === "EPERM" || code === "EXDEV" || code === "ENOTSUP" || code === "ENOSYS" || code === "EINVAL";
}

function verifyExpectedExistingSync(targetPath: string, expectedHash: string | null): void {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new AtomicWriteConflictError("target_deleted_concurrently");
    }
    throw err;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new AtomicWriteConflictError("target_type_changed_concurrently");
  }
  const current = fs.readFileSync(targetPath);
  if (sha256HexSync(current) !== expectedHash) {
    throw new AtomicWriteConflictError("target_changed_concurrently");
  }
}

function publishExclusiveCreateSync(tmpPath: string, targetPath: string, buf: Buffer): void {
  try {
    fs.lstatSync(targetPath);
    throw new AtomicWriteConflictError("target_created_concurrently");
  } catch (err) {
    if (err instanceof AtomicWriteConflictError) throw err;
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") throw err;
  }
  try {
    fs.linkSync(tmpPath, targetPath);
    try { fs.unlinkSync(tmpPath); } catch { /* ignore temp unlink error */ }
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") throw new AtomicWriteConflictError("target_created_concurrently");
    if (!isLinkUnsupported(code)) throw err;
  }
  let destFd: number | null = null;
  try {
    destFd = fs.openSync(targetPath, "wx", 0o644);
    fs.writeFileSync(destFd, buf);
    try { fs.fsyncSync(destFd); } catch { /* best effort */ }
    fs.closeSync(destFd);
    destFd = null;
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  } catch (err) {
    if (destFd !== null) {
      try { fs.closeSync(destFd); } catch { /* ignore */ }
    }
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
      throw new AtomicWriteConflictError("target_created_concurrently");
    }
    throw err;
  }
}

/**
 * Atomically replaces or exclusively creates targetPath using a temporary file in the same directory.
 * Never truncates targetPath in place if publish fails (e.g., locked file, conflict, or EXDEV).
 */
export function writeFileAtomicSync(
  targetPath: string,
  data: string | Buffer,
  options?: AtomicWriteSyncOptions
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = buildTempPath(targetPath);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o600);
    fs.writeFileSync(fd, buf);
    try {
      fs.fsyncSync(fd);
    } catch {
      // Best-effort fsync for filesystems that do not support it
    }
    fs.closeSync(fd);
    fd = null;

    if (options?.expectedBase) {
      if (!options.expectedBase.existed) {
        publishExclusiveCreateSync(tmpPath, targetPath, buf);
        return;
      }
      verifyExpectedExistingSync(targetPath, options.expectedBase.hash);
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore close error */ }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup error
    }
    throw err;
  }
}

async function publishExclusiveCreateAsync(tmpPath: string, targetPath: string, buf: Buffer): Promise<void> {
  try {
    await fsp.link(tmpPath, targetPath);
    await fsp.unlink(tmpPath).catch(() => {});
    return;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") throw new AtomicWriteConflictError("target_created_concurrently");
    if (!isLinkUnsupported(code)) throw err;
  }
  let handle: fsp.FileHandle | null = null;
  try {
    handle = await fsp.open(targetPath, "wx", 0o644);
    await handle.writeFile(buf);
    try { await handle.sync(); } catch { /* best effort */ }
    await handle.close();
    handle = null;
    await fsp.unlink(tmpPath).catch(() => {});
  } catch (err) {
    if (handle) await handle.close().catch(() => {});
    if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
      throw new AtomicWriteConflictError("target_created_concurrently");
    }
    throw err;
  }
}

/**
 * Async atomic file replacement using a temp file in the destination directory.
 * Verifies target preconditions immediately before every publish attempt (including retries)
 * and throws without touching targetPath on conflict or failure.
 */
export async function writeFileAtomicBuffer(
  targetPath: string,
  data: string | Buffer,
  options?: AtomicWriteOptions
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = buildTempPath(targetPath);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  const handle = await fsp.open(tmpPath, "wx", 0o600);
  try {
    await handle.writeFile(buf);
    try {
      await handle.sync();
    } catch {
      // Best-effort fsync
    }
  } catch (err) {
    await handle.close().catch(() => {});
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
  await handle.close();

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (options?.verifyBeforeReplace) {
      const check = await options.verifyBeforeReplace();
      if (!check.ok) {
        await fsp.unlink(tmpPath).catch(() => {});
        throw new AtomicWriteConflictError(check.reason);
      }
    }
    try {
      if (options?.exclusiveCreate) {
        await publishExclusiveCreateAsync(tmpPath, targetPath, buf);
      } else {
        await fsp.rename(tmpPath, targetPath);
      }
      return;
    } catch (err) {
      lastErr = err;
      if (err instanceof AtomicWriteConflictError) break;
      const code = (err as NodeJS.ErrnoException)?.code;
      if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < 2) {
        await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  await fsp.unlink(tmpPath).catch(() => {});
  throw lastErr;
}
