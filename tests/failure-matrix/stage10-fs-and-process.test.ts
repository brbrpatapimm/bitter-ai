import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completeFileCheckpointSnapshot,
  ensureTurnCheckpoint,
  previewConversationRollback,
  recordFileCheckpointSnapshot,
  rollbackConversationCheckpoints,
} from "@/lib/checkpoints";
import { closeCodeGraphDb } from "@/lib/code-graph/db";
import { syncCodeGraph } from "@/lib/code-graph/indexer";
import {
  AtomicWriteConflictError,
  writeFileAtomicBuffer,
  writeFileAtomicSync,
} from "@/lib/local-fs/atomic-write";
import {
  executeLocalShellCommand,
  shutdownWarmPowerShellWorkerAsync,
} from "@/lib/local-fs/shell-command";
import { removeOwnedTempDirBounded } from "@/lib/testing/temp-cleanup";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

afterEach(async () => {
  vi.restoreAllMocks();
  await shutdownWarmPowerShellWorkerAsync();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    closeCodeGraphDb(dir);
    removeOwnedTempDirBounded(dir, { maxAttempts: 8, retryDelayMs: 80 });
  }
});

describe("Stage 10 Failure Matrix — Filesystem, Concurrency, Process Stop & Unicode", () => {
  it("T01: rejects stale agent write when user edits file concurrently and keeps user edit intact", () => {
    const root = makeTempDir("bitter-t01-");
    const target = path.join(root, "app.ts");
    const initial = "export const v = 1;\n";
    const userEdit = "export const v = 2; // manual user edit\n";
    fs.writeFileSync(target, initial, "utf8");
    const expectedBase = { existed: true, hash: sha256(initial) };

    // User edits file while agent is preparing its write
    fs.writeFileSync(target, userEdit, "utf8");

    expect(() =>
      writeFileAtomicSync(target, "export const v = 99;\n", { expectedBase })
    ).toThrow(AtomicWriteConflictError);
    expect(fs.readFileSync(target, "utf8")).toBe(userEdit);
  });

  it("T03: detects conflict when two agents target the same file without silent overwrite", async () => {
    const root = makeTempDir("bitter-t03-");
    const target = path.join(root, "shared.ts");
    const initial = "export const owner = 'initial';\n";
    fs.writeFileSync(target, initial, "utf8");
    const sharedBase = { existed: true, hash: sha256(initial) };

    // Agent 1 succeeds with sharedBase
    writeFileAtomicSync(target, "export const owner = 'agent-1';\n", {
      expectedBase: sharedBase,
    });
    expect(fs.readFileSync(target, "utf8")).toBe("export const owner = 'agent-1';\n");

    // Agent 2 tries to publish using the stale sharedBase -> conflict error, Agent 1's edit preserved
    await expect(
      writeFileAtomicBuffer(target, "export const owner = 'agent-2';\n", {
        verifyBeforeReplace: async () => {
          const currentHash = sha256(fs.readFileSync(target, "utf8"));
          return currentHash === sharedBase.hash
            ? { ok: true as const }
            : { ok: false as const, reason: "concurrent_agent_edit" };
        },
      })
    ).rejects.toThrow(AtomicWriteConflictError);
    expect(fs.readFileSync(target, "utf8")).toBe("export const owner = 'agent-1';\n");
  });

  it("T05: keeps original file intact and leaves no stray temp files when atomic publish fails (ENOSPC/EBUSY)", () => {
    const root = makeTempDir("bitter-t05-");
    const target = path.join(root, "critical.json");
    const original = '{"safe":true}\n';
    fs.writeFileSync(target, original, "utf8");

    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation(() => {
      const err = new Error("ENOSPC: no space left on device") as NodeJS.ErrnoException;
      err.code = "ENOSPC";
      throw err;
    });

    expect(() => writeFileAtomicSync(target, '{"safe":false}\n')).toThrow(/ENOSPC/);
    renameSpy.mockRestore();

    // Original file is completely untouched and temp file was cleaned up
    expect(fs.readFileSync(target, "utf8")).toBe(original);
    const remaining = fs.readdirSync(root);
    expect(remaining).toEqual(["critical.json"]);
  });

  it("T10: terminates active child shell command promptly when AbortSignal (Stop) fires", async () => {
    const cwd = makeTempDir("bitter-t10-");
    const ac = new AbortController();
    const abortTimer = setTimeout(() => ac.abort(), 350);

    try {
      const started = Date.now();
      const cmd = `node -e "setTimeout(() => console.log('SHOULD_NOT_FINISH'), 15000)"`;
      const res = await executeLocalShellCommand(cmd, cwd, {
        timeoutMs: 15_000,
        signal: ac.signal,
      });
      const elapsed = Date.now() - started;

      expect(res.exitCode).not.toBe(0);
      expect(res.output).not.toContain("SHOULD_NOT_FINISH");
      expect(elapsed).toBeLessThan(8_000);
    } finally {
      clearTimeout(abortTimer);
    }
  }, 15_000);

  it("T12: cancels 100k LOC synthetic repo indexing cleanly and indexes accurately without abort", () => {
    const repoDir = makeTempDir("bitter-t12-100k-");
    const dataDir = makeTempDir("bitter-t12-db-");

    // 250 files x 400 lines = 100,000 LOC
    for (let f = 0; f < 250; f++) {
      const lines: string[] = [];
      for (let k = 0; k < 50; k++) {
        lines.push(`export function fn_${f}_${k}(a: number, b: number): number {`);
        lines.push(`  const x = a + b + ${k};`);
        lines.push("  const y = x * 2;");
        lines.push("  const z = y - a;");
        lines.push(`  if (z > 100) { return z + helper_${f}(); }`);
        lines.push("  return z + y;");
        lines.push("}");
        lines.push("");
      }
      fs.writeFileSync(path.join(repoDir, `mod_${f}.ts`), lines.join("\n"), "utf8");
    }

    const ac = new AbortController();
    ac.abort();
    const cancelled = syncCodeGraph(repoDir, {
      force: true,
      baseDataDir: dataDir,
      signal: ac.signal,
    });
    expect(cancelled.ok).toBe(false);
    expect(cancelled.aborted).toBe(true);
    expect(cancelled.indexedNow).toBe(0);

    const completed = syncCodeGraph(repoDir, { force: true, baseDataDir: dataDir });
    expect(completed.ok).toBe(true);
    expect(completed.totalFiles).toBe(250);
    expect(completed.totalSymbols).toBe(12_500);
    expect(completed.durationMs).toBeGreaterThanOrEqual(0);

    closeCodeGraphDb(repoDir, dataDir);
  }, 30_000);

  it("T14: handles spaces, Unicode, and nested subfolders across write, checkpoint, Undo, and code-graph", async () => {
    const baseRoot = makeTempDir("bitter-t14-");
    const cwd = path.join(baseRoot, "projek uji — 日本語 workspace");
    const dataDir = path.join(baseRoot, "state dir");
    const nestedFile = path.join(cwd, "sub folder", "catatan テスト.ts");
    fs.mkdirSync(path.dirname(nestedFile), { recursive: true });

    const beforeText = "export const salam = 'halo dunia';\n";
    const afterText = "export const salam = 'diubah agen';\n";
    fs.writeFileSync(nestedFile, beforeText, "utf8");

    const owner = { conversationId: "conv-t14", userMessageId: "msg-t14" };
    const cp = { cwd, baseDataDir: dataDir, checkpointId: "cp-t14", owner };

    await ensureTurnCheckpoint(cp);
    const snap = await recordFileCheckpointSnapshot({ ...cp, targetPath: nestedFile });
    expect(snap.recorded).toBe(true);

    writeFileAtomicSync(nestedFile, afterText, {
      expectedBase: { existed: true, hash: sha256(beforeText) },
    });
    await completeFileCheckpointSnapshot({
      ...cp,
      targetPath: nestedFile,
      expectedAfterHash: sha256(afterText),
    });

    // Code graph indexes Unicode + spaced nested file accurately
    const indexed = syncCodeGraph(cwd, { force: true, baseDataDir: dataDir });
    expect(indexed.ok).toBe(true);
    expect(indexed.totalFiles).toBe(1);
    expect(indexed.totalSymbols).toBe(1);
    closeCodeGraphDb(cwd, dataDir);

    // Undo restores exact original bytes on Unicode + spaced nested path
    const rollbackScope = {
      cwd,
      baseDataDir: dataDir,
      conversationId: owner.conversationId,
      removedMessageIds: new Set([owner.userMessageId]),
      keptMessageIds: new Set<string>(),
    };
    const preview = await previewConversationRollback(rollbackScope);
    expect(preview.summary.restore).toBe(1);
    const rolled = await rollbackConversationCheckpoints({
      ...rollbackScope,
      previewHashes: preview.previewHashes,
      previewScope: preview.previewScope,
    });
    expect(rolled.restoredFiles).toHaveLength(1);
    expect(fs.readFileSync(nestedFile, "utf8")).toBe(beforeText);
  });
});
