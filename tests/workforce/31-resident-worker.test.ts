import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { resolveMissedRoutineSlots } from "@/lib/workforce/event-routines";
import {
  attachUiWindowWithoutInterruptingLiveJobs,
  claimNextResidentJobs,
  claimResidentDispatcherLease,
  completeResidentJobWithAck,
  enqueueResidentJob,
  fullExitResidentWorker,
  getResidentWorkerConfig,
  HONEST_SLEEP_NOTICE,
  listResidentQueueAndHistory,
  reconcileResidentJobsAfterCrash,
  recordResidentEffectIntent,
  setWindowClosedToTray,
  updateResidentWorkerConfig,
} from "@/lib/workforce/resident-worker";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 31 · Opt-in resident worker, 45-job queue, crash recovery & graceful full exit (WF31A–WF31C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-wf31-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("WF31A: Closing window with opt-in tray mode keeps 1 valid worker active; second UI does not mark leased running job interrupted", () => {
    // Default legacy mode is OFF
    const defCfg = getResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(defCfg.trayResidentEnabled).toBe(false);
    expect(defCfg.sleepNotice).toBe(HONEST_SLEEP_NOTICE);

    // Honest fallback when OS tray unavailable
    const noTray = updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayAvailable: false, trayResidentEnabled: true },
      baseDataDir: fx.dataDir,
    });
    expect(noTray.fallbackToStandardClose).toBe(true);
    expect(noTray.config.trayResidentEnabled).toBe(false);

    // Enable tray resident mode when tray is available
    updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayAvailable: true, trayResidentEnabled: true, maxConcurrency: 2 },
      baseDataDir: fx.dataDir,
    });

    // Worker 1 acquires atomic dispatcher lease; Worker 2 cannot steal live lease
    const l1 = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-1",
      leaseTtlMs: 30_000,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(l1.acquired).toBe(true);
    const l2 = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-2",
      leaseTtlMs: 30_000,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 1000,
      baseDataDir: fx.dataDir,
    });
    expect(l2.acquired).toBe(false);

    const job = enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Run short verification while minimized",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 1500,
      baseDataDir: fx.dataDir,
    });
    const claimed = claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-1",
      expectedGeneration: l1.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 2000,
      baseDataDir: fx.dataDir,
    });
    expect(claimed.claimed).toHaveLength(1);

    // Close UI window to tray -> worker stays alive
    const trayState = setWindowClosedToTray({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 2500,
      baseDataDir: fx.dataDir,
    });
    expect(trayState.keptAliveInTray).toBe(true);
    expect(trayState.runtimeState).toBe("ui_closed_worker_active");

    // Second UI window opens DB while Worker 1 lease is live -> MUST NOT mark running job interrupted!
    const ui2 = attachUiWindowWithoutInterruptingLiveJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 3000,
      baseDataDir: fx.dataDir,
    });
    expect(ui2.liveLeaseActive).toBe(true);
    expect(ui2.preservedRunningJobs).toBe(1);

    // Worker 1 completes the job once
    const done = completeResidentJobWithAck({
      jobId: job.jobId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-1",
      expectedGeneration: l1.lease.generation,
      summary: "Single verified completion",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 4000,
      baseDataDir: fx.dataDir,
    });
    expect(done).toBe(true);
    const lists = listResidentQueueAndHistory({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(lists.queue).toHaveLength(0);
    expect(lists.history).toHaveLength(1);
  });

  test("WF31B: 45 synthetic jobs with concurrency 2 drop zero queue records; Full Exit stops 2 running fixture child processes leaving zero orphan PIDs", async () => {
    updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayResidentEnabled: true, maxConcurrency: 2, historyRetentionLimit: 10 },
      baseDataDir: fx.dataDir,
    });
    const lease = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-45",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });

    // Enqueue 45 synthetic jobs (exceeds history cap 10, proves queue is NEVER truncated!)
    for (let i = 1; i <= 45; i++) {
      enqueueResidentJob({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        title: `Synthetic job #${i}`,
        effectKey: `eff-45-${i}`,
        nowMs: WORKFORCE_SIMULATED_NOW_MS + i,
        baseDataDir: fx.dataDir,
      });
    }

    const c1 = claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-45",
      expectedGeneration: lease.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    expect(c1.claimed).toHaveLength(2);
    expect(c1.activeCount).toBe(2);

    // Spawn 2 real short-lived fixture child processes to verify zero orphan PIDs after Full Exit
    const children = [0, 1].map(() =>
      spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
        windowsHide: true,
      })
    );
    const pids = children.map((c) => c.pid!).filter(Boolean);
    expect(pids).toHaveLength(2);

    const exitRes = fullExitResidentWorker({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-45",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 500,
      baseDataDir: fx.dataDir,
      onStopRunningJobs: () => {
        for (const ch of children) {
          try {
            ch.kill();
          } catch {
            // ignore
          }
        }
      },
    });
    expect(exitRes.stoppedRunningCount).toBe(2);
    expect(exitRes.preservedQueuedCount).toBe(43);
    expect(exitRes.leaseReleased).toBe(true);

    // Wait briefly for OS termination and assert ZERO fixture child processes remain alive
    await new Promise((r) => setTimeout(r, 150));
    for (const pid of pids) {
      let alive = true;
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    }

    // All 45 job records accounted for (2 cancelled + 43 queued = 45, zero dropped!)
    const lists = listResidentQueueAndHistory({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(lists.queue).toHaveLength(45);
  });

  test("WF31C: Crash after effect before ack reconciles proven receipt with zero duplicate effect, holds ambiguous state, and bounds post-sleep catch-up", () => {
    const l1 = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-crash-1",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });

    const jobProven = enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Effect completed before crash",
      effectKey: "eff-proven",
      baseDataDir: fx.dataDir,
    });
    const jobAmbiguous = enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Effect ambiguous after crash",
      effectKey: "eff-ambiguous",
      baseDataDir: fx.dataDir,
    });
    claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-crash-1",
      expectedGeneration: l1.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    recordResidentEffectIntent({
      jobId: jobProven.jobId,
      workerId: "worker-crash-1",
      expectedGeneration: l1.lease.generation,
      baseDataDir: fx.dataDir,
    });
    recordResidentEffectIntent({
      jobId: jobAmbiguous.jobId,
      workerId: "worker-crash-1",
      expectedGeneration: l1.lease.generation,
      baseDataDir: fx.dataDir,
    });

    // Simulate process crash & restart after lease expiry -> Worker 2 claims generation 2
    closeWorkforceDb(fx.dataDir);
    const l2 = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-crash-2",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 60_000,
      baseDataDir: fx.dataDir,
    });
    expect(l2.acquired).toBe(true);
    expect(l2.lease.generation).toBe(2);

    // Reconcile receipts: proven job completes WITHOUT re-running effect; ambiguous job held in `needs_recovery`!
    const rec = reconcileResidentJobsAfterCrash({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      verifyReceiptState: (j) => (j.effectKey === "eff-proven" ? "effect_proven" : "ambiguous"),
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 61_000,
      baseDataDir: fx.dataDir,
    });
    expect(rec.reconciledCompleted).toEqual([jobProven.jobId]);
    expect(rec.markedNeedsRecovery).toEqual([jobAmbiguous.jobId]);

    // Ambiguous job is NOT auto-claimed by next dispatch loop
    const nextClaim = claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-crash-2",
      expectedGeneration: 2,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 62_000,
      baseDataDir: fx.dataDir,
    });
    expect(nextClaim.claimed).toHaveLength(0);

    // Post-sleep bounded catch-up across 4 missed slots executes at most 1 slot
    const catchUp = resolveMissedRoutineSlots({
      missedCanonicalSlots: ["slot-1", "slot-2", "slot-3", "slot-4"],
      policy: "catch_up_one",
    });
    expect(catchUp).toEqual(["slot-4"]);
  });
});
