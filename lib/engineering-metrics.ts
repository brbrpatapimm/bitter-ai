import "server-only";

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getBitterDataDir } from "@/lib/mcp-store";
import { isVerificationCommand } from "@/lib/swe-diagnostics";
import {
  listAllActiveWorkflowWorktreePaths,
  listEngineeringTasks,
  listWorkflowRuns,
  normalizeWorktreePathKey,
} from "@/lib/engineering-store";
import type { EngineeringHealthMetrics } from "@/lib/types";

const execFileAsync = promisify(execFile);

const METRICS_CACHE_TTL_MS = 5_000;
const gMetricsCache = globalThis as unknown as {
  __bitterEngMetricsCache?: Map<string, { expiresAt: number; value: EngineeringHealthMetrics }>;
};
if (!gMetricsCache.__bitterEngMetricsCache) {
  gMetricsCache.__bitterEngMetricsCache = new Map();
}

export function invalidateEngineeringMetricsCache(): void {
  gMetricsCache.__bitterEngMetricsCache?.clear();
}

async function runQuickGit(cwd: string, args: string[]): Promise<string | null> {
  if (!cwd || !fs.existsSync(cwd)) return null;
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 3_000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return (stdout || "").trim();
  } catch {
    return null;
  }
}

interface TraceToolEntryLike {
  name?: string;
  ok?: boolean;
  target?: string;
}

interface TraceLineLike {
  ts?: string;
  startedAt?: string | number;
  durationMs?: number;
  outcome?: string;
  guardsTriggered?: string[];
  tools?: TraceToolEntryLike[];
  // Back-compat fields for older synthetic traces
  verifyPassed?: boolean;
  verifyFailed?: boolean;
  touchedFiles?: string[];
}

