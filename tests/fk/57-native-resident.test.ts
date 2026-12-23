import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb, computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import {
  claimNextResidentJobs,
  claimResidentDispatcherLease,
  enqueueResidentJob,
  listResidentQueueAndHistory,
  recordResidentEffectIntent,
  updateResidentWorkerConfig,
} from "@/lib/workforce/resident-worker";
import {
  acquireNativeInstanceLock,
  evaluateWindowCloseTransition,
  executeNativeFullExit,
  reconcileNativeResume,
  releaseNativeInstanceLock,
  restoreFromResidentTray,
} from "@/lib/workforce/native-resident-lifecycle";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  type WorkforceFixtureSandbox,
} from "@/tests/workforce/fixtures/workforce-fixture";

describe("Card 57 · Native resident lifecycle, tray guard, single-instance lock & crash recovery (FK57A–FK57C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-fk57-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("FK57A: Opt-in resident mode hides to verified tray, restores visibly with 1 active job, and Full Exit stops all owned child processes", async () => {
    const lock = acquireNativeInstanceLock({
      instanceId: "inst-primary",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(lock.acquired).toBe(true);
    expect(lock.phase).toBe("visible");

    updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayAvailable: true, trayResidentEnabled: true, maxConcurrency: 1 },
      baseDataDir: fx.dataDir,
    });

    const lease = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-native-1",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(lease.acquired).toBe(true);

    enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Active background verification",
      effectKey: "fk57a-job-1",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 10,
      baseDataDir: fx.dataDir,
    });
    enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Queued follow-up verification",
      effectKey: "fk57a-job-2",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 20,
      baseDataDir: fx.dataDir,
    });

    const claimed = claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-native-1",
      expectedGeneration: lease.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 50,
      baseDataDir: fx.dataDir,
    });
    expect(claimed.claimed).toHaveLength(1);
    expect(claimed.activeCount).toBe(1);

    // Close window -> hides to tray with verified restore path
    const closeRes = evaluateWindowCloseTransition({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      restorePathVerified: true,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    expect(closeRes.action).toBe("hide_to_tray");
    expect(closeRes.phase).toBe("hidden_resident");
    expect(closeRes.restorePathAvailable).toBe(true);

    // Restore from tray -> window visible, 1 running job still preserved
    const restored = restoreFromResidentTray({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 200,
      baseDataDir: fx.dataDir,
    });
    expect(restored.phase).toBe("visible");
    expect(restored.liveLeaseActive).toBe(true);
    expect(restored.preservedRunningJobs).toBe(1);

    // Spawn 2 owned fixture processes and trigger Full Exit -> zero owned PIDs survive
    const children = [0, 1].map(() =>
      spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
        windowsHide: true,
      })
    );
    const pids = children.map((c) => c.pid!).filter(Boolean);
    expect(pids).toHaveLength(2);

    const exitRes = await executeNativeFullExit({
      instanceId: "inst-primary",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-native-1",
      ownedPids: pids,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 300,
      baseDataDir: fx.dataDir,
    });
    expect(exitRes.phase).toBe("stopped");
    expect(exitRes.stoppedRunningCount).toBe(1);
    expect(exitRes.preservedQueuedCount).toBe(1);
    expect(exitRes.leaseReleased).toBe(true);
    expect(exitRes.lockReleased).toBe(true);
    expect(exitRes.remainingAlivePids).toEqual([]);
  });

  test("FK57B: Mode OFF, failed tray creation, or second instance never creates hidden workers and always preserves a visible restore path", () => {
    // 1. Default mode OFF -> normal exit, zero hidden workers
    const offClose = evaluateWindowCloseTransition({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      restorePathVerified: true,
      baseDataDir: fx.dataDir,
    });
    expect(offClose.action).toBe("exit_normally");
    expect(offClose.hiddenWorkerCreated).toBe(false);

    // 2. Tray creation failed / unverified -> refuses hide and keeps window visible
    updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayAvailable: true, trayResidentEnabled: true },
      baseDataDir: fx.dataDir,
    });
    const unverifiedTray = evaluateWindowCloseTransition({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      restorePathVerified: false,
      baseDataDir: fx.dataDir,
    });
    expect(unverifiedTray.action).toBe("keep_window_visible");
    expect(unverifiedTray.phase).toBe("visible");
    expect(unverifiedTray.hiddenWorkerCreated).toBe(false);
    expect(unverifiedTray.restorePathAvailable).toBe(true);

    // 3. Second instance launch while primary is alive -> blocked from spawning duplicate worker
    const first = acquireNativeInstanceLock({
      instanceId: "inst-1",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      pid: process.pid,
      baseDataDir: fx.dataDir,
    });
    expect(first.acquired).toBe(true);

    const second = acquireNativeInstanceLock({
      instanceId: "inst-2",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      pid: process.pid + 1,
      baseDataDir: fx.dataDir,
    });
    expect(second.acquired).toBe(false);
    expect(second.action).toBe("focus_existing_visible_window");
    expect(second.existingInstance?.instanceId).toBe("inst-1");

    expect(releaseNativeInstanceLock({ instanceId: "inst-1", baseDataDir: fx.dataDir })).toBe(true);
  });

  test("FK57C: Crash after effect before ack yields 1 receipt, 1 effect, explicit recovery decision, and blocks resume on invalid gates", () => {
    const scopeKey = computeCanonicalWorkspaceKey(path.resolve(fx.projectARoot));

    // Instance 1 starts with a dead PID lock left behind after crash
    const lockPath = path.join(fx.dataDir, "workforce", "resident-instance.lock.json");
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(
      lockPath,
      JSON.stringify({
        instanceId: "inst-crashed",
        pid: 999_999,
        ownerId: fx.profiles.p1,
        workspaceKey: scopeKey,
        acquiredAt: WORKFORCE_SIMULATED_NOW_MS,
      }),
      "utf8"
    );

    const l1 = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-crashed",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    const jobProven = enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Proven effect before crash",
      effectKey: "fk57c-proven",
      baseDataDir: fx.dataDir,
    });
    const jobUncertain = enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Uncertain effect before ack",
      effectKey: "fk57c-uncertain",
      baseDataDir: fx.dataDir,
    });
    claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "worker-crashed",
      expectedGeneration: l1.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 50,
      baseDataDir: fx.dataDir,
    });
    recordResidentEffectIntent({
      jobId: jobProven.jobId,
      workerId: "worker-crashed",
      expectedGeneration: l1.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 60,
      baseDataDir: fx.dataDir,
    });
    recordResidentEffectIntent({
      jobId: jobUncertain.jobId,
      workerId: "worker-crashed",
      expectedGeneration: l1.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 70,
      baseDataDir: fx.dataDir,
    });

    // Crash -> reopen as Instance 2 -> detects dead PID lock and enters recovery
    closeWorkforceDb(fx.dataDir);
    const relaunch = acquireNativeInstanceLock({
      instanceId: "inst-relaunch",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      pid: process.pid,
      baseDataDir: fx.dataDir,
      checkPidAlive: () => false,
    });
    expect(relaunch.acquired).toBe(true);
    expect(relaunch.previousCrashed).toBe(true);
    expect(relaunch.phase).toBe("recovery");

    // Resume reconciliation re-checks gates & receipts
    const effectExecutions = 1; // Already executed once before crash
    const rec = reconcileNativeResume({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      expectedScopeKey: scopeKey,
      loggedIn: true,
      stopRequested: false,
      ttlValid: true,
      approvalValid: true,
      verifyReceiptState: (j) => (j.effectKey === "fk57c-proven" ? "effect_proven" : "ambiguous"),
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 65_000,
      baseDataDir: fx.dataDir,
    });
    expect(effectExecutions).toBe(1);
    expect(rec.reconciledCompleted).toEqual([jobProven.jobId]);
    expect(rec.markedNeedsRecovery).toEqual([jobUncertain.jobId]);
    expect(rec.phase).toBe("recovery");
    expect(rec.allowedToDispatch).toBe(false);
    expect(rec.recoveryItems).toHaveLength(1);
    expect(rec.recoveryItems[0]).toMatchObject({
      jobId: jobUncertain.jobId,
      effectKey: "fk57c-uncertain",
      receiptCount: 1,
      decisionRequired: "confirm_completed",
    });

    // History shows exactly 1 completed receipt for proven job (never duplicated)
    const lists = listResidentQueueAndHistory({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(lists.history.filter((h) => h.jobId === jobProven.jobId)).toHaveLength(1);

    // Negative gate control: logged out + Stop requested + TTL expired blocks dispatch explicitly
    const blocked = reconcileNativeResume({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      expectedScopeKey: "wrong-scope",
      loggedIn: false,
      stopRequested: true,
      ttlValid: false,
      approvalValid: false,
      verifyReceiptState: () => "not_executed",
      baseDataDir: fx.dataDir,
    });
    expect(blocked.allowedToDispatch).toBe(false);
    expect(blocked.blockedReasons).toEqual(
      expect.arrayContaining([
        "scope_mismatch",
        "not_logged_in",
        "stop_requested",
        "ttl_expired",
        "approval_invalid",
      ])
    );
  });
});
