import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TRANSIENT_LOCK_CODES = new Set(["EPERM", "EBUSY", "ENOTEMPTY"]);

export interface BoundedTempCleanupOptions {
  allowedParentRoot?: string;
  maxAttempts?: number;
  retryDelayMs?: number;
  rmImpl?: (targetPath: string) => void;
  sleepImpl?: (ms: number) => void;
}

export interface BoundedTempCleanupResult {
  removed: boolean;
  attempts: number;
  lastErrno: string | null;
}

function syncSpinSleep(ms: number): void {
  if (ms <= 0) return;
  const arr = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(arr, 0, 0, ms);
}

/**
 * Removes a test-owned temporary directory with strict canonical parent validation
 * and bounded retries ONLY for transient OS lock release delays (EPERM/EBUSY/ENOTEMPTY).
 * Permanent locks STILL fail visibly after the retry bound and never mask earlier assertions.
 */
export function removeOwnedTempDirBounded(
  targetDir: string,
  options?: BoundedTempCleanupOptions
): BoundedTempCleanupResult {
  const allowedParent = path.resolve(options?.allowedParentRoot ?? os.tmpdir());
  const resolvedTarget = path.resolve(targetDir);
  const parentPrefix = allowedParent.endsWith(path.sep) ? allowedParent : `${allowedParent}${path.sep}`;

  if (
    resolvedTarget.toLowerCase() === allowedParent.toLowerCase() ||
    !resolvedTarget.toLowerCase().startsWith(parentPrefix.toLowerCase())
  ) {
    throw new Error(
      `Refusing temp cleanup outside allowed canonical parent root: target is not a strict child of allowed root.`
    );
  }

  const maxAttempts = Math.max(1, Math.min(12, Math.floor(options?.maxAttempts ?? 6)));
  const retryDelayMs = Math.max(0, Math.min(500, Math.floor(options?.retryDelayMs ?? 60)));
  const rmImpl =
    options?.rmImpl ??
    ((p: string) => fs.rmSync(p, { recursive: true, force: true }));
  const sleepImpl = options?.sleepImpl ?? syncSpinSleep;

  let lastErrno: string | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      rmImpl(resolvedTarget);
      return { removed: true, attempts: attempt, lastErrno };
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code ?? "")
          : "";
      lastErrno = code || "UNKNOWN";
      if (!TRANSIENT_LOCK_CODES.has(code) || attempt >= maxAttempts) {
        const enriched = err instanceof Error ? err : new Error(String(err));
        enriched.message = `Bounded temp cleanup failed after ${attempt}/${maxAttempts} attempt(s) (errno=${lastErrno}): ${enriched.message}`;
        throw enriched;
      }
      sleepImpl(retryDelayMs * attempt);
    }
  }

  return { removed: false, attempts: maxAttempts, lastErrno };
}
