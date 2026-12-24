import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  executeLocalShellCommand,
  shutdownWarmPowerShellWorkerAsync,
} from "@/lib/local-fs/shell-command";
import { removeOwnedTempDirBounded } from "@/lib/testing/temp-cleanup";

describe("Card 78 · Windows process tree close, warm worker fencing & bounded fixture cleanup (N78A–N78C / Q06)", () => {
  const ownedDirs: string[] = [];

  function createCaseDir(caseId: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-n78-${caseId}-`));
    ownedDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    await shutdownWarmPowerShellWorkerAsync();
    while (ownedDirs.length > 0) {
      const dir = ownedDirs.pop()!;
      if (fs.existsSync(dir)) {
        removeOwnedTempDirBounded(dir, { maxAttempts: 10, retryDelayMs: 100 });
      }
    }
  });

  it("N78A: Abort and timeout terminate owned child/grandchild processes before cleanup while leaving control directory untouched", async () => {
    const controlDir = createCaseDir("control");
    const controlFile = path.join(controlDir, "control.txt");
    fs.writeFileSync(controlFile, "control-intact\n", "utf8");

    // 1. Live child + grandchild holding cwd -> Abort terminates full tree and cleans temp dir cleanly
    const abortDir = createCaseDir("abort-tree");
    const pidFile = path.join(abortDir, "child.pid");
    const ac = new AbortController();
    const stopTimer = setTimeout(() => ac.abort(), 300);
    try {
      const started = Date.now();
      const cmd = `node -e "const fs=require('fs');const cp=require('child_process');const g=cp.spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{stdio:'ignore'});fs.writeFileSync('child.pid',String(g.pid));setTimeout(()=>console.log('LATE_OUTPUT_FORBIDDEN'),20000);"`;
      const res = await executeLocalShellCommand(cmd, abortDir, {
        timeoutMs: 15_000,
        signal: ac.signal,
      });
      const elapsed = Date.now() - started;
      expect(res.exitCode).not.toBe(0);
      expect(res.output).not.toContain("LATE_OUTPUT_FORBIDDEN");
      expect(elapsed).toBeLessThan(8_000);

      // If grandchild PID was written, verify it is no longer alive
      if (fs.existsSync(pidFile)) {
        const gpid = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
        if (Number.isFinite(gpid) && gpid > 0) {
          let alive = true;
          try {
            process.kill(gpid, 0);
          } catch {
            alive = false;
          }
          expect(alive).toBe(false);
        }
      }
    } finally {
      clearTimeout(stopTimer);
    }

    // Immediate bounded cleanup succeeds cleanly once Windows finishes releasing terminated handles
    const cleanup = removeOwnedTempDirBounded(abortDir, { maxAttempts: 10, retryDelayMs: 100 });
    expect(cleanup.removed).toBe(true);
    expect(fs.existsSync(abortDir)).toBe(false);

    // 2. Control directory is completely untouched
    expect(fs.readFileSync(controlFile, "utf8")).toBe("control-intact\n");
  }, 20_000);

  it("N78B: Permanent OS lock test-double fails visibly after retry bound; parent-escape cleanup is rejected; pre-aborted signal spawns zero children", async () => {
    const dir = createCaseDir("lock-double");

    // 1. Permanent OS lock test double -> fails visibly after exact retry bound
    let rmCalls = 0;
    expect(() =>
      removeOwnedTempDirBounded(dir, {
        maxAttempts: 3,
        retryDelayMs: 0,
        sleepImpl: () => undefined,
        rmImpl: () => {
          rmCalls += 1;
          const err = new Error("EPERM: operation not permitted (permanent lock double)") as NodeJS.ErrnoException;
          err.code = "EPERM";
          throw err;
        },
      })
    ).toThrow(/Bounded temp cleanup failed after 3\/3 attempt\(s\) \(errno=EPERM\)/);
    expect(rmCalls).toBe(3);

    // 2. Transient OS lock recovering on attempt #2 succeeds cleanly
    let transientCalls = 0;
    const transientRes = removeOwnedTempDirBounded(dir, {
      maxAttempts: 4,
      retryDelayMs: 0,
      sleepImpl: () => undefined,
      rmImpl: (p) => {
        transientCalls += 1;
        if (transientCalls === 1) {
          const err = new Error("EBUSY: resource busy") as NodeJS.ErrnoException;
          err.code = "EBUSY";
          throw err;
        }
        fs.rmSync(p, { recursive: true, force: true });
      },
    });
    expect(transientRes).toEqual({ removed: true, attempts: 2, lastErrno: "EBUSY" });

    // 3. Path outside canonical allowed parent root is strictly refused
    expect(() =>
      removeOwnedTempDirBounded(os.tmpdir(), { allowedParentRoot: os.tmpdir() })
    ).toThrow(/Refusing temp cleanup outside allowed canonical parent root/);

    // 4. Pre-aborted AbortSignal spawns zero child process (no marker file created)
    const preAbortDir = createCaseDir("pre-abort");
    const markerFile = path.join(preAbortDir, "must-not-exist.txt");
    const preAborted = new AbortController();
    preAborted.abort("already_stopped");
    const preRes = await executeLocalShellCommand(
      `node -e "require('fs').writeFileSync('must-not-exist.txt','bad')"`,
      preAbortDir,
      { timeoutMs: 5_000, signal: preAborted.signal }
    );
    expect(preRes.exitCode).toBe(130);
    expect(fs.existsSync(markerFile)).toBe(false);
  });

  it("N78C: Warm worker receives Stop then immediately runs next job with zero old output and zero cross-job termination", async () => {
    const dirA = createCaseDir("warm-stop-a");
    const dirB = createCaseDir("warm-stop-b");

    // Job 1 starts and is stopped mid-flight
    const ac1 = new AbortController();
    const stop1 = setTimeout(() => ac1.abort(), 250);
    let r1;
    try {
      r1 = await executeLocalShellCommand(
        `node -e "setTimeout(() => console.log('STALE_JOB1_OUTPUT'), 15000)"`,
        dirA,
        { timeoutMs: 10_000, signal: ac1.signal }
      );
    } finally {
      clearTimeout(stop1);
    }
    expect(r1.exitCode).not.toBe(0);
    expect(r1.output).not.toContain("STALE_JOB1_OUTPUT");

    // Job 2 starts immediately afterward on a fresh worker/cwd and completes cleanly
    const r2 = await executeLocalShellCommand(
      `node -e "console.log('FRESH_JOB2_OK')"`,
      dirB,
      { timeoutMs: 10_000 }
    );
    expect(r2.exitCode).toBe(0);
    expect(r2.output).toContain("FRESH_JOB2_OK");
    expect(r2.output).not.toContain("STALE_JOB1_OUTPUT");
  }, 20_000);
});
