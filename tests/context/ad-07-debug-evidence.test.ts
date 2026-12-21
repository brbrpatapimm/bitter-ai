import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeLocalShellCommand } from "@/lib/local-fs";
import { compactTerminalLog } from "@/lib/compactor/must-keep";
import {
  compareDebugEvidence,
  extractTerminalEvidence,
  getWorkspaceSpillDir,
  pruneTerminalSpills,
  readTerminalSpillRange,
} from "@/lib/terminal-evidence";

const tempDirs: string[] = [];

function createFixture(): { root: string; cwd: string; otherCwd: string; dataDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad07-debug-"));
  tempDirs.push(root);
  const cwd = path.join(root, "repo");
  const otherCwd = path.join(root, "other-repo");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.mkdirSync(otherCwd, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  return { root, cwd, otherCwd, dataDir };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore Windows cleanup locks
    }
  }
});

describe("Card 07 · Reproducible debugging and long terminal output evidence", () => {
  it("preserves a unique mid-log AssertionError across 10,000 lines, redacts secrets before spill, survives two compactions, and supports before/after diff", async () => {
    const { cwd, otherCwd, dataDir } = createFixture();
    const synthGithubToken = "ghp_1234567890abcdefghijklmnopABCDEFGHIJ";
    const synthOpenAiKey = "sk-proj-syntheticTestKey9876543210abcdef123456";
    const calcFile = path.join(cwd, "src", "calc.mjs");
    fs.writeFileSync(calcFile, "export function add(a, b) { return a - b; }\n", "utf8");

    const runnerFile = path.join(cwd, "run-fixture.mjs");
    fs.writeFileSync(
      runnerFile,
      [
        "import { add } from './src/calc.mjs';",
        `const tokenA = ${JSON.stringify(synthGithubToken)};`,
        `const tokenB = ${JSON.stringify(synthOpenAiKey)};`,
        "for (let i = 1; i <= 5000; i++) {",
        "  process.stdout.write(`\\x1b[32m[noise ${i}] Ω 日本語 uji-${i}\\x1b[0m token=${tokenA}\\n`);",
        "}",
        "const res = add(2, 3);",
        "if (res !== 5) {",
        "  process.stderr.write('not ok 1 - billing/add computes sum\\n');",
        "  process.stderr.write(`\\x1b[31mAssertionError [ERR_ASSERTION]: UNIQUE_MID_ERR_7741 expected 5 got ${res}\\x1b[0m\\n`);",
        "  process.stderr.write(`    at add (${process.cwd().replace(/\\\\/g, '/')}/src/calc.mjs:1:26)\\n`);",
        "  process.stderr.write(`Authorization: Bearer ${tokenB}\\n`);",
        "}",
        "for (let i = 5001; i <= 10000; i++) {",
        "  process.stdout.write(`[tail ${i}] progress step ${i}\\n`);",
        "}",
        "// Deliberately emit misleading word 'passed' even on failure",
        "process.stdout.write('summary helper note: previous cache passed\\n');",
        "process.exit(res === 5 ? 0 : 1);",
      ].join("\n"),
      "utf8"
    );

    // 1. Before patch: reproduce failing 10,000-line run
    const beforeRaw = await executeLocalShellCommand(`node run-fixture.mjs`, cwd, { timeoutMs: 25_000 });
    expect(beforeRaw.exitCode).toBe(1);

    const beforeEv = extractTerminalEvidence({
      command: `node run-fixture.mjs --token=${synthGithubToken}`,
      cwd,
      rawOutput: beforeRaw.rawOutput ?? beforeRaw.output,
      exitCode: beforeRaw.exitCode,
      durationMs: beforeRaw.durationMs ?? 50,
      knownSecrets: [synthGithubToken, synthOpenAiKey],
      baseDataDir: dataDir,
      maxPromptChars: 6_000,
    });

    expect(beforeEv.failureKind).toBe("test_failure");
    expect(beforeEv.exitCode).toBe(1);
    expect(beforeEv.originalLines).toBeGreaterThanOrEqual(10_000);
    expect(beforeEv.truncated).toBe(true);
    expect(beforeEv.spillId).toBeTruthy();
    expect(beforeEv.testName).toContain("billing/add computes sum");
    expect(beforeEv.failureSignature).toContain("UNIQUE_MID_ERR_7741");
    expect(beforeEv.firstRepoFrame).toBe("src/calc.mjs:1:26");
    // Unique middle error MUST remain visible in bounded prompt summary!
    expect(beforeEv.summaryText.length).toBeLessThanOrEqual(6_200);
    expect(beforeEv.summaryText).toContain("UNIQUE_MID_ERR_7741");
    expect(beforeEv.summaryText).toContain("src/calc.mjs:1:26");
    // Secrets MUST NEVER appear in command, summary, signature, or spill artifact on disk
    expect(beforeEv.command).not.toContain(synthGithubToken);
    expect(beforeEv.summaryText).not.toContain(synthGithubToken);
    expect(beforeEv.summaryText).not.toContain(synthOpenAiKey);

    const spillPath = path.join(getWorkspaceSpillDir(cwd, dataDir), `${beforeEv.spillId}.log`);
    const spillDisk = fs.readFileSync(spillPath, "utf8");
    expect(spillDisk).not.toContain(synthGithubToken);
    expect(spillDisk).not.toContain(synthOpenAiKey);
    expect(spillDisk).toContain("UNIQUE_MID_ERR_7741");

    // Permission-checked spill range reading & cross-workspace isolation
    const rangeOk = readTerminalSpillRange({
      cwd,
      spillId: beforeEv.spillId!,
      startLine: 1,
      endLine: 15,
      baseDataDir: dataDir,
    });
    expect(rangeOk.ok).toBe(true);
    expect(rangeOk.content).toContain("Ω 日本語");
    expect(rangeOk.content).not.toContain(synthGithubToken);

    const crossWs = readTerminalSpillRange({
      cwd: otherCwd,
      spillId: beforeEv.spillId!,
      baseDataDir: dataDir,
    });
    expect(crossWs.ok).toBe(false);

    const traversal = readTerminalSpillRange({
      cwd,
      spillId: "../outside",
      baseDataDir: dataDir,
    });
    expect(traversal.ok).toBe(false);

    // 2. Survive TWO consecutive compactions cleanly
    const compact1 = compactTerminalLog({
      command: beforeEv.command,
      exitCode: beforeEv.exitCode,
      output: beforeEv.summaryText,
      failureKind: beforeEv.failureKind,
      testName: beforeEv.testName,
      firstRepoFrame: beforeEv.firstRepoFrame,
      originalLines: beforeEv.originalLines,
      spillId: beforeEv.spillId,
      extraSecrets: [synthGithubToken, synthOpenAiKey],
    });
    const compact2 = compactTerminalLog({
      command: compact1.command,
      exitCode: compact1.exitCode,
      output: compact1.summary,
      extraSecrets: [synthGithubToken, synthOpenAiKey],
    });
    for (const c of [compact1, compact2]) {
      expect(c.summary).toContain("exit=1");
      expect(c.summary).toContain("UNIQUE_MID_ERR_7741");
      expect(c.summary).toContain("src/calc.mjs:1:26");
      expect(c.summary).not.toContain(synthGithubToken);
      expect(c.summary).not.toContain(synthOpenAiKey);
    }

    // 3. Apply minimal patch, re-run same reproduction command, compare before vs after
    fs.writeFileSync(calcFile, "export function add(a, b) { return a + b; }\n", "utf8");
    const afterRaw = await executeLocalShellCommand(`node run-fixture.mjs`, cwd, { timeoutMs: 25_000 });
    expect(afterRaw.exitCode).toBe(0);
    const afterEv = extractTerminalEvidence({
      command: `node run-fixture.mjs`,
      cwd,
      rawOutput: afterRaw.rawOutput ?? afterRaw.output,
      exitCode: afterRaw.exitCode,
      durationMs: afterRaw.durationMs ?? 50,
      knownSecrets: [synthGithubToken, synthOpenAiKey],
      baseDataDir: dataDir,
    });
    expect(afterEv.failureKind).toBe("passed");

    const diff = compareDebugEvidence(beforeEv, afterEv);
    expect(diff.status).toBe("fixed");
    expect(diff.beforeExitCode).toBe(1);
    expect(diff.afterExitCode).toBe(0);
    expect(diff.resolvedSignature).toContain("UNIQUE_MID_ERR_7741");
    expect(diff.remainingSignature).toBeNull();

    // Non-reproducible comparison when baseline already passes
    const nonRepro = compareDebugEvidence(afterEv, afterEv);
    expect(nonRepro.status).toBe("non_reproducible");

    // Interleaved stdout/stderr: test header separated from AssertionError + stack frame by 80 noisy lines
    const interleavedLines = [
      ...Array.from({ length: 120 }, (_, i) => `[head ${i}] padding line with extra text ${"x".repeat(30)}`),
      "not ok 1 - interleaved/test header",
      ...Array.from({ length: 80 }, (_, i) => `[interleaved ${i}] stdout noise ${"y".repeat(30)}`),
      "AssertionError [ERR_ASSERTION]: INTERLEAVED_ERR_9912 expected true got false",
      ...Array.from({ length: 40 }, (_, i) => `[between ${i}] more stdout noise ${"z".repeat(30)}`),
      "    at checkOrder (src/order.ts:88:12)",
      ...Array.from({ length: 120 }, (_, i) => `[tail ${i}] trailing noise ${"w".repeat(30)}`),
    ].join("\n");
    const interleavedEv = extractTerminalEvidence({
      command: "node interleaved.mjs",
      cwd,
      rawOutput: interleavedLines,
      exitCode: 1,
      durationMs: 25,
      maxPromptChars: 3_500,
      saveSpillIfTruncated: false,
    });
    expect(interleavedEv.summaryText).toContain("not ok 1 - interleaved/test header");
    expect(interleavedEv.summaryText).toContain("INTERLEAVED_ERR_9912");
    expect(interleavedEv.summaryText).toContain("src/order.ts:88:12");

    // TTL pruning cleans expired spill artifacts
    const oldTime = new Date(Date.now() - 10_000);
    fs.utimesSync(spillPath, oldTime, oldTime);
    const pruned = pruneTerminalSpills({ cwd, baseDataDir: dataDir, ttlMs: 1_000 });
    expect(pruned).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(spillPath)).toBe(false);
  }, 60_000);

  it("distinguishes timeout, missing runner, environment error, and kills child process tree cleanly on AbortSignal", async () => {
    const { cwd, dataDir } = createFixture();

    // 1. Timeout is distinct from test_failure
    const timeoutRaw = await executeLocalShellCommand(
      `node -e "setTimeout(() => console.log('late passed'), 15000)"`,
      cwd,
      { timeoutMs: 700 }
    );
    expect(timeoutRaw.exitCode).toBe(124);
    const timeoutEv = extractTerminalEvidence({
      command: "node slow-test.mjs",
      cwd,
      rawOutput: timeoutRaw.rawOutput ?? timeoutRaw.output,
      exitCode: timeoutRaw.exitCode,
      durationMs: timeoutRaw.durationMs ?? 700,
      timedOut: timeoutRaw.timedOut,
      baseDataDir: dataDir,
    });
    expect(timeoutEv.failureKind).toBe("timeout");
    expect(timeoutEv.timedOut).toBe(true);
    expect(timeoutEv.failureKind).not.toBe("test_failure");

    // 2. Missing runner & environment errors classify distinctly
    const missingEv = extractTerminalEvidence({
      command: "nonexistent-runner --version",
      cwd,
      rawOutput: "nonexistent-runner : The term 'nonexistent-runner' is not recognized as the name of a cmdlet",
      exitCode: 1,
      durationMs: 12,
      saveSpillIfTruncated: false,
    });
    expect(missingEv.failureKind).toBe("missing_runner");

    const envEv = extractTerminalEvidence({
      command: "node server.mjs",
      cwd,
      rawOutput: "Error: listen EADDRINUSE: address already in use :::3000",
      exitCode: 1,
      durationMs: 15,
      saveSpillIfTruncated: false,
    });
    expect(envEv.failureKind).toBe("environment_error");

    // 3. AbortSignal kills spawned grandchild process cleanly (no orphan left alive)
    const pidFile = path.join(cwd, "grandchild.pid");
    const spawner = path.join(cwd, "spawn-tree.mjs");
    fs.writeFileSync(
      spawner,
      [
        "import fs from 'node:fs';",
        "import { spawn } from 'node:child_process';",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid), 'utf8');`,
        "setInterval(() => {}, 1000);",
      ].join("\n"),
      "utf8"
    );

    const ac = new AbortController();
    const runPromise = executeLocalShellCommand(`node spawn-tree.mjs`, cwd, {
      timeoutMs: 20_000,
      signal: ac.signal,
    });

    const deadline = Date.now() + 8_000;
    while (!fs.existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(fs.existsSync(pidFile)).toBe(true);
    const grandchildPid = Number(fs.readFileSync(pidFile, "utf8").trim());
    expect(Number.isFinite(grandchildPid) && grandchildPid > 0).toBe(true);

    ac.abort();
    const abortRes = await runPromise;
    expect(abortRes.exitCode).toBe(130);
    expect(abortRes.aborted).toBe(true);

    // Wait briefly for OS process table to reap terminated tree
    const reapDeadline = Date.now() + 5_000;
    while (isPidAlive(grandchildPid) && Date.now() < reapDeadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(isPidAlive(grandchildPid)).toBe(false);
  }, 40_000);
});
