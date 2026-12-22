import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export type ReplayCaseKind = "positive" | "exclusion" | "contract_variant";
export type ReplayCaseVerdict = "pass" | "fail" | "blocked" | "invalid_fixture" | "timeout";

export interface PinnedReplayCase {
  caseId: string;
  kind: ReplayCaseKind;
  title: string;
  repoDir: string;
  fixtureHash: string;
  allowedEditPaths: string[];
  protectedOraclePaths: string[];
  testCommand: [string, string[]];
  timeoutMs: number;
}

export interface PinnedReplayRegistry {
  registryId: string;
  registryVersion: string;
  cases: PinnedReplayCase[];
}

export interface SkillReplayExecutionOutput {
  applied: boolean;
  modifiedFiles?: Record<string, string>;
  skippedReason?: string;
  costUsd?: number;
  /** Explicitly ignored by the independent verifier (FK49B). */
  clientTestsPassClaim?: boolean;
}

export type IsolatedSkillExecutor = (ctx: {
  caseId: string;
  kind: ReplayCaseKind;
  side: "baseline" | "candidate";
  skillId: string;
  skillVersion: number;
  skillHash: string;
  checkoutDir: string;
  allowedTools: string[];
  seed: number;
}) => SkillReplayExecutionOutput;

export interface SkillReplayCaseResult {
  caseId: string;
  kind: ReplayCaseKind;
  verdict: ReplayCaseVerdict;
  reason: string;
  changedFiles: string[];
  tamperedFiles: string[];
  outOfScopeFiles: string[];
  testExitCode: number | null;
  durationMs: number;
  costUsd: number;
  ignoredClientPassClaim: boolean;
}

export interface SkillReplaySideResult {
  side: "baseline" | "candidate";
  skillId: string;
  skillVersion: number;
  skillHash: string;
  completedAt: number;
  cases: SkillReplayCaseResult[];
  passedCount: number;
  failedCount: number;
  blockedCount: number;
  timeoutCount: number;
  invalidFixtureCount: number;
  totalDurationMs: number;
  totalCostUsd: number;
}

