import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

function buildTempPath(targetPath: string): string {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  return path.join(dir, `.${base}.bitter-tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`);
}

/**
 * Atomically replaces targetPath using a temporary file in the same directory.
 * Never truncates targetPath in place if rename fails (e.g., locked file or EXDEV).
 */
export function writeFileAtomicSync(targetPath: string, data: string | Buffer): void {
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
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup error
    }
    throw err;
  }
}

/**
 * Async atomic file replacement using a temp file in the destination directory.
 * Retries transient Windows rename locks briefly and throws without touching targetPath on failure.
 */
export async function writeFileAtomicBuffer(targetPath: string, data: string | Buffer): Promise<void> {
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
  } finally {
    await handle.close();
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await fsp.rename(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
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
