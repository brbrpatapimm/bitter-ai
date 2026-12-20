import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const { syncCodeGraph } = await import(pathToFileURL(path.join(root, "lib/code-graph/indexer.ts")).href);
const { closeCodeGraphDb } = await import(pathToFileURL(path.join(root, "lib/code-graph/db.ts")).href);
const { releaseWorkspaceRuntimeResources } = await import(
  pathToFileURL(path.join(root, "lib/runtime-hygiene.ts")).href
);

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function safeGitHead() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const coldTrials = [];
const warmTrials = [];
let repoStats = null;

for (let i = 0; i < 5; i++) {
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-s09-cold-"));
  try {
    const t0 = performance.now();
    repoStats = syncCodeGraph(root, { force: true, baseDataDir: tmpData });
    coldTrials.push(Math.round(performance.now() - t0));

    const t1 = performance.now();
    syncCodeGraph(root, { force: true, baseDataDir: tmpData });
    warmTrials.push(Math.round(performance.now() - t1));
  } finally {
    closeCodeGraphDb(root, tmpData);
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
}

// 100k LOC synthetic repo benchmark + cancellation test
const synRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-s09-100k-"));
const synData = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-s09-100k-db-"));
let synStats = null;
let synFullMs = 0;
let synAbortMs = 0;
let synAbortedFlag = false;
let releaseReport = null;

try {
  for (let f = 0; f < 250; f++) {
    const lines = [];
    for (let k = 0; k < 50; k++) {
      lines.push(`export function fn_${f}_${k}(a: number, b: number): number {`);
      lines.push(`  const x = a + b + ${k};`);
      lines.push("  const y = x * 2;");
      lines.push("  const z = y - a;");
      lines.push(`  if (z > 100) { return z + helper(${f}); }`);
      lines.push("  return z + y;");
      lines.push("}");
      lines.push("");
    }
    fs.writeFileSync(path.join(synRoot, `mod_${f}.ts`), lines.join("\n"), "utf8");
  }

  const ac = new AbortController();
  ac.abort();
  const tAbort0 = performance.now();
  const abortedRes = syncCodeGraph(synRoot, { force: true, baseDataDir: synData, signal: ac.signal });
  synAbortMs = Math.round((performance.now() - tAbort0) * 100) / 100;
  synAbortedFlag = Boolean(abortedRes.aborted && !abortedRes.ok);

  const tFull0 = performance.now();
  synStats = syncCodeGraph(synRoot, { force: true, baseDataDir: synData });
  synFullMs = Math.round(performance.now() - tFull0);

  releaseReport = releaseWorkspaceRuntimeResources(synRoot, synData);
} finally {
  closeCodeGraphDb(synRoot, synData);
  fs.rmSync(synRoot, { recursive: true, force: true });
  fs.rmSync(synData, { recursive: true, force: true });
}

const mem = process.memoryUsage();
console.log(
  JSON.stringify(
    {
      commit: safeGitHead(),
      recordedAtUtc: new Date().toISOString(),
      mode: "local deterministic profiling (no external model calls, no installed NSIS .exe, no 8h soak)",
      machine: {
        cpu: os.cpus()[0]?.model?.trim() || "unknown",
        logicalCores: os.cpus().length,
        totalRamGb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
        platform: `${os.platform()} ${os.release()}`,
        node: process.version,
      },
      realRepoIndexing: {
        totalFiles: repoStats?.totalFiles ?? 0,
        totalSymbols: repoStats?.totalSymbols ?? 0,
        coldMs: {
          trials: coldTrials,
          median: median(coldTrials),
          min: Math.min(...coldTrials),
          max: Math.max(...coldTrials),
        },
        warmMs: {
          trials: warmTrials,
          median: median(warmTrials),
          min: Math.min(...warmTrials),
          max: Math.max(...warmTrials),
        },
      },
      synthetic100kLoc: {
        totalFiles: synStats?.totalFiles ?? 0,
        totalSymbols: synStats?.totalSymbols ?? 0,
        fullIndexMs: synFullMs,
        cancelAbortedCleanly: synAbortedFlag,
        cancelLatencyMs: synAbortMs,
      },
      workspaceRelease: {
        released: releaseReport?.released ?? false,
        beforeRssMb: releaseReport?.before.rssMb ?? 0,
        afterRssMb: releaseReport?.after.rssMb ?? 0,
        activeTsLspAfter: releaseReport?.after.activeTsLsp ?? 0,
        activeStdioLspAfter: releaseReport?.after.activeStdioLsp ?? 0,
      },
      processMemoryMb: {
        rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      },
    },
    null,
    2
  )
);
