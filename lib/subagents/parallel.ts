import "server-only";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "crypto";
import type { CheckpointOwner } from "@/lib/checkpoints";
import type { AvailableModel } from "@/lib/models";
import type { SubagentRunResult } from "@/lib/types";
import {
  MAX_PARALLEL_SUBAGENTS,
  SUBAGENT_CONCURRENCY_LIMIT,
  type PersistedSubagentSession,
  type RunSubagentOptions,
  type SubagentTaskSpec,
} from "./types";
import { compressSubagentOutput, getSubagentSession, saveSubagentSession } from "./sessions";
import { resolveSubagentPreset, resolveTieredSubagentModelChain } from "./routing";
import { runSingleSubagent } from "./runner";

function runGitSafe(cwd: string, args: string[], timeoutMs = 20_000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    return { ok: true, stdout: stdout || "", stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: String(e.stdout || ""), stderr: String(e.stderr || e.message || "git error") };
  }
}

const worktreeGitLocks = new Map<string, Promise<unknown>>();

async function withRepoGitLock<T>(repoRoot: string, fn: () => Promise<T> | T): Promise<T> {
  const key = path.resolve(repoRoot).toLowerCase();
  const prev = worktreeGitLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  worktreeGitLocks.set(key, tail);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (worktreeGitLocks.get(key) === tail) worktreeGitLocks.delete(key);
  }
}

export async function resumeSubagentSession(params: {
  subagentId: string;
  message: string;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  onProgress?: (update: SubagentRunResult) => void;
  runnerOverride?: (session: PersistedSubagentSession, message: string) => Promise<string>;
}): Promise<SubagentRunResult> {
  const sess = getSubagentSession(params.subagentId);
  if (!sess) {
    return {
      id: params.subagentId,
      role: "Unknown Sub-Agent",
      prompt: params.message,
      status: "failed",
      stepsCount: 0,
      summary: `Sub-agent session "${params.subagentId}" not found or expired.`,
      error: "Session not found",
    };
  }
  if (params.runnerOverride) {
    const t0 = Date.now();
    const reply = compressSubagentOutput(await params.runnerOverride(sess, params.message));
    sess.messages.push({ role: "user", content: params.message });
    sess.messages.push({ role: "assistant", content: reply });
    saveSubagentSession(sess);
    return {
      id: sess.id,
      role: sess.role,
      prompt: params.message,
      status: "done",
      stepsCount: 1,
      summary: reply,
      durationMs: Date.now() - t0,
    };
  }

  return runSingleSubagent({
    spec: { role: sess.role, preset: sess.preset, allowWrite: sess.allowWrite, prompt: params.message },
    modelChain: sess.modelChain,
    canUseLocalFs: sess.canUseLocalFs,
    localCwd: sess.localCwd,
    allowMutations: sess.allowMutations,
    fileMap: params.fileMap,
    signal: params.signal,
    checkpointId: params.checkpointId,
    checkpointOwner: params.checkpointOwner,
    maxSteps: params.maxSteps ?? 6,
    perStepTimeoutMs: params.perStepTimeoutMs,
    reuseId: sess.id,
    existingMessages: sess.messages,
    onProgress: params.onProgress,
  });
}