function parseTraceTimestampMs(parsed: TraceLineLike): number {
  if (typeof parsed.startedAt === "number" && Number.isFinite(parsed.startedAt)) {
    return parsed.startedAt;
  }
  if (typeof parsed.startedAt === "string" && parsed.startedAt.trim()) {
    const ms = Date.parse(parsed.startedAt);
    if (Number.isFinite(ms)) return ms;
  }
  if (typeof parsed.ts === "string" && parsed.ts.trim()) {
    const ms = Date.parse(parsed.ts);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

function readRecentTraceStats(windowDays: number, baseDataDir?: string): {
  totalTurns: number;
  turnSuccessRate: number;
  firstPassVerifyRate: number;
  avgTurnMs: number;
  loopBreakerRate: number;
  topModifiedFiles: Array<{ path: string; touches: number }>;
} {
  const tracesDir = path.join(baseDataDir ?? getBitterDataDir(), "traces");
  if (!fs.existsSync(tracesDir)) {
    return {
      totalTurns: 0,
      turnSuccessRate: 100,
      firstPassVerifyRate: 100,
      avgTurnMs: 0,
      loopBreakerRate: 0,
      topModifiedFiles: [],
    };
  }

  const cutoffMs = Date.now() - Math.max(1, windowDays) * 24 * 60 * 60 * 1000;
  let candidateFiles: Array<{ fullPath: string; mtimeMs: number; size: number }> = [];
  try {
    candidateFiles = fs
      .readdirSync(tracesDir)
      .filter((f) => /^turns-.*\.jsonl$/i.test(f))
      .map((f) => {
        const fullPath = path.join(tracesDir, f);
        try {
          const stat = fs.statSync(fullPath);
          return { fullPath, mtimeMs: stat.mtimeMs, size: stat.size };
        } catch {
          return null;
        }
      })
      .filter((x): x is { fullPath: string; mtimeMs: number; size: number } =>
        Boolean(x && x.mtimeMs >= cutoffMs)
      )
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, Math.max(16, windowDays * 3));
  } catch {
    return {
      totalTurns: 0,
      turnSuccessRate: 100,
      firstPassVerifyRate: 100,
      avgTurnMs: 0,
      loopBreakerRate: 0,
      topModifiedFiles: [],
    };
  }

  let totalTurns = 0;
  let successTurns = 0;
  let totalDurationMs = 0;
  let durationSamples = 0;
  let verifyTurns = 0;
  let firstPassVerifyTurns = 0;
  let loopBreakerTurns = 0;
  const fileCounts = new Map<string, number>();

  for (const item of candidateFiles) {
    let raw = "";
    try {
      // Cap read to last 512KB per trace file for snappy response
      if (item.size > 512 * 1024) {
        const fd = fs.openSync(item.fullPath, "r");
        try {
          const buf = Buffer.alloc(512 * 1024);
          fs.readSync(fd, buf, 0, buf.length, item.size - buf.length);
          raw = buf.toString("utf8");
          const firstNl = raw.indexOf("\n");
          if (firstNl >= 0) raw = raw.slice(firstNl + 1);
        } finally {
          fs.closeSync(fd);
        }
      } else {
        raw = fs.readFileSync(item.fullPath, "utf8");
      }
    } catch {
      continue;
    }

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: TraceLineLike | null = null;
      try {
        parsed = JSON.parse(trimmed) as TraceLineLike;
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== "object") continue;

      const tsMs = parseTraceTimestampMs(parsed);
      if (Number.isFinite(tsMs) && tsMs < cutoffMs) continue;

      totalTurns += 1;
      if (parsed.outcome === "success") successTurns += 1;
      if (
        typeof parsed.durationMs === "number" &&
        parsed.durationMs > 0 &&
        parsed.durationMs < 3_600_000
      ) {
        totalDurationMs += parsed.durationMs;
        durationSamples += 1;
      }

      const guards = Array.isArray(parsed.guardsTriggered) ? parsed.guardsTriggered : [];
      if (
        guards.some((g) =>
          /loop_breaker|stuck_detector|verify_retry:(?:hard_cap|env_cap)/i.test(g)
        )
      ) {
        loopBreakerTurns += 1;
      }

      const tools = Array.isArray(parsed.tools) ? parsed.tools : [];
      const verifyToolEntries = tools.filter(
        (t) => typeof t.name === "string" && isVerificationCommand(t.name, t.target || "")
      );
      const hadVerifyRetry = guards.some((g) => /^verify_retry:/i.test(g));
      const hadVerifyViaTools = verifyToolEntries.length > 0;
      const allVerifyToolsPassed =
        hadVerifyViaTools && verifyToolEntries.every((t) => t.ok !== false);

      if (hadVerifyViaTools || parsed.verifyPassed || parsed.verifyFailed || hadVerifyRetry) {
        verifyTurns += 1;
        const passedFirstTry = hadVerifyViaTools
          ? allVerifyToolsPassed && !hadVerifyRetry
          : !hadVerifyRetry && parsed.verifyPassed !== false;
        if (passedFirstTry) {
          firstPassVerifyTurns += 1;
        }
      }

      // Extract touched files from real `TurnTraceRecord.tools` (`edit_file`/`write_file`) + legacy `touchedFiles`
      const turnTouched = new Set<string>();
      for (const t of tools) {
        if (
          (t.name === "edit_file" || t.name === "write_file") &&
          typeof t.target === "string" &&
          t.target.trim()
        ) {
          turnTouched.add(t.target.trim());
        }
      }
      if (Array.isArray(parsed.touchedFiles)) {
        for (const f of parsed.touchedFiles.slice(0, 20)) {
          const clean = String(f).trim();
          if (clean) turnTouched.add(clean);
        }
      }
      for (const clean of turnTouched) {
        fileCounts.set(clean, (fileCounts.get(clean) ?? 0) + 1);
      }
    }
  }

  const topModifiedFiles = Array.from(fileCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([filePath, touches]) => ({ path: filePath, touches }));

  return {
    totalTurns,
    turnSuccessRate: totalTurns > 0 ? Math.round((successTurns / totalTurns) * 1000) / 10 : 100,
    firstPassVerifyRate:
      verifyTurns > 0 ? Math.round((firstPassVerifyTurns / verifyTurns) * 1000) / 10 : 100,
    avgTurnMs: durationSamples > 0 ? Math.round(totalDurationMs / durationSamples) : 0,
    loopBreakerRate: totalTurns > 0 ? Math.round((loopBreakerTurns / totalTurns) * 1000) / 10 : 0,
    topModifiedFiles,
  };
}

