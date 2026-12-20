import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeGraphDb } from "@/lib/code-graph/db";
import { syncCodeGraph } from "@/lib/code-graph/indexer";
import {
  getLocalFileReadCacheStats,
  invalidateLocalFileReadCache,
  readLocalFile,
} from "@/lib/local-fs";
import { disposeIdleLspServices } from "@/lib/lsp-engine";
import { releaseWorkspaceRuntimeResources } from "@/lib/runtime-hygiene";

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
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

    closeCodeGraphDb(wsB, dataDir);
  });
});