export async function runWorktreeIsolatedSubagent(
  opts: RunSubagentOptions & {
    worktreeRunnerOverride?: (worktreeDir: string) => Promise<{ status: "done" | "failed"; summary: string }>;
  }
): Promise<SubagentRunResult & { mergedBack?: boolean; patchBytes?: number; mergeConflict?: string }> {
  const t0 = Date.now();
  const topRes = runGitSafe(opts.localCwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok || !topRes.stdout.trim()) return runSingleSubagent(opts);

  const repoRoot = topRes.stdout.trim();
  const wtId = `subwt_${randomUUID().slice(0, 8)}`;
  const wtDir = path.join(os.tmpdir(), `bitter-${wtId}`);

  const addRes = await withRepoGitLock(repoRoot, () =>
    runGitSafe(repoRoot, ["worktree", "add", "--detach", wtDir, "HEAD"])
  );
  if (!addRes.ok) return runSingleSubagent(opts);

  const relSub = path.relative(repoRoot, path.resolve(opts.localCwd));
  const wtEffectiveCwd =
    relSub && !relSub.startsWith("..") && !path.isAbsolute(relSub) ? path.join(wtDir, relSub) : wtDir;

  let subRes: SubagentRunResult;
  let patchText = "";
  try {
    if (opts.worktreeRunnerOverride) {
      const ov = await opts.worktreeRunnerOverride(wtDir);
      subRes = {
        id: opts.reuseId || wtId,
        role: opts.spec.role.trim() || "Worktree Coder",
        prompt: opts.spec.prompt.trim(),
        status: ov.status,
        stepsCount: 1,
        summary: compressSubagentOutput(ov.summary),
        durationMs: Date.now() - t0,
      };
    } else {
      subRes = await runSingleSubagent({ ...opts, localCwd: wtEffectiveCwd, persistLocalCwd: opts.localCwd });
    }

    runGitSafe(wtDir, ["add", "-N", "."]);
    const diffRes = runGitSafe(wtDir, ["diff", "--binary", "HEAD"]);
    if (diffRes.ok && diffRes.stdout.trim()) patchText = diffRes.stdout;
  } finally {
    await withRepoGitLock(repoRoot, () => {
      runGitSafe(repoRoot, ["worktree", "remove", "--force", wtDir]);
      runGitSafe(repoRoot, ["worktree", "prune"]);
    });
    try {
      if (fs.existsSync(wtDir)) fs.rmSync(wtDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race
    }
  }

  if (opts.signal.aborted) {
    return {
      ...subRes,
      status: "failed",
      error: subRes.error || "Sub-agent aborted before applying worktree patch",
      summary: compressSubagentOutput(`${subRes.summary || "Sub-agent stopped."}\n[Aborted before worktree apply]`),
      mergedBack: false,
      patchBytes: 0,
    };
  }

  if (!patchText || subRes.status !== "done") {
    return { ...subRes, mergedBack: false, patchBytes: 0 };
  }

  const patchFile = path.join(os.tmpdir(), `bitter-${wtId}.patch`);
  try {
    fs.writeFileSync(patchFile, patchText, "utf8");
    const applyOutcome = await withRepoGitLock(repoRoot, () => {
      if (opts.signal.aborted) {
        return { ok: false as const, aborted: true as const, stderr: "Aborted before patch apply" };
      }
      // Atomic preflight: check clean applicability first without mutating parent index or working tree.
      // Never use `git apply --3way`, which pollutes staged index entries with unmerged conflict markers.
      const checkRes = runGitSafe(repoRoot, ["apply", "--check", "--whitespace=nowarn", patchFile]);
      if (!checkRes.ok) {
        return { ok: false as const, aborted: false as const, stderr: checkRes.stderr || "Patch conflict against parent workspace" };
      }
      const applyRes = runGitSafe(repoRoot, ["apply", "--whitespace=nowarn", patchFile]);
      return applyRes.ok
        ? { ok: true as const, aborted: false as const, stderr: "" }
        : { ok: false as const, aborted: false as const, stderr: applyRes.stderr || "Patch apply failed" };
    });
    if (applyOutcome.ok) {
      return {
        ...subRes,
        summary: compressSubagentOutput(`${subRes.summary}\n[Worktree patch merged cleanly into main repo (${patchText.length} bytes)]`),
        mergedBack: true,
        patchBytes: patchText.length,
      };
    }
    return {
      ...subRes,
      status: "failed",
      error: applyOutcome.aborted
        ? "Sub-agent aborted before applying worktree patch"
        : `Worktree merge conflict: ${applyOutcome.stderr.slice(0, 220)}`,
      mergedBack: false,
      patchBytes: patchText.length,
      ...(applyOutcome.aborted ? {} : { mergeConflict: applyOutcome.stderr.slice(0, 300) }),
      summary: compressSubagentOutput(
        applyOutcome.aborted
          ? `${subRes.summary}\n[Aborted before worktree apply]`
          : `${subRes.summary}\n[Worktree merge conflict — parent workspace preserved untouched: ${applyOutcome.stderr.slice(0, 220)}]`
      ),
    };
  } finally {
    try {
      fs.rmSync(patchFile, { force: true });
    } catch {
      // Ignore
    }
  }
}

export async function runParallelSubagents(params: {
  tasks: SubagentTaskSpec[];
  modelChain: string[];
  liveModels?: AvailableModel[];
  smartModelChain?: string[];
  canUseLocalFs: boolean;
  localCwd: string;
  allowMutations: boolean;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  maxConcurrency?: number;
  onGroupUpdate?: (agents: SubagentRunResult[]) => void;
}): Promise<SubagentRunResult[]> {
  const bounded = params.tasks.slice(0, MAX_PARALLEL_SUBAGENTS);
  const snapshots: SubagentRunResult[] = bounded.map((t, i) => ({
    id: `pending_${i}`,
    role: t.role.trim() || `Sub-Agent ${i + 1}`,
    prompt: t.prompt.trim(),
    status: "running",
    stepsCount: 0,
    summary: "",
  }));

  params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));

  const results: SubagentRunResult[] = new Array(bounded.length);
  const concurrency = Math.max(1, Math.min(bounded.length || 1, params.maxConcurrency ?? SUBAGENT_CONCURRENCY_LIMIT));
  let nextIdx = 0;

  const runWorker = async () => {
    while (nextIdx < bounded.length) {
      const idx = nextIdx++;
      const spec = bounded[idx];
      const preset = resolveSubagentPreset(spec.role, spec.preset);
      const wantsWrite = Boolean(spec.allowWrite && params.allowMutations);
      const effectiveChain =
        spec.modelChainOverride && spec.modelChainOverride.length > 0
          ? spec.modelChainOverride
          : params.liveModels && params.liveModels.length > 0
            ? resolveTieredSubagentModelChain({
                preset,
                allowWrite: wantsWrite,
                liveModels: params.liveModels,
                fallbackChain: preset === "coder" || wantsWrite ? (params.smartModelChain ?? params.modelChain) : params.modelChain,
              }).modelChain
            : params.modelChain;

      const commonOpts: RunSubagentOptions = {
        spec,
        modelChain: effectiveChain,
        canUseLocalFs: params.canUseLocalFs,
        localCwd: params.localCwd,
        allowMutations: params.allowMutations,
        fileMap: params.fileMap,
        signal: params.signal,
        checkpointId: params.checkpointId,
        checkpointOwner: params.checkpointOwner,
        maxSteps: params.maxSteps,
        perStepTimeoutMs: params.perStepTimeoutMs,
        onProgress: (update) => {
          snapshots[idx] = update;
          params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));
        },
      };

      const res =
        spec.workspace === "worktree" && wantsWrite && params.canUseLocalFs
          ? await runWorktreeIsolatedSubagent(commonOpts)
          : await runSingleSubagent(commonOpts);
      snapshots[idx] = res;
      results[idx] = res;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
  return results;
}
