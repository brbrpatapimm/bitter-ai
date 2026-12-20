import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeGraphDb } from "@/lib/code-graph/db";
import { reindexFileInCodeGraph, syncCodeGraph } from "@/lib/code-graph/indexer";
import { findSymbolCallers } from "@/lib/code-graph/queries";
import {
  getLocalFileReadCacheStats,
  invalidateLocalFileReadCache,
  readLocalFile,
} from "@/lib/local-fs";
import { disposeIdleLspServices } from "@/lib/lsp-engine";
import {
  isIdleRuntimeSweeperActive,
  releaseWorkspaceRuntimeResources,
  startIdleRuntimeSweeper,
  stopIdleRuntimeSweeper,
  trimIdleRuntimeMemory,
} from "@/lib/runtime-hygiene";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  stopIdleRuntimeSweeper();
  invalidateLocalFileReadCache();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    closeCodeGraphDb(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Stage 09 — Cancellable Indexing & Workspace-Scoped Resource Disposal", () => {
  it("cancels syncCodeGraph cleanly via AbortSignal without leaving partial DB corruption", () => {
    const repoDir = makeTempDir("bitter-s09-repo-");
    const dataDir = makeTempDir("bitter-s09-data-");
    for (let i = 0; i < 12; i++) {
      fs.writeFileSync(
        path.join(repoDir, `file_${i}.ts`),
        `export function fn${i}(x: number) { return x + ${i}; }\n`,
        "utf8"
      );
    }

    // Pre-aborted signal returns aborted cleanly in <5ms
    const ac = new AbortController();
    ac.abort();
    const aborted = syncCodeGraph(repoDir, {
      force: true,
      baseDataDir: dataDir,
      signal: ac.signal,
    });
    expect(aborted.ok).toBe(false);
    expect(aborted.aborted).toBe(true);
    expect(aborted.indexedNow).toBe(0);

    // Subsequent non-aborted sync indexes all 12 files cleanly
    const full = syncCodeGraph(repoDir, { force: true, baseDataDir: dataDir });
    expect(full.ok).toBe(true);
    expect(full.aborted).toBeUndefined();
    expect(full.totalFiles).toBe(12);
    expect(full.totalSymbols).toBe(12);

    closeCodeGraphDb(repoDir, dataDir);
  });

  it("releases read cache and SQLite handles only for the closed workspace without touching another active workspace", () => {
    const wsA = makeTempDir("bitter-s09-wsa-");
    const wsB = makeTempDir("bitter-s09-wsb-");
    const dataDir = makeTempDir("bitter-s09-rel-data-");

    fs.writeFileSync(path.join(wsA, "a.ts"), "export const A = 1;\n", "utf8");
    fs.writeFileSync(path.join(wsB, "b.ts"), "export const B = 2;\n", "utf8");

    expect(readLocalFile("a.ts", wsA).content).toContain("A = 1");
    expect(readLocalFile("b.ts", wsB).content).toContain("B = 2");
    expect(getLocalFileReadCacheStats().files).toBe(2);

    const indexedA = syncCodeGraph(wsA, { force: true, baseDataDir: dataDir });
    const indexedB = syncCodeGraph(wsB, { force: true, baseDataDir: dataDir });
    expect(indexedA.ok && indexedB.ok).toBe(true);

    // Release ONLY wsA
    const releaseA = releaseWorkspaceRuntimeResources(wsA, dataDir);
    expect(releaseA.released).toBe(true);
    expect(releaseA.freedReadCacheFiles).toBe(1);
    // wsB's cached file remains intact!
    expect(getLocalFileReadCacheStats().files).toBe(1);

    // Idle LSP eviction returns clean counts including remainingStdio
    const idleLsp = disposeIdleLspServices(60_000);
    expect(idleLsp.remainingTs).toBeGreaterThanOrEqual(0);
    expect(idleLsp.remainingStdio).toBeGreaterThanOrEqual(0);

    // Non-aggressive trim shrinks open SQLite handles without closing wsB
    const trimmed = trimIdleRuntimeMemory(false);
    expect(trimmed.shrunkSqliteHandles).toBeGreaterThanOrEqual(1);

    closeCodeGraphDb(wsB, dataDir);
  });

  it("rebuilds FTS5 cleanly on bulk index (>=50 files), preserves incremental triggers, and manages idle sweeper idempotently", () => {
    const repoDir = makeTempDir("bitter-s09-bulk-");
    const dataDir = makeTempDir("bitter-s09-bulk-data-");
    for (let i = 0; i < 55; i++) {
      fs.writeFileSync(
        path.join(repoDir, `mod_${i}.ts`),
        `export function bulkTarget_${i}() { return ${i}; }\nexport function caller_${i}() { return bulkTarget_${i}(); }\n`,
        "utf8"
      );
    }

    const bulk = syncCodeGraph(repoDir, { force: true, baseDataDir: dataDir });
    expect(bulk.ok).toBe(true);
    expect(bulk.totalFiles).toBe(55);
    expect(bulk.totalSymbols).toBe(110);

    // Incremental single-file reindex still works via recreated triggers
    fs.writeFileSync(
      path.join(repoDir, "mod_0.ts"),
      `export function updatedBulkFn() { return 999; }\nexport function caller_0() { return updatedBulkFn(); }\n`,
      "utf8"
    );
    expect(reindexFileInCodeGraph(repoDir, "mod_0.ts", dataDir)).toBe(true);
    const callers = findSymbolCallers(repoDir, "updatedBulkFn", { baseDataDir: dataDir });
    expect(callers.ok).toBe(true);
    expect(callers.callers.length).toBeGreaterThanOrEqual(1);

    // Idle runtime sweeper is idempotent and stops cleanly
    expect(isIdleRuntimeSweeperActive()).toBe(false);
    expect(startIdleRuntimeSweeper({ intervalMs: 60_000 })).toBe(true);
    expect(isIdleRuntimeSweeperActive()).toBe(true);
    expect(startIdleRuntimeSweeper({ intervalMs: 60_000 })).toBe(false);
    expect(stopIdleRuntimeSweeper()).toBe(true);
    expect(isIdleRuntimeSweeperActive()).toBe(false);

    closeCodeGraphDb(repoDir, dataDir);
  });
});