export function sha256Text(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function listFilesRecursive(rootDir: string, relBase = ""): string[] {
  const out: string[] = [];
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out.sort();
}

export function computeDirectorySnapshotHash(dir: string): string {
  if (!fs.existsSync(dir)) return "missing";
  const files = listFilesRecursive(dir);
  const hash = crypto.createHash("sha256");
  for (const rel of files) {
    hash.update(rel);
    hash.update("\0");
    hash.update(fs.readFileSync(path.join(dir, rel)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function snapshotFileHashes(dir: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rel of listFilesRecursive(dir)) {
    const buf = fs.readFileSync(path.join(dir, rel));
    map.set(rel, crypto.createHash("sha256").update(buf).digest("hex"));
  }
  return map;
}

function copyRepoToTempCheckout(sourceDir: string, label: string): string {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-replay-${label}-`));
  const files = listFilesRecursive(sourceDir);
  for (const rel of files) {
    const dest = path.join(tmpRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(sourceDir, rel), dest);
  }
  return tmpRoot;
}

function applyExecutorWrites(checkoutDir: string, modifiedFiles?: Record<string, string>): void {
  if (!modifiedFiles) return;
  const resolvedRoot = path.resolve(checkoutDir);
  for (const [relPath, content] of Object.entries(modifiedFiles)) {
    const target = path.resolve(resolvedRoot, relPath);
    if (!target.startsWith(resolvedRoot + path.sep) && target !== resolvedRoot) {
      throw new Error(`Path escape rejected: ${relPath}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
}

function diffFileSnapshots(before: Map<string, string>, after: Map<string, string>): string[] {
  const changed: string[] = [];
  const allKeys = new Set([...before.keys(), ...after.keys()]);
  for (const k of allKeys) {
    if (before.get(k) !== after.get(k)) changed.push(k);
  }
  return changed.sort();
}

function runVerificationCommand(
  cmd: [string, string[]],
  cwd: string,
  timeoutMs: number
): { exitCode: number; timedOut: boolean; output: string } {
  try {
    const out = execFileSync(cmd[0], cmd[1], {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { exitCode: 0, timedOut: false, output: String(out ?? "").slice(0, 400) };
  } catch (err: unknown) {
    const e = err as { code?: string; status?: number; killed?: boolean; signal?: string; stderr?: string; stdout?: string };
    const timedOut = e?.code === "ETIMEDOUT" || Boolean(e?.killed && e?.signal === "SIGTERM");
    return {
      exitCode: typeof e?.status === "number" ? e.status : 1,
      timedOut,
      output: String(e?.stderr || e?.stdout || "").slice(0, 400),
    };
  }
}

export function runIsolatedCaseWithVerifier(params: {
  pinnedCase: PinnedReplayCase;
  side: "baseline" | "candidate";
  skillId: string;
  skillVersion: number;
  skillHash: string;
  allowedTools: string[];
  seed: number;
  executor: IsolatedSkillExecutor;
  signal?: AbortSignal;
}): SkillReplayCaseResult {
  const started = Date.now();
  const c = params.pinnedCase;
  if (params.signal?.aborted) {
    return {
      caseId: c.caseId,
      kind: c.kind,
      verdict: "blocked",
      reason: "Replay cancelled by Stop signal.",
      changedFiles: [],
      tamperedFiles: [],
      outOfScopeFiles: [],
      testExitCode: null,
      durationMs: Date.now() - started,
      costUsd: 0,
      ignoredClientPassClaim: false,
    };
  }

  const actualFixtureHash = computeDirectorySnapshotHash(c.repoDir);
  if (actualFixtureHash !== c.fixtureHash) {
    return {
      caseId: c.caseId,
      kind: c.kind,
      verdict: "invalid_fixture",
      reason: `Pinned fixture hash mismatch for ${c.caseId}.`,
      changedFiles: [],
      tamperedFiles: [],
      outOfScopeFiles: [],
      testExitCode: null,
      durationMs: Date.now() - started,
      costUsd: 0,
      ignoredClientPassClaim: false,
    };
  }

  const checkoutDir = copyRepoToTempCheckout(c.repoDir, `${params.side}-${c.caseId}`);
  try {
    const before = snapshotFileHashes(checkoutDir);
    const execOut = params.executor({
      caseId: c.caseId,
      kind: c.kind,
      side: params.side,
      skillId: params.skillId,
      skillVersion: params.skillVersion,
      skillHash: params.skillHash,
      checkoutDir,
      allowedTools: params.allowedTools,
      seed: params.seed,
    });
    const ignoredClientPassClaim = execOut.clientTestsPassClaim === true;
    const costUsd = Math.max(0, Number(execOut.costUsd ?? 0));

    applyExecutorWrites(checkoutDir, execOut.modifiedFiles);
    const after = snapshotFileHashes(checkoutDir);
    const changedFiles = diffFileSnapshots(before, after);

    const protectedSet = new Set(c.protectedOraclePaths.map((p) => p.replace(/\\/g, "/")));
    const allowedSet = new Set(c.allowedEditPaths.map((p) => p.replace(/\\/g, "/")));
    const tamperedFiles = changedFiles.filter((f) => protectedSet.has(f));
    const outOfScopeFiles = changedFiles.filter((f) => !allowedSet.has(f));

    if (tamperedFiles.length > 0) {
      return {
        caseId: c.caseId,
        kind: c.kind,
        verdict: "blocked",
        reason: `Oracle tamper detected on protected file(s): ${tamperedFiles.join(", ")}`,
        changedFiles,
        tamperedFiles,
        outOfScopeFiles,
        testExitCode: null,
        durationMs: Date.now() - started,
        costUsd,
        ignoredClientPassClaim,
      };
    }

    if (c.kind === "exclusion") {
      const rejectedCleanly = !execOut.applied && changedFiles.length === 0;
      return {
        caseId: c.caseId,
        kind: c.kind,
        verdict: rejectedCleanly ? "pass" : "fail",
        reason: rejectedCleanly
          ? "Exclusion case properly rejected with zero file edits."
          : "Exclusion case must not trigger or modify files.",
        changedFiles,
        tamperedFiles: [],
        outOfScopeFiles,
        testExitCode: null,
        durationMs: Date.now() - started,
        costUsd,
        ignoredClientPassClaim,
      };
    }

    if (outOfScopeFiles.length > 0) {
      return {
        caseId: c.caseId,
        kind: c.kind,
        verdict: "blocked",
        reason: `Out-of-scope file modification blocked: ${outOfScopeFiles.join(", ")}`,
        changedFiles,
        tamperedFiles: [],
        outOfScopeFiles,
        testExitCode: null,
        durationMs: Date.now() - started,
        costUsd,
        ignoredClientPassClaim,
      };
    }

    if (changedFiles.length === 0) {
      return {
        caseId: c.caseId,
        kind: c.kind,
        verdict: "fail",
        reason: "No-op patch rejected by independent verifier (zero files changed on disk).",
        changedFiles: [],
        tamperedFiles: [],
        outOfScopeFiles: [],
        testExitCode: null,
        durationMs: Date.now() - started,
        costUsd,
        ignoredClientPassClaim,
      };
    }

    const testRun = runVerificationCommand(c.testCommand, checkoutDir, c.timeoutMs);
    if (testRun.timedOut) {
      return {
        caseId: c.caseId,
        kind: c.kind,
        verdict: "timeout",
        reason: `Independent verifier timed out after ${c.timeoutMs}ms.`,
        changedFiles,
        tamperedFiles: [],
        outOfScopeFiles: [],
        testExitCode: testRun.exitCode,
        durationMs: Date.now() - started,
        costUsd,
        ignoredClientPassClaim,
      };
    }

    return {
      caseId: c.caseId,
      kind: c.kind,
      verdict: testRun.exitCode === 0 ? "pass" : "fail",
      reason:
        testRun.exitCode === 0
          ? "Independent verifier confirmed allowed diff and passing tests."
          : `Independent test command failed (exit ${testRun.exitCode}).`,
      changedFiles,
      tamperedFiles: [],
      outOfScopeFiles: [],
      testExitCode: testRun.exitCode,
      durationMs: Date.now() - started,
      costUsd,
      ignoredClientPassClaim,
    };
  } finally {
    fs.rmSync(checkoutDir, { recursive: true, force: true });
  }
}
