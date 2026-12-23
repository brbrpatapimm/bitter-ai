import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeCodeGraphDb } from "@/lib/code-graph/db";
import { syncCodeGraph } from "@/lib/code-graph/indexer";
import { disposeAllCdpPoolSessions, getCdpPool } from "@/lib/browser/pool";
import {
  captureMachineProfile,
  computePercentile,
  getSharedResourceScheduler,
  resetSharedResourceSchedulerForTests,
} from "@/lib/perf/resource-budgets";
import { getBackgroundResourceSnapshot } from "@/lib/background-jobs";

describe("Card 76 · Unified ResourceBudgetScheduler runtime wiring, fairness & readiness failure recovery (N76A–N76C / Q05, Q06)", () => {
  let tmpRoot: string;

  beforeEach(() => {
    disposeAllCdpPoolSessions();
    resetSharedResourceSchedulerForTests({
      maxConcurrent: 2,
      maxConcurrentPerWorkspace: 1,
      maxQueuedPerWorkspace: 2,
      maxGlobalQueued: 6,
    });
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n76-"));
  });

  afterEach(() => {
    resetSharedResourceSchedulerForTests();
    closeCodeGraphDb();
    disposeAllCdpPoolSessions();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("N76A (deterministic): Single-release slotToken contract & real code-graph DB handle tracking return strictly to idle baseline across 2 workspaces", async () => {
    const profile = captureMachineProfile();
    expect(profile.cpuCores).toBeGreaterThan(0);

    const wsA = path.join(tmpRoot, "ws-a");
    const wsB = path.join(tmpRoot, "ws-b");
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.writeFileSync(path.join(wsA, "index.ts"), "export const a = 1;\n", "utf8");
    fs.writeFileSync(path.join(wsB, "index.ts"), "export const b = 2;\n", "utf8");

    const scheduler = getSharedResourceScheduler();
    const disposeCounts = new Map<string, number>();

    for (let i = 1; i <= 6; i += 1) {
      const wsId = i % 2 === 0 ? "ws-b" : "ws-a";
      const wsPath = i % 2 === 0 ? wsB : wsA;
      const jobId = `n76a-job-${i}`;
      const handleId = `cg-db-${jobId}`;
      let done!: () => void;
      const finished = new Promise<void>((r) => { done = r; });

      const enq = scheduler.enqueue({
        jobId,
        workspaceId: wsId,
        workKind: "indexing",
        run: async (signal) => {
          scheduler.registerHandle(handleId);
          await syncCodeGraph(wsPath);
          if (!signal.aborted) {
            await new Promise((r) => setTimeout(r, 2));
          }
          done();
        },
        dispose: () => {
          disposeCounts.set(jobId, (disposeCounts.get(jobId) ?? 0) + 1);
          closeCodeGraphDb();
          scheduler.releaseHandle(handleId);
        },
      });
      expect(enq.accepted).toBe(true);
      if (enq.accepted) {
        expect(enq.item.slotToken).toContain(jobId);
      }

      if (i % 3 === 0) {
        // Race Stop with normal completion: dispose MUST still fire at most once!
        scheduler.stopJob(jobId);
      }
      await finished;
      await new Promise((r) => setTimeout(r, 5));
    }

    // Every single slot disposed exactly once
    for (let i = 1; i <= 6; i += 1) {
      expect(disposeCounts.get(`n76a-job-${i}`)).toBe(1);
    }

    const snap = getBackgroundResourceSnapshot();
    expect(snap.activeJobs).toBe(0);
    expect(snap.queuedJobs).toBe(0);
    expect(snap.trackedHandles).toBe(0);
    expect(snap.backpressureActive).toBe(false);
  });

  test("N76B: Workspace A flood triggers observable backpressure without starving Workspace B, delaying Stop, spawning extra slots, or touching unrelated external sessions", async () => {
    const scheduler = getSharedResourceScheduler();

    // Register an unrelated external CDP session that this run must NEVER close
    let externalClosed = false;
    const extTimer = setTimeout(() => undefined, 60_000);
    getCdpPool().set("external-user-browser", {
      idleTimer: extTimer,
      session: { forceClose: () => { externalClosed = true; }, isOpen: () => !externalClosed },
    });

    const releaseResolvers = new Map<string, () => void>();
    const makeBlockingJob = (jobId: string, workspaceId: string) =>
      scheduler.enqueue({
        jobId,
        workspaceId,
        workKind: "background_job",
        run: (signal) =>
          new Promise<void>((resolve) => {
            if (signal.aborted) return resolve();
            signal.addEventListener("abort", () => resolve(), { once: true });
            releaseResolvers.set(jobId, resolve);
          }),
      });

    // Flood Workspace A: 1 running + 2 queued = saturated; 4th MUST be rejected with workspace_quota_exceeded
    expect(makeBlockingJob("wsA-1", "ws-a").accepted).toBe(true);
    expect(makeBlockingJob("wsA-2", "ws-a").accepted).toBe(true);
    expect(makeBlockingJob("wsA-3", "ws-a").accepted).toBe(true);
    const floodRejected = makeBlockingJob("wsA-4-overflow", "ws-a");
    expect(floodRejected.accepted).toBe(false);
    if (!floodRejected.accepted) {
      expect(floodRejected.code).toBe("workspace_quota_exceeded");
    }

    // Workspace B still admits and runs immediately in the 2nd global slot (fairness!)
    let wsBStarted = false;
    const wsB = scheduler.enqueue({
      jobId: "wsB-priority",
      workspaceId: "ws-b",
      workKind: "background_job",
      run: async () => {
        wsBStarted = true;
        await new Promise((r) => setTimeout(r, 5));
      },
    });
    expect(wsB.accepted).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(wsBStarted).toBe(true);

    // Backpressure & per-workspace counts are observable via getBackgroundResourceSnapshot()
    const midSnap = getBackgroundResourceSnapshot();
    expect(midSnap.activeJobs).toBeLessThanOrEqual(2);
    expect(midSnap.backpressureActive).toBe(true);
    expect(midSnap.byWorkspace["ws-a"]).toEqual({ active: 1, queued: 2 });

    // High-priority Stop lane preempts flooded queue immediately
    const stopRes = scheduler.stopJob("wsA-1");
    expect(stopRes.stopped).toBe(true);
    expect(stopRes.stopLatencyMs).toBeLessThan(100);

    // Drain remaining run jobs cleanly
    scheduler.stopAll();
    await new Promise((r) => setTimeout(r, 15));

    // External browser session was NEVER touched
    expect(externalClosed).toBe(false);
    clearTimeout(extTimer);
    getCdpPool().delete("external-user-browser");

    const finalSnap = getBackgroundResourceSnapshot();
    expect(finalSnap.activeJobs).toBe(0);
    expect(finalSnap.queuedJobs).toBe(0);
  });

  test("N76C: Readiness failure before worker is ready + simulated worker restart leaves zero orphan handles, zero duplicate enqueue, and frees slot for next run", async () => {
    const scheduler = getSharedResourceScheduler();
    const handleId = "readiness-handle-1";

    const failed = scheduler.enqueue({
      jobId: "readiness-fail-1",
      workspaceId: "ws-recovery",
      workKind: "browser",
      run: async () => {
        scheduler.registerHandle(handleId);
        throw new Error("Simulated port conflict / readiness timeout before ready");
      },
      dispose: () => {
        scheduler.releaseHandle(handleId);
      },
    });
    expect(failed.accepted).toBe(true);

    // Duplicate enqueue of same jobId is blocked
    const dup = scheduler.enqueue({
      jobId: "readiness-fail-1",
      workspaceId: "ws-recovery",
      workKind: "browser",
      run: async () => undefined,
    });
    expect(dup.accepted).toBe(false);
    if (!dup.accepted) expect(dup.code).toBe("duplicate_job");

    await new Promise((r) => setTimeout(r, 20));
    expect(scheduler.getItem("readiness-fail-1")?.status).toBe("failed");
    expect(scheduler.getItem("readiness-fail-1")?.released).toBe(true);
    expect(scheduler.snapshot().activeJobs).toBe(0);
    expect(scheduler.snapshot().trackedHandles).toBe(0);

    // Restart worker (new jobId) immediately acquires the freed slot and succeeds
    let nextCompleted = false;
    const nextRun = scheduler.enqueue({
      jobId: "readiness-retry-2",
      workspaceId: "ws-recovery",
      workKind: "browser",
      run: async () => {
        nextCompleted = true;
      },
    });
    expect(nextRun.accepted).toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(nextCompleted).toBe(true);
    expect(scheduler.getItem("readiness-retry-2")?.status).toBe("completed");
    expect(computePercentile([1, 2, 3, 4, 5], 0.95)).toBe(5);
  });
});
