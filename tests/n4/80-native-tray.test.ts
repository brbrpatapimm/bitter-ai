import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb, computeCanonicalWorkspaceKey } from "@/lib/workforce/agent-profiles";
import {
  claimNextResidentJobs,
  claimResidentDispatcherLease,
  enqueueResidentJob,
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

describe("Card 80 · Real Tauri tray wiring, Full Exit & crash/sleep reconciliation (N80A–N80C / Q12)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-n80-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("N80A: Tauri crate wires real TrayIconBuilder + menu + TrayHandle state; resident hide/restore preserves single worker and Full Exit stops all owned child PIDs", async () => {
    const repoRoot = process.cwd();
    const cargoToml = fs.readFileSync(path.join(repoRoot, "src-tauri", "Cargo.toml"), "utf8");
    const mainRs = fs.readFileSync(path.join(repoRoot, "src-tauri", "src", "main.rs"), "utf8");
    const residentRs = fs.readFileSync(path.join(repoRoot, "src-tauri", "src", "resident.rs"), "utf8");

    // Verify real OS tray crate feature and builder wiring in Rust source (code-level proof; VM interactive smoke stays NOT_RUN)
    expect(cargoToml).toContain("tray-icon");
    expect(mainRs).toContain("TrayIconBuilder::with_id");
    expect(mainRs).toContain("struct TrayHandle");
    expect(mainRs).toContain("record_tray_registration(true)");
    expect(mainRs).toContain("record_tray_registration(false)");
    expect(mainRs).toContain("terminate_owned_children_and_cleanup");
    expect(residentRs).toContain("Open Bitter");
    expect(residentRs).toContain("Full Exit");
    // Resident mode MUST stay opt-in (false by default)
    expect(residentRs).toContain("resident_enabled: AtomicBool::new(false)");

    // End-to-end resident hide -> 2x restore -> Full Exit with real child processes
    const lock = acquireNativeInstanceLock({
      instanceId: "n80a-inst",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(lock.acquired).toBe(true);

    updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayAvailable: true, trayResidentEnabled: true, maxConcurrency: 1 },
      baseDataDir: fx.dataDir,
    });

    const lease = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "n80-worker-1",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(lease.acquired).toBe(true);

    enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "N80A active resident job",
      effectKey: "n80a-effect-1",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 10,
      baseDataDir: fx.dataDir,
    });
    const claimed = claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "n80-worker-1",
      expectedGeneration: lease.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 20,
      baseDataDir: fx.dataDir,
    });
    expect(claimed.claimed).toHaveLength(1);
    expect(claimed.activeCount).toBe(1);

    // 2 hide/restore cycles preserve the exact single active worker
    for (let cycle = 1; cycle <= 2; cycle++) {
      const hidden = evaluateWindowCloseTransition({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        restorePathVerified: true,
        nowMs: WORKFORCE_SIMULATED_NOW_MS + cycle * 100,
        baseDataDir: fx.dataDir,
      });
      expect(hidden.action).toBe("hide_to_tray");
      expect(hidden.phase).toBe("hidden_resident");

      const restored = restoreFromResidentTray({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        nowMs: WORKFORCE_SIMULATED_NOW_MS + cycle * 100 + 20,
        baseDataDir: fx.dataDir,
      });
      expect(restored.phase).toBe("visible");
      expect(restored.liveLeaseActive).toBe(true);
      expect(restored.preservedRunningJobs).toBe(1);
    }

    // Spawn owned fixture child processes & execute Full Exit -> zero surviving PIDs, lease & lock released
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const childPid = child.pid!;
    expect(childPid).toBeGreaterThan(0);

    const exitRes = await executeNativeFullExit({
      instanceId: "n80a-inst",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "n80-worker-1",
      ownedPids: [childPid],
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 500,
      baseDataDir: fx.dataDir,
    });
    expect(exitRes.phase).toBe("stopped");
    expect(exitRes.leaseReleased).toBe(true);
    expect(exitRes.lockReleased).toBe(true);
    expect(exitRes.remainingAlivePids).toEqual([]);
  });

  test("N80B: Default mode OFF, tray failure/icon loss, and second instance never trap user with an unreachable hidden worker", () => {
    // 1. Default OFF -> normal exit, no hidden worker
    const offClose = evaluateWindowCloseTransition({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      restorePathVerified: true,
      baseDataDir: fx.dataDir,
    });
    expect(offClose.action).toBe("exit_normally");
    expect(offClose.hiddenWorkerCreated).toBe(false);

    // 2. Tray unavailable prevents resident opt-in; icon loss after enable refuses hide and keeps window visible
    const refusedEnable = updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayAvailable: false, trayResidentEnabled: true },
      baseDataDir: fx.dataDir,
    });
    expect(refusedEnable.config.trayResidentEnabled).toBe(false);

    updateResidentWorkerConfig({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: { trayAvailable: true, trayResidentEnabled: true },
      baseDataDir: fx.dataDir,
    });
    const lostTray = evaluateWindowCloseTransition({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      restorePathVerified: false,
      baseDataDir: fx.dataDir,
    });
    expect(lostTray.action).toBe("keep_window_visible");
    expect(lostTray.phase).toBe("visible");
    expect(lostTray.restorePathAvailable).toBe(true);

    // 3. Second instance while primary PID alive -> focuses existing visible window instead of spawning second worker
    const primary = acquireNativeInstanceLock({
      instanceId: "n80b-primary",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      pid: process.pid,
      baseDataDir: fx.dataDir,
    });
    expect(primary.acquired).toBe(true);
    const second = acquireNativeInstanceLock({
      instanceId: "n80b-second",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      pid: process.pid + 1,
      baseDataDir: fx.dataDir,
    });
    expect(second.acquired).toBe(false);
    expect(second.action).toBe("focus_existing_visible_window");
    releaseNativeInstanceLock({ instanceId: "n80b-primary", baseDataDir: fx.dataDir });
  });

  test("N80C: Crash or sleep during pending job forces ownership/lease/Stop/TTL/receipt reconciliation without duplicate side-effects", () => {
    // Primary acquires lock, claims job, records effect intent BEFORE ack, then simulates crash
    const primary = acquireNativeInstanceLock({
      instanceId: "n80c-crashed",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      pid: 999_999,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
      checkPidAlive: () => false,
    });
    expect(primary.acquired).toBe(true);

    const lease = claimResidentDispatcherLease({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "crashed-worker",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    const job = enqueueResidentJob({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Apply release config",
      effectKey: "n80c-idempotent-effect",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 10,
      baseDataDir: fx.dataDir,
    });
    const claimed = claimNextResidentJobs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "crashed-worker",
      expectedGeneration: lease.lease.generation,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 20,
      baseDataDir: fx.dataDir,
    });
    expect(claimed.claimed).toHaveLength(1);

    // Record uncertain side-effect intent right before crash (no ack written)
    expect(
      recordResidentEffectIntent({
        jobId: job.jobId,
        workerId: "crashed-worker",
        expectedGeneration: lease.lease.generation,
        nowMs: WORKFORCE_SIMULATED_NOW_MS + 30,
        baseDataDir: fx.dataDir,
      })
    ).toBe(true);

    // Relaunch detects stale dead PID lock -> enters recovery phase
    const relaunch = acquireNativeInstanceLock({
      instanceId: "n80c-relaunch",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      pid: process.pid,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 60_000,
      baseDataDir: fx.dataDir,
      checkPidAlive: (p) => p === process.pid,
    });
    expect(relaunch.acquired).toBe(true);
    expect(relaunch.previousCrashed).toBe(true);
    expect(relaunch.phase).toBe("recovery");

    // Reconcile resume with ambiguous receipt -> job marked needs_recovery, blocked from blind second execution!
    const expectedScopeKey = computeCanonicalWorkspaceKey(fx.projectARoot);
    const reconciled = reconcileNativeResume({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      expectedScopeKey,
      loggedIn: true,
      stopRequested: false,
      ttlValid: true,
      approvalValid: true,
      verifyReceiptState: () => "ambiguous",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 60_010,
      baseDataDir: fx.dataDir,
    });
    expect(reconciled.markedNeedsRecovery).toContain(job.jobId);
    expect(reconciled.requeued).not.toContain(job.jobId);
    expect(reconciled.recoveryItems).toHaveLength(1);

    // If Stop was requested or owner mismatch -> dispatch explicitly blocked
    const stoppedResume = reconcileNativeResume({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      expectedScopeKey,
      loggedIn: true,
      stopRequested: true,
      ttlValid: true,
      approvalValid: true,
      verifyReceiptState: () => "ambiguous",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 60_020,
      baseDataDir: fx.dataDir,
    });
    expect(stoppedResume.allowedToDispatch).toBe(false);
    expect(stoppedResume.blockedReasons.length).toBeGreaterThan(0);

    releaseNativeInstanceLock({ instanceId: "n80c-relaunch", baseDataDir: fx.dataDir });
  });
});
