import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acknowledgeSideEffect,
  claimJobAtomically,
  closeJobLeaseDb,
  evaluateJobLiveness,
  getJobLease,
  getJobLeaseDbPath,
  heartbeatJobLease,
  JobInterruptScope,
  mapLeaseStatusToPanelState,
  openJobLeaseDb,
  reconcileLeasedJobsAfterRestart,
  recordSideEffectIntent,
  scheduleBackoffRelease,
  transitionJobTerminal,
  waitForRetryBackoff,
} from "@/lib/background-jobs/job-lease-coordinator";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    closeJobLeaseDb(dir);
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore Windows WAL teardown lag
    }
  }
});

describe("Card 19 (Simulated Clock & SQLite Fixtures): Job leases, recovery, backoff, and fencing", () => {
  it("allows strictly one winner in a two-worker race and blocks late events from stale generations", () => {
    const dataDir = makeTempDir("bitter-card19-race-");
    const t0 = 1_700_000_000_000;

    const w1 = claimJobAtomically({
      jobId: "job-race-1",
      workerId: "worker-A",
      leaseDurationMs: 10_000,
      nowMs: t0,
      baseDataDir: dataDir,
    });
    const w2 = claimJobAtomically({
      jobId: "job-race-1",
      workerId: "worker-B",
      leaseDurationMs: 10_000,
      nowMs: t0 + 50,
      baseDataDir: dataDir,
    });

    expect(w1.claimed).toBe(true);
    expect(w1.lease?.generation).toBe(1);
    expect(w1.lease?.attempt).toBe(1);
    expect(w2.claimed).toBe(false);
    expect(w2.reason).toMatch(/already leased/i);

    // After lease expires, worker-B claims generation 2
    const w2Reclaim = claimJobAtomically({
      jobId: "job-race-1",
      workerId: "worker-B",
      leaseDurationMs: 10_000,
      nowMs: t0 + 15_000,
      baseDataDir: dataDir,
    });
    expect(w2Reclaim.claimed).toBe(true);
    expect(w2Reclaim.lease?.generation).toBe(2);
    expect(w2Reclaim.lease?.attempt).toBe(2);

    // Late heartbeat and late completion from worker-A (generation 1) are rejected
    const staleHb = heartbeatJobLease({
      jobId: "job-race-1",
      workerId: "worker-A",
      generation: 1,
      nowMs: t0 + 15_500,
      baseDataDir: dataDir,
    });
    expect(staleHb.ok).toBe(false);
    expect(staleHb.reason).toMatch(/stale worker/i);

    const staleComplete = transitionJobTerminal({
      jobId: "job-race-1",
      workerId: "worker-A",
      generation: 1,
      targetStatus: "completed",
      nowMs: t0 + 16_000,
      baseDataDir: dataDir,
    });
    expect(staleComplete.applied).toBe(false);
    expect(staleComplete.staleGeneration).toBe(true);
    expect(getJobLease("job-race-1", dataDir)?.status).toBe("active");

    // Current owner completes idempotently; second completion is a no-op
    const done1 = transitionJobTerminal({
      jobId: "job-race-1",
      workerId: "worker-B",
      generation: 2,
      targetStatus: "completed",
      nowMs: t0 + 17_000,
      baseDataDir: dataDir,
    });
    expect(done1.applied).toBe(true);
    const done2 = transitionJobTerminal({
      jobId: "job-race-1",
      workerId: "worker-B",
      generation: 2,
      targetStatus: "completed",
      nowMs: t0 + 17_100,
      baseDataDir: dataDir,
    });
    expect(done2.applied).toBe(false);
    expect(done2.alreadyTerminal).toBe(true);
  });

  it("reconciles crash-after-write-before-ack without duplicating files and pauses ambiguous effects", () => {
    const dataDir = makeTempDir("bitter-card19-crash-");
    const workDir = makeTempDir("bitter-card19-work-");
    const writtenPath = path.join(workDir, "output.txt");
    const ambiguousPath = path.join(workDir, "ambiguous.txt");
    const payload = "single-effect-content\n";
    const expectedSha = crypto.createHash("sha256").update(payload).digest("hex");

    // Job 1: records intent, writes file on disk, crashes BEFORE ack
    const c1 = claimJobAtomically({
      jobId: "job-crash-written",
      workerId: "worker-1",
      baseDataDir: dataDir,
    });
    expect(c1.claimed).toBe(true);
    recordSideEffectIntent({
      jobId: "job-crash-written",
      effectKey: "write:output.txt",
      generation: 1,
      targetPath: writtenPath,
      expectedSha,
      baseDataDir: dataDir,
    });
    fs.writeFileSync(writtenPath, payload, "utf8");

    // Job 2: records intent, crashes with partial/unexpected disk bytes
    claimJobAtomically({ jobId: "job-crash-ambiguous", workerId: "worker-1", baseDataDir: dataDir });
    recordSideEffectIntent({
      jobId: "job-crash-ambiguous",
      effectKey: "write:ambiguous.txt",
      generation: 1,
      targetPath: ambiguousPath,
      expectedSha,
      baseDataDir: dataDir,
    });
    fs.writeFileSync(ambiguousPath, "partial-corrupt", "utf8");

    // Job 3: safe read-only job with zero pending side effects
    claimJobAtomically({ jobId: "job-safe-retry", workerId: "worker-1", baseDataDir: dataDir });

    // Job 4: user-cancelled job MUST never be retried
    claimJobAtomically({ jobId: "job-user-cancelled", workerId: "worker-1", baseDataDir: dataDir });
    transitionJobTerminal({
      jobId: "job-user-cancelled",
      targetStatus: "cancelled",
      userCancelled: true,
      baseDataDir: dataDir,
    });

    // Simulate process restart by closing DB handle and reconciling
    closeJobLeaseDb(dataDir);
    const outcomes = reconcileLeasedJobsAfterRestart({ baseDataDir: dataDir, maxAttempts: 3 });
    const byId = new Map(outcomes.map((o) => [o.jobId, o]));

    expect(byId.get("job-crash-written")?.action).toBe("reconciled_already_written");
    expect(byId.get("job-crash-written")?.panelState).toBe("completed");
    expect(fs.readFileSync(writtenPath, "utf8")).toBe(payload);

    expect(byId.get("job-crash-ambiguous")?.action).toBe("awaiting_confirmation");
    expect(byId.get("job-crash-ambiguous")?.panelState).toBe("awaiting_confirmation");
    // Ambiguous job cannot be claimed automatically
    expect(
      claimJobAtomically({ jobId: "job-crash-ambiguous", workerId: "worker-2", baseDataDir: dataDir })
        .claimed
    ).toBe(false);

    expect(byId.get("job-safe-retry")?.action).toBe("requeue_safe");
    expect(byId.get("job-safe-retry")?.panelState).toBe("queued");

    expect(byId.get("job-user-cancelled")?.action).toBe("keep_cancelled");
    expect(
      claimJobAtomically({ jobId: "job-user-cancelled", workerId: "worker-2", baseDataDir: dataDir })
        .claimed
    ).toBe(false);

    // Verify ack helper works on normal flow too
    const c5 = claimJobAtomically({ jobId: "job-acked", workerId: "w", baseDataDir: dataDir });
    expect(c5.claimed).toBe(true);
    recordSideEffectIntent({
      jobId: "job-acked",
      effectKey: "e1",
      generation: 1,
      targetPath: writtenPath,
      expectedSha,
      baseDataDir: dataDir,
    });
    acknowledgeSideEffect({
      jobId: "job-acked",
      effectKey: "e1",
      generation: 1,
      actualSha: expectedSha,
      baseDataDir: dataDir,
    });
  });

  it("simulates a 1-hour timeline with fake clock: liveness distinctions, Retry-After release, and Stop during backoff", async () => {
    vi.useFakeTimers();
    const start = Date.parse("2026-01-15T00:00:00.000Z");
    vi.setSystemTime(start);
    const dataDir = makeTempDir("bitter-card19-clock-");

    const claimed = claimJobAtomically({
      jobId: "job-1h",
      workerId: "worker-clock",
      leaseDurationMs: 60_000,
      nowMs: start,
      baseDataDir: dataDir,
    });
    expect(claimed.claimed).toBe(true);

    // 1. Waiting for user permission after 10 minutes -> NOT stalled
    heartbeatJobLease({
      jobId: "job-1h",
      workerId: "worker-clock",
      generation: 1,
      waitingReason: "awaiting_permission",
      nowMs: start + 10 * 60_000,
      baseDataDir: dataDir,
    });
    expect(
      evaluateJobLiveness({
        lease: getJobLease("job-1h", dataDir)!,
        nowMs: start + 10 * 60_000,
      }).verdict
    ).toBe("waiting_permission");

    // 2. Slow provider within grace window (7 minutes idle) -> provider_slow, NOT stalled
    heartbeatJobLease({
      jobId: "job-1h",
      workerId: "worker-clock",
      generation: 1,
      waitingReason: "provider_slow",
      nowMs: start + 7 * 60_000,
      baseDataDir: dataDir,
    });
    expect(
      evaluateJobLiveness({
        lease: getJobLease("job-1h", dataDir)!,
        nowMs: start + 7 * 60_000,
      }).verdict
    ).toBe("provider_slow");

    // 3. Truly stalled when waitingReason is 'none' and idle >= 5m
    heartbeatJobLease({
      jobId: "job-1h",
      workerId: "worker-clock",
      generation: 1,
      waitingReason: "none",
      nowMs: start + 8 * 60_000,
      baseDataDir: dataDir,
    });
    expect(
      evaluateJobLiveness({
        lease: getJobLease("job-1h", dataDir)!,
        nowMs: start + 8 * 60_000,
      }).verdict
    ).toBe("stalled_idle");

    // 4. Exceeding 1 hour wall clock -> wall_timeout
    expect(
      evaluateJobLiveness({
        lease: getJobLease("job-1h", dataDir)!,
        nowMs: start + 60 * 60_000,
        wallTimeoutMs: 45 * 60_000,
      }).verdict
    ).toBe("wall_timeout");

    // 5. Retry-After backoff releases worker ownership and Stop during backoff prevents retry
    const backoff = scheduleBackoffRelease({
      jobId: "job-1h",
      generation: 1,
      attempt: 1,
      maxAttempts: 3,
      retryAfterMs: 30_000,
      nowMs: start + 12 * 60_000,
      baseDataDir: dataDir,
    });
    expect(backoff.scheduled).toBe(true);
    expect(backoff.delayMs).toBeGreaterThanOrEqual(30_000);
    const duringBackoff = getJobLease("job-1h", dataDir)!;
    expect(duringBackoff.ownerId).toBeNull(); // Resource released during backoff
    expect(mapLeaseStatusToPanelState(duringBackoff.status)).toBe("queued");

    const scope = new JobInterruptScope();
    const waitPromise = waitForRetryBackoff(backoff.delayMs, scope.signal);
    vi.advanceTimersByTime(1_000);
    scope.cancel("Stopped during backoff");
    const waitResult = await waitPromise;
    expect(waitResult.aborted).toBe(true);

    // Record user cancellation -> retry cannot proceed after backoff window
    transitionJobTerminal({
      jobId: "job-1h",
      targetStatus: "cancelled",
      userCancelled: true,
      nowMs: start + 12 * 60_000 + 1_000,
      baseDataDir: dataDir,
    });
    const afterBackoffClaim = claimJobAtomically({
      jobId: "job-1h",
      workerId: "worker-2",
      nowMs: start + 15 * 60_000,
      baseDataDir: dataDir,
    });
    expect(afterBackoffClaim.claimed).toBe(false);
  });

  it("surfaces a visible SQLite lock error when the lease database is exclusively locked", () => {
    const dataDir = makeTempDir("bitter-card19-lock-");
    const primary = openJobLeaseDb(dataDir, { busyTimeoutMs: 80 });
    expect(primary).toBeTruthy();

    const dbPath = getJobLeaseDbPath(dataDir);
    const req = createRequire(import.meta.url);
    const sqlite = req(["node", "sqlite"].join(":")) as {
      DatabaseSync: new (p: string) => { exec(sql: string): void; close(): void };
    };
    const locker = new sqlite.DatabaseSync(dbPath);
    try {
      locker.exec("BEGIN EXCLUSIVE;");
      expect(() =>
        claimJobAtomically({
          jobId: "job-locked",
          workerId: "worker-1",
          busyTimeoutMs: 80,
          baseDataDir: dataDir,
        })
      ).toThrow(/locked|busy/i);
      locker.exec("ROLLBACK;");
    } finally {
      try {
        locker.close();
      } catch {
        // ignore
      }
    }
  });
});

describe("Card 19 (Real Local Process): Stop kills real child process with zero orphans", () => {
  it("terminates a real Node child process immediately on JobInterruptScope.cancel()", async () => {
    const scope = new JobInterruptScope();
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 5000);"], {
      stdio: "ignore",
      windowsHide: true,
    });
    expect(typeof child.pid).toBe("number");
    const pid = child.pid!;
    scope.trackChild(child);

    const exited = new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.once("close", () => resolve());
    });

    const { killedPids } = scope.cancel("User pressed Stop");
    expect(killedPids).toContain(pid);
    await Promise.race([
      exited,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Child process did not exit after Stop")), 5_000)
      ),
    ]);

    // Verify OS reports process no longer exists (zero orphan)
    let stillAlive = false;
    try {
      process.kill(pid, 0);
      stillAlive = true;
    } catch {
      stillAlive = false;
    }
    expect(stillAlive).toBe(false);
  }, 15_000);
});