export async function computeEngineeringMetrics(input: {
  workspaceId?: string | null;
  localCwd?: string | null;
  windowDays?: number;
  baseDataDir?: string;
  bypassCache?: boolean;
}): Promise<EngineeringHealthMetrics> {
  const windowDays = Math.max(1, Math.min(30, input.windowDays ?? 7));
  const cacheKey = `${input.workspaceId ?? "*"}|${input.localCwd ?? ""}|${windowDays}`;
  if (!input.baseDataDir && !input.bypassCache) {
    const cached = gMetricsCache.__bitterEngMetricsCache?.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  const tasks = listEngineeringTasks(input.workspaceId, input.baseDataDir);
  const runs = listWorkflowRuns(input.workspaceId, input.baseDataDir, 100);
  // Global active workflow worktree set across ALL workspaces so cross-workspace worktrees are never misclassified as stale
  const globalActiveWorkflowWorktrees = listAllActiveWorkflowWorktreePaths(input.baseDataDir);

  let backlog = 0;
  let inProgress = 0;
  let inReview = 0;
  let done = 0;
  let blocked = 0;
  for (const t of tasks) {
    if (t.status === "backlog") backlog += 1;
    else if (t.status === "in_progress") inProgress += 1;
    else if (t.status === "in_review") inReview += 1;
    else if (t.status === "done") done += 1;
    else if (t.status === "blocked") blocked += 1;
  }

  let pendingApprovals = 0;
  let activeRuns = 0;
  let mergedRuns = 0;
  let bugsCaughtByReviewer = 0;
  for (const r of runs) {
    if (r.status === "awaiting_approval") pendingApprovals += 1;
    if (r.status === "running" || r.status === "queued") activeRuns += 1;
    if (r.status === "merged") mergedRuns += 1;
    if (Array.isArray(r.reviewFindings)) {
      bugsCaughtByReviewer += r.reviewFindings.filter(
        (f) => f.severity === "critical" || f.severity === "high"
      ).length;
    }
  }

  // Lightweight Git repo status (only count `bitter-workflow/*` branches for Agent Hub stale detection)
  let isGitRepo = false;
  let branch: string | null = null;
  let dirtyFileCount = 0;
  let activeWorktrees = 0;
  let staleWorktrees = 0;

  if (input.localCwd && fs.existsSync(input.localCwd)) {
    const [branchOut, statusOut, wtOut] = await Promise.all([
      runQuickGit(input.localCwd, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runQuickGit(input.localCwd, ["status", "--short"]),
      runQuickGit(input.localCwd, ["worktree", "list", "--porcelain"]),
    ]);
    if (branchOut !== null) {
      isGitRepo = true;
      branch = branchOut || null;
      dirtyFileCount = statusOut
        ? statusOut
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean).length
        : 0;
      if (wtOut) {
        const blocks = wtOut.split(/\r?\n\r?\n/);
        for (const blk of blocks) {
          const wtLine = blk.split(/\r?\n/).find((l) => l.startsWith("worktree "));
          const brLine = blk.split(/\r?\n/).find((l) => l.startsWith("branch "));
          if (!wtLine) continue;
          const wtPath = wtLine.slice("worktree ".length).trim();
          const wtBranch = brLine ? brLine.slice("branch refs/heads/".length).trim() : "";
          if (!wtPath.includes(".bitter-worktrees") || !wtBranch.startsWith("bitter-workflow/")) {
            continue;
          }
          activeWorktrees += 1;
          const norm = normalizeWorktreePathKey(wtPath);
          if (!globalActiveWorkflowWorktrees.has(norm)) {
            staleWorktrees += 1;
          }
        }
      }
    }
  }

  const agentStats = readRecentTraceStats(windowDays, input.baseDataDir);

  const result: EngineeringHealthMetrics = {
    generatedAt: Date.now(),
    windowDays,
    repo: {
      isGitRepo,
      branch,
      dirtyFileCount,
      activeWorktrees,
      staleWorktrees,
    },
    board: {
      backlog,
      inProgress,
      inReview,
      done,
      blocked,
      pendingApprovals,
      activeRuns,
      mergedRuns,
      bugsCaughtByReviewer,
    },
    agent: agentStats,
  };

  if (!input.baseDataDir) {
    gMetricsCache.__bitterEngMetricsCache?.set(cacheKey, {
      expiresAt: Date.now() + METRICS_CACHE_TTL_MS,
      value: result,
    });
  }
  return result;
}
