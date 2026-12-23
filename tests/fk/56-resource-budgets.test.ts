import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeCodeGraphDb } from "@/lib/code-graph/db";
import { syncCodeGraph } from "@/lib/code-graph/indexer";
import { disposeAllCdpPoolSessions, disposeCdpPoolSession, getCdpPool } from "@/lib/browser/pool";
import {
  captureMachineProfile,
  computePercentile,
  detectMedianRegression,
  ResourceBudgetScheduler,
  type CycleTimingSample,
} from "@/lib/perf/resource-budgets";

describe("Card 56 · Resource budgets, 20-cycle leak check, fairness & Stop responsiveness (FK56A–FK56C)", () => {
  let tmpRoot: string;

  beforeEach(() => {
    disposeAllCdpPoolSessions();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk56-"));
  });

  afterEach(() => {
    disposeAllCdpPoolSessions();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function registerFakeCdpSession(key: string) {
    let closed = false;
    const idleTimer = setTimeout(() => {
      closed = true;
    }, 60_000);
    getCdpPool().set(key, {
      idleTimer,
      session: {
        forceClose: () => {
          closed = true;
        },
        isOpen: () => !closed,
      },
    });
  }

  test("FK56A: 20 create/run/cancel/dispose cycles return active jobs, browser contexts, and handles to idle baseline with raw samples & machine profile", async () => {
    const profile = captureMachineProfile();
    expect(profile.cpuCores).toBeGreaterThan(0);
    expect(profile.totalRamMb).toBeGreaterThan(0);
    expect(profile.nodeVersion).toMatch(/^v\d+/);

    const scheduler = new ResourceBudgetScheduler({ maxConcurrent: 2, maxConcurrentPerWorkspace: 1 });
    const baseline = scheduler.snapshot();
    expect(baseline.activeJobs).toBe(0);
    expect(baseline.cdpBrowserContexts).toBe(0);
    expect(baseline.trackedHandles).toBe(0);

    const samples: CycleTimingSample[] = [];
    for (let i = 1; i <= 20; i += 1) {
      const jobId = `cycle-job-${i}`;
      const cdpKey = `cdp-cycle-${i}`;
      const handleId = `db-handle-${i}`;
      let resolveRun!: () => void;
      const donePromise = new Promise<void>((r) => {
        resolveRun = r;
      });

      const enq = scheduler.enqueue({
        jobId,
        workspaceId: "ws-perf",
        run: async (signal) => {
          registerFakeCdpSession(cdpKey);
          scheduler.registerHandle(handleId);
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            signal.addEventListener("abort", () => resolve(), { once: true });
            setTimeout(resolve, 2);
          });
          resolveRun();
        },
        dispose: () => {
          disposeCdpPoolSession(cdpKey);
          scheduler.releaseHandle(handleId);
        },
      });
      expect(enq.accepted).toBe(true);

      let stopLatencyMs = 0;
      if (i % 2 === 0) {
        const stopped = scheduler.stopJob(jobId);
        stopLatencyMs = stopped.stopLatencyMs;
      }
      await donePromise;
      // Wait microtask tick for finally dispose
      await new Promise((r) => setTimeout(r, 2));

      const after = scheduler.snapshot();
      const item = scheduler.getItem(jobId)!;
      samples.push({
        cycle: i,
        phase: i === 1 ? "cold" : "warm",
        queueWaitMs: item.queueWaitMs,
        workMs: item.workMs,
        stopLatencyMs,
        rssBytes: after.rssBytes,
        heapUsedBytes: after.heapUsedBytes,
        activeJobsAfter: after.activeJobs,
        browserContextsAfter: after.cdpBrowserContexts,
        handlesAfter: after.trackedHandles,
      });
    }

    expect(samples).toHaveLength(20);
    const finalSnap = scheduler.snapshot();
    expect(finalSnap.activeJobs).toBe(baseline.activeJobs);
    expect(finalSnap.queuedJobs).toBe(0);
    expect(finalSnap.cdpBrowserContexts).toBe(baseline.cdpBrowserContexts);
    expect(finalSnap.trackedHandles).toBe(baseline.trackedHandles);

    // Verify percentile & regression detector work cleanly on raw series
    const p95Work = computePercentile(samples.map((s) => s.workMs), 0.95);
    expect(p95Work).toBeGreaterThanOrEqual(0);
    const regCheck = detectMedianRegression(10, [12, 13, 14], [12, 13, 15], 0.1);
    expect(regCheck.regressed).toBe(true);
  });

  test("FK56B: Full queue and huge Workspace A workload never block Stop or starve Workspace B", async () => {
    const scheduler = new ResourceBudgetScheduler({
      maxConcurrent: 2,
      maxConcurrentPerWorkspace: 1,
      maxQueuedPerWorkspace: 2,
      maxGlobalQueued: 4,
    });

    const startedOrder: string[] = [];
    const hangUntilAbort = (label: string) => async (signal: AbortSignal) => {
      startedOrder.push(label);
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    };

    // Workspace A submits 1 running + 2 queued (hits its per-workspace queue cap of 2)
    expect(scheduler.enqueue({ jobId: "a-1", workspaceId: "ws-A", run: hangUntilAbort("a-1") }).accepted).toBe(true);
    expect(scheduler.enqueue({ jobId: "a-2", workspaceId: "ws-A", run: hangUntilAbort("a-2") }).accepted).toBe(true);
    expect(scheduler.enqueue({ jobId: "a-3", workspaceId: "ws-A", run: hangUntilAbort("a-3") }).accepted).toBe(true);

    // 4th job from Workspace A is explicitly rejected by per-workspace quota
    const overflowA = scheduler.enqueue({ jobId: "a-4", workspaceId: "ws-A", run: hangUntilAbort("a-4") });
    expect(overflowA.accepted).toBe(false);
    if (!overflowA.accepted) expect(overflowA.code).toBe("workspace_quota_exceeded");

    // Workspace B submits a job -> gets the 2nd concurrent slot IMMEDIATELY despite Workspace A's queue!
    const b1 = scheduler.enqueue({ jobId: "b-1", workspaceId: "ws-B", run: hangUntilAbort("b-1") });
    expect(b1.accepted).toBe(true);
    expect(startedOrder).toEqual(["a-1", "b-1"]);

    // Stop remains immediate (< 100ms) even while queue & workers are saturated
    const stopRes = scheduler.stopAll();
    expect(stopRes.stoppedCount).toBe(4);
    expect(stopRes.stopLatencyMs).toBeLessThan(100);
    await new Promise((r) => setTimeout(r, 5));
    expect(scheduler.snapshot().activeJobs).toBe(0);
    expect(scheduler.snapshot().queuedJobs).toBe(0);
  });

  test("FK56C: Cancelling while indexing and browser pool are active leaves zero orphan contexts or duplicates after restart", async () => {
    const repoDir = path.join(tmpRoot, "repo-cancel");
    const dataDir = path.join(tmpRoot, "data-cancel");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    for (let i = 0; i < 8; i += 1) {
      fs.writeFileSync(path.join(repoDir, `f_${i}.ts`), `export const v${i} = ${i};\n`, "utf8");
    }

    const scheduler = new ResourceBudgetScheduler({ maxConcurrent: 2 });
    const ac = new AbortController();
    registerFakeCdpSession("active-browser-ctx");
    scheduler.registerHandle("code-graph-db");

    scheduler.enqueue({
      jobId: "idx-job",
      workspaceId: "ws-cancel",
      run: async (signal) => {
        signal.addEventListener("abort", () => ac.abort(), { once: true });
        await new Promise<void>((resolve) => {
          if (signal.aborted) return resolve();
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
      dispose: () => {
        ac.abort();
        disposeCdpPoolSession("active-browser-ctx");
        closeCodeGraphDb(repoDir, dataDir);
        scheduler.releaseHandle("code-graph-db");
      },
    });

    // Trigger Stop mid-flight
    const stopped = scheduler.stopJob("idx-job");
    expect(stopped.stopped).toBe(true);
    const abortedSync = syncCodeGraph(repoDir, { force: true, baseDataDir: dataDir, signal: ac.signal });
    expect(abortedSync.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 5));

    // Zero orphan browser contexts or handles after Stop
    expect(getCdpPool().size).toBe(0);
    expect(scheduler.snapshot().activeJobs).toBe(0);
    expect(scheduler.snapshot().trackedHandles).toBe(0);

    // Simulated worker restart cleanly indexes once with zero duplicate entries
    const cleanSync = syncCodeGraph(repoDir, { force: true, baseDataDir: dataDir });
    expect(cleanSync.ok).toBe(true);
    expect(cleanSync.totalFiles).toBe(8);
    closeCodeGraphDb(repoDir, dataDir);
  });
});
