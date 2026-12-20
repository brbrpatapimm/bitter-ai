import "server-only";
import fs from "node:fs";
import path from "node:path";

/**
 * Tracks file modification timestamps between read_file and edit_file/write_file
 * to prevent overwriting files changed concurrently on disk.
 */
export class FileTimeTracker {
  private readMtimes = new Map<string, number>();

  private key(resolvedPath: string): string {
    return path.resolve(resolvedPath).toLowerCase();
  }

  recordRead(resolvedPath: string): void {
    try {
      if (fs.existsSync(resolvedPath)) {
        const st = fs.statSync(resolvedPath);
        if (st.isFile()) this.readMtimes.set(this.key(resolvedPath), st.mtimeMs);
      }
    } catch {
      // ignore stat failures
    }
  }

  recordWrite(resolvedPath: string): void {
    this.recordRead(resolvedPath);
  }

  hasRead(resolvedPath: string): boolean {
    return this.readMtimes.has(this.key(resolvedPath));
  }

  checkFreshness(resolvedPath: string): { fresh: boolean; reason?: string } {
    const prev = this.readMtimes.get(this.key(resolvedPath));
    if (prev === undefined) return { fresh: true };
    try {
      if (!fs.existsSync(resolvedPath)) {
        return {
          fresh: false,
          reason: `File "${resolvedPath}" was removed from disk after it was last read. Call read_file or list_files before editing.`,
        };
      }
      const st = fs.statSync(resolvedPath);
      if (Math.abs(st.mtimeMs - prev) > 50) {
        return {
          fresh: false,
          reason: `File "${resolvedPath}" was modified on disk since it was last read. Call read_file again before editing.`,
        };
      }
      return { fresh: true };
    } catch {
      return { fresh: true };
    }
  }
}
