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
import { getProviderConcurrencyLimit, getProviderIdFromModel, resolveSubagentPreset, resolveSessionSubagentModelChain } from "./routing";
import { runSingleSubagent } from "./runner";
import {
  DelegationBudgetPool,
  resolveChildPermissions,
  type DelegationRole,
} from "./delegation";
import {
  TeamBudgetLedger,
  type TeamBudgetConfig,
} from "./team-budget";
import { resolveAgentSpawnContext } from "@/lib/workforce/agent-profiles";
import {
  materializeAuthorizedWaveBaseline,
  parsePatchTouchedPaths,
  recordIntegratedWaveOutput,
} from "./wave-manifest";

function presetToRole(preset: SubagentTaskSpec["preset"], allowWrite?: boolean): DelegationRole {
  if (preset === "reviewer") return "reviewer";
  if (preset === "verifier") return "verifier";
  if (preset === "coder" || allowWrite) return "implementer";
  return "explorer";
}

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
  allowMutations?: boolean;
  isPlanMode?: boolean;
  allowedTargets?: string[];
  forbiddenTargets?: string[];
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  liveModels?: AvailableModel[];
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
  if (sess.agentProfileId && sess.ownerId) {
    const profileCheck = resolveAgentSpawnContext({
      agentId: sess.agentProfileId,
      ownerId: sess.ownerId,
      workspaceRoot: sess.localCwd,
      activeUserInstruction: params.message,
      parentPolicy: {
        allowWrite:
          typeof params.allowMutations === "boolean"
            ? params.allowMutations && sess.allowWrite
            : sess.allowMutations && sess.allowWrite,
        allowVerify: !params.isPlanMode,
        allowShell:
          typeof params.allowMutations === "boolean"
            ? params.allowMutations && sess.allowWrite
            : sess.allowMutations && sess.allowWrite,
        isPlanOnly: Boolean(params.isPlanMode),
        forbiddenTargets: params.forbiddenTargets,
      },
      requestedTargets: params.allowedTargets,
      baseDataDir: sess.workforceDataDir,
    });
    if (!profileCheck.ok) {
      return {
        id: sess.id,
        role: sess.role,
        prompt: params.message,
        status: "failed",
        stepsCount: 0,
        summary: `Resume rejected: ${profileCheck.error}`,
        error: profileCheck.error,
      };
    }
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

  const liveAllowMutations =
    typeof params.allowMutations === "boolean"
      ? params.allowMutations && sess.allowMutations
      : sess.allowMutations;
  const effectivePerms = resolveChildPermissions({
    role: presetToRole(sess.preset, sess.allowWrite),
    parent: {
      allowWrite: liveAllowMutations && sess.allowWrite,
      allowVerify: !params.isPlanMode,
      allowShell: liveAllowMutations && sess.allowWrite,
      isPlanOnly: Boolean(params.isPlanMode),
      allowedTargets: params.allowedTargets,
      forbiddenTargets: params.forbiddenTargets,
    },
    requestedTargets: params.allowedTargets,
  });

  return runSingleSubagent({
    spec: {
      role: sess.role,
      preset: sess.preset,
      allowWrite: effectivePerms.canWrite,
      prompt: params.message,
      ...(effectivePerms.allowedTargets.length > 0
        ? { allowedTargets: effectivePerms.allowedTargets }
        : {}),
      ...(effectivePerms.forbiddenTargets.length > 0
        ? { forbiddenTargets: effectivePerms.forbiddenTargets }
        : {}),
    },
    modelChain: sess.modelChain,
    liveModels: params.liveModels,
    pinnedModel: sess.pinnedModel ?? null,
    routingMode: sess.routingMode,
    allowCrossProviderFallback: sess.allowCrossProviderFallback,
    allowedFallbackModels: sess.allowedFallbackModels,
    canUseLocalFs: sess.canUseLocalFs,
    localCwd: sess.localCwd,
    allowMutations: effectivePerms.canWrite,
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
    baselineIncludePaths?: string[];
    onBeforeBaselineCopy?: (relPath: string) => void;
  }
): Promise<
  SubagentRunResult & {
    mergedBack?: boolean;
    patchBytes?: number;
    mergeConflict?: string;
    integratedFiles?: string[];
    baselineErrorCode?: string;
  }
> {
  const t0 = Date.now();
  const wantsWrite = Boolean(opts.spec.allowWrite && opts.allowMutations);
  const failIsolation = (reason: string) => ({
    id: opts.reuseId || `subwt_err_${randomUUID().slice(0, 8)}`,
    role: opts.spec.role.trim() || "Worktree Coder",
    prompt: opts.spec.prompt.trim(),
    status: "failed" as const,
    stepsCount: 0,
    summary: `isolation_unavailable: ${reason}`,
    error: `isolation_unavailable: ${reason}`,
    durationMs: Date.now() - t0,
    mergedBack: false,
    patchBytes: 0,
  });

  const topRes = runGitSafe(opts.localCwd, ["rev-parse", "--show-toplevel"]);
  if (!topRes.ok || !topRes.stdout.trim()) {
    if (wantsWrite || opts.spec.workspace === "worktree") {
      return failIsolation("Workspace is not a Git repository; refusing to run isolated writer in parent directory.");
    }
    return runSingleSubagent(opts);
  }

  const repoRoot = topRes.stdout.trim();
  const headCheck = runGitSafe(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  if (!headCheck.ok || !headCheck.stdout.trim()) {
    if (wantsWrite || opts.spec.workspace === "worktree") {
      return failIsolation("Git repository has no HEAD commit; refusing to run isolated writer in parent directory.");
    }
    return runSingleSubagent(opts);
  }

  const wtId = `subwt_${randomUUID().slice(0, 8)}`;
  const wtDir = path.join(os.tmpdir(), `bitter-${wtId}`);

  const addRes = await withRepoGitLock(repoRoot, () =>
    runGitSafe(repoRoot, ["worktree", "add", "--detach", wtDir, "HEAD"])
  );
  if (!addRes.ok) {
    if (wantsWrite || opts.spec.workspace === "worktree") {
      return failIsolation(
        `Failed to create isolated Git worktree (${(addRes.stderr || "git worktree add failed").slice(0, 180)}).`
      );
    }
    return runSingleSubagent(opts);
  }

  const relSub = path.relative(repoRoot, path.resolve(opts.localCwd));
  const wtEffectiveCwd =
    relSub && !relSub.startsWith("..") && !path.isAbsolute(relSub) ? path.join(wtDir, relSub) : wtDir;

  let subRes: SubagentRunResult | null = null;
  let patchText = "";
  let baselineFailure: { code: string; error: string } | null = null;

  try {
    // Replicate parent working-tree tracked changes AND authorized prior-wave new/modified files
    // into detached temp worktree so dependent waves (R3, T6, T7) observe authorized outputs
    // without leaking arbitrary user untracked files, secrets, or escaping symlinks.
    const parentDiff = await withRepoGitLock(repoRoot, () => runGitSafe(repoRoot, ["diff", "--binary", "HEAD"]));
    let baselineChanged = false;
    if (parentDiff.ok && parentDiff.stdout.trim()) {
      const basePatchFile = path.join(os.tmpdir(), `bitter-base-${wtId}.patch`);
      try {
        fs.writeFileSync(basePatchFile, parentDiff.stdout, "utf8");
        const appliedBase = runGitSafe(wtDir, ["apply", "--whitespace=nowarn", basePatchFile]);
        if (!appliedBase.ok) {
          baselineFailure = {
            code: "baseline_patch_failed",
            error: `Failed to replicate parent tracked diff into worktree (${(appliedBase.stderr || "git apply failed").slice(0, 180)}).`,
          };
        } else {
          baselineChanged = true;
        }
      } finally {
        try {
          fs.rmSync(basePatchFile, { force: true });
        } catch {
          // ignore
        }
      }
    }

    if (!baselineFailure) {
      const waveBaseline = await withRepoGitLock(repoRoot, () =>
        materializeAuthorizedWaveBaseline({
          repoRoot,
          wtDir,
          explicitIncludePaths: opts.baselineIncludePaths,
          onBeforeEntryCopy: opts.onBeforeBaselineCopy,
        })
      );
      if (!waveBaseline.ok) {
        baselineFailure = { code: waveBaseline.code, error: waveBaseline.error };
      } else if (
        waveBaseline.materializedPaths.length > 0 ||
        waveBaseline.deletedPaths.length > 0
      ) {
        baselineChanged = true;
      }
    }

    if (!baselineFailure && baselineChanged) {
      const addBase = runGitSafe(wtDir, ["add", "-A"]);
      const commitBase = addBase.ok
        ? runGitSafe(wtDir, [
            "-c",
            "user.name=Bitter Baseline",
            "-c",
            "user.email=baseline@bitter.local",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "worktree-baseline",
          ])
        : addBase;
      if (!commitBase.ok) {
        baselineFailure = {
          code: "baseline_commit_failed",
          error: `Failed to freeze private worktree baseline (${(commitBase.stderr || "git commit failed").slice(0, 180)}).`,
        };
      }
    }

    if (!baselineFailure) {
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
    }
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

  if (baselineFailure || !subRes) {
    return {
      ...failIsolation(baselineFailure?.error || "Baseline preparation failed."),
      baselineErrorCode: baselineFailure?.code || "baseline_failed",
    };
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
      const touched = parsePatchTouchedPaths(patchText);
      recordIntegratedWaveOutput({
        repoRoot,
        taskId: subRes.id,
        owner: subRes.role,
        touched,
      });
      return {
        ...subRes,
        summary: compressSubagentOutput(`${subRes.summary}\n[Worktree patch merged cleanly into main repo (${patchText.length} bytes)]`),
        mergedBack: true,
        patchBytes: patchText.length,
        integratedFiles: touched.map((t) => t.relPath),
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
  isPlanMode?: boolean;
  routingMode?: import("./types").SubagentRoutingMode;
  parentSelectedModel?: string | null;
  parentActiveModel?: string | null;
  roleModels?: Partial<Record<import("./types").SubagentRoleKey, string>>;
  parentGroupId?: string;
  pinnedModel?: string | null;
  allowCrossProviderFallback?: boolean;
  allowedFallbackModels?: string[];
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  maxTokens?: number;
  maxConcurrency?: number;
  budgetPool?: DelegationBudgetPool;
  teamBudget?: TeamBudgetLedger;
  parentBudgetConfig?: TeamBudgetConfig;
  onGroupUpdate?: (agents: SubagentRunResult[]) => void;
}): Promise<SubagentRunResult[]> {
  const bounded = params.tasks.slice(0, MAX_PARALLEL_SUBAGENTS);
  const planLocked = Boolean(params.isPlanMode || params.teamBudget?.isPlanMode || params.parentBudgetConfig?.isPlanMode);
  const effectiveAllowMutations = planLocked ? false : params.allowMutations;
  const effectivePinnedModel = params.pinnedModel ?? params.teamBudget?.pinnedModel ?? params.parentBudgetConfig?.pinnedModel ?? null;
  const ledger =
    params.teamBudget ??
    (params.parentBudgetConfig ? new TeamBudgetLedger({ ...params.parentBudgetConfig, isPlanMode: planLocked }) : null);

  const contextWindowByModel = new Map<string, number>();
  for (const m of params.liveModels ?? []) {
    if (typeof m.contextWindow === "number" && Number.isFinite(m.contextWindow) && m.contextWindow > 0) {
      contextWindowByModel.set(m.id, m.contextWindow);
    }
  }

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
  const dispatchPlan = ledger
    ? ledger.planDispatch({
        requestedChildren: bounded.length,
        requestedConcurrency: params.maxConcurrency ?? SUBAGENT_CONCURRENCY_LIMIT,
      })
    : null;

  if (dispatchPlan && !dispatchPlan.ok) {
    for (let i = 0; i < bounded.length; i++) {
      const spec = bounded[i];
      const blocked: SubagentRunResult = {
        id: `budget_blocked_${i}`,
        role: spec.role.trim() || `Sub-Agent ${i + 1}`,
        prompt: spec.prompt.trim(),
        status: "failed",
        stepsCount: 0,
        summary: dispatchPlan.blockedReason || "Blocked by parent team budget reserve.",
        error: dispatchPlan.blockedReason || "Team budget exhausted",
      };
      snapshots[i] = blocked;
      results[i] = blocked;
    }
    params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));
    return results;
  }

  const allowedDispatchCount = dispatchPlan ? dispatchPlan.allowedChildren : bounded.length;
  const perChildAllowance = dispatchPlan ? dispatchPlan.perChildTokens : undefined;
  const perChildCostAllowance = dispatchPlan?.perChildCostUsd ?? 0;

  // Mark any children trimmed by fan-out reduction cleanly before launching workers
  for (let i = allowedDispatchCount; i < bounded.length; i++) {
    const spec = bounded[i];
    const scaled: SubagentRunResult = {
      id: `budget_deferred_${i}`,
      role: spec.role.trim() || `Sub-Agent ${i + 1}`,
      prompt: spec.prompt.trim(),
      status: "failed",
      stepsCount: 0,
      summary: `Deferred by parent team budget fan-out cap (${allowedDispatchCount}/${bounded.length} children permitted).`,
      error: "Fan-out reduced by parent team budget",
    };
    snapshots[i] = scaled;
    results[i] = scaled;
  }

  const targetCount = Math.min(bounded.length, allowedDispatchCount);
  const globalConcurrency = Math.max(
    1,
    Math.min(
      targetCount || 1,
      dispatchPlan ? dispatchPlan.recommendedConcurrency : (params.maxConcurrency ?? SUBAGENT_CONCURRENCY_LIMIT)
    )
  );
  // Per-provider concurrency gates (R07): single-session CLI daemons stay serialized (1), API providers cap at 2.
  const providerActive = new Map<string, number>();
  const providerWaiters = new Map<string, Array<() => void>>();
  const acquireProviderSlot = async (
    modelId: string | undefined,
    signal: AbortSignal,
    readOnly = false
  ): Promise<void> => {
    const provider = getProviderIdFromModel(modelId);
    const cap = Math.min(globalConcurrency, getProviderConcurrencyLimit(modelId, { readOnly }));
    while ((providerActive.get(provider) ?? 0) >= cap) {
      if (signal.aborted) throw new Error("Aborted while waiting for provider slot");
      await new Promise<void>((resolve) => {
        const list = providerWaiters.get(provider) ?? [];
        const onAbort = () => {
          const cur = providerWaiters.get(provider);
          if (cur) {
            const idx = cur.indexOf(wake);
            if (idx >= 0) cur.splice(idx, 1);
          }
          resolve();
        };
        const wake = () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        list.push(wake);
        providerWaiters.set(provider, list);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (signal.aborted) throw new Error("Aborted while waiting for provider slot");
    providerActive.set(provider, (providerActive.get(provider) ?? 0) + 1);
  };
  const releaseProviderSlot = (modelId: string | undefined): void => {
    const provider = getProviderIdFromModel(modelId);
    const next = Math.max(0, (providerActive.get(provider) ?? 1) - 1);
    providerActive.set(provider, next);
    const waiters = providerWaiters.get(provider);
    if (waiters && waiters.length > 0) {
      const wake = waiters.shift()!;
      wake();
    }
  };
  let nextIdx = 0;

  const runWorker = async () => {
    while (nextIdx < targetCount) {
      const idx = nextIdx++;
      const spec = bounded[idx];
      if (params.signal.aborted) {
        const cancelledRes: SubagentRunResult = {
          id: `cancelled_${idx}`,
          ...(params.parentGroupId ? { groupId: params.parentGroupId } : {}),
          role: spec.role.trim() || `Sub-Agent ${idx + 1}`,
          prompt: spec.prompt.trim(),
          status: "failed",
          failureKind: "aborted",
          stepsCount: 0,
          summary: "Cancelled before dispatch.",
          error: "Aborted before dispatch",
        };
        snapshots[idx] = cancelledRes;
        results[idx] = cancelledRes;
        continue;
      }

      const leaseId = `child_${idx}`;
      if (params.budgetPool) {
        const reserveRes = params.budgetPool.reserve(leaseId, Math.max(1, params.maxSteps ?? 4));
        if (!reserveRes.ok) {
          const budgetRes: SubagentRunResult = {
            id: `budget_blocked_${idx}`,
            role: spec.role.trim() || `Sub-Agent ${idx + 1}`,
            prompt: spec.prompt.trim(),
            status: "failed",
            failureKind: "budget",
            stepsCount: 0,
            summary: reserveRes.reason || "Parent delegation budget exhausted.",
            error: reserveRes.reason || "Budget exhausted",
          };
          snapshots[idx] = budgetRes;
          results[idx] = budgetRes;
          continue;
        }
      }

      const preset = resolveSubagentPreset(spec.role, spec.preset);
      const wantsWrite = !planLocked && Boolean(spec.allowWrite && effectiveAllowMutations);
      const taskPinnedModel = spec.pinnedModel ?? effectivePinnedModel;
      const taskRoutingMode = spec.routingMode ?? params.routingMode ?? "inherit_parent";
      const taskAllowCross = spec.allowCrossProviderFallback ?? params.allowCrossProviderFallback;
      const taskAllowedFallbacks = spec.allowedFallbackModels ?? params.allowedFallbackModels;
      const resolvedChain =
        taskPinnedModel
          ? { mode: taskRoutingMode, modelChain: [taskPinnedModel] }
          : spec.modelChainOverride && spec.modelChainOverride.length > 0
            ? { mode: taskRoutingMode, modelChain: spec.modelChainOverride }
            : resolveSessionSubagentModelChain({
                mode: taskRoutingMode,
                preset,
                allowWrite: wantsWrite,
                parentSelectedModel: params.parentSelectedModel,
                parentActiveModel: params.parentActiveModel,
                roleModels: params.roleModels,
                allowCrossProviderFallback: taskAllowCross,
                allowedFallbackModels: taskAllowedFallbacks,
                liveModels: params.liveModels ?? [],
                fallbackChain:
                  preset === "coder" || wantsWrite
                    ? (params.smartModelChain ?? params.modelChain)
                    : params.modelChain,
              });
      const effectiveChain = resolvedChain.modelChain;

      let childReservationId: string | undefined;
      let childMaxTokens = params.maxTokens;
      if (ledger && typeof perChildAllowance === "number") {
        const reserved = ledger.reserveChild({
          childId: leaseId,
          requestedTokens: perChildAllowance,
          requestedCostUsd: perChildCostAllowance,
          modelRequested: effectiveChain[0] ?? null,
        });
        if (!reserved.ok) {
          if (params.budgetPool) params.budgetPool.release(leaseId, 0);
          const budgetRes: SubagentRunResult = {
            id: `budget_blocked_${idx}`,
            role: spec.role.trim() || `Sub-Agent ${idx + 1}`,
            prompt: spec.prompt.trim(),
            status: "failed",
            failureKind: "budget",
            stepsCount: 0,
            summary: reserved.reason,
            error: reserved.reason,
          };
          snapshots[idx] = budgetRes;
          results[idx] = budgetRes;
          continue;
        }
        childReservationId = reserved.reservation.reservationId;
        childMaxTokens =
          typeof childMaxTokens === "number"
            ? Math.min(childMaxTokens, reserved.reservation.reservedTokens)
            : reserved.reservation.reservedTokens;
      }

      const waitStart = Date.now();
      let acquiredSlot = false;
      let res: SubagentRunResult;
      try {
        await acquireProviderSlot(effectiveChain[0], params.signal, !wantsWrite);
        acquiredSlot = true;
        const queueWaitMs = Date.now() - waitStart;
        const commonOpts: RunSubagentOptions = {
          spec: planLocked ? { ...spec, allowWrite: false } : spec,
          modelChain: effectiveChain,
          liveModels: params.liveModels,
          routingMode: resolvedChain.mode,
          parentGroupId: params.parentGroupId,
          queueWaitMs,
          canUseLocalFs: params.canUseLocalFs,
          localCwd: params.localCwd,
          allowMutations: effectiveAllowMutations,
          isPlanMode: planLocked,
          pinnedModel: taskPinnedModel,
          allowCrossProviderFallback: taskAllowCross,
          allowedFallbackModels: taskAllowedFallbacks,
          contextWindowByModel: contextWindowByModel.size > 0 ? contextWindowByModel : undefined,
          teamBudget: ledger ?? undefined,
          reservationId: childReservationId,
          fileMap: params.fileMap,
          signal: params.signal,
          checkpointId: params.checkpointId,
          checkpointOwner: params.checkpointOwner,
          maxSteps: params.maxSteps,
          perStepTimeoutMs: params.perStepTimeoutMs,
          maxTokens: childMaxTokens,
          onProgress: (update) => {
            snapshots[idx] = update;
            params.onGroupUpdate?.(snapshots.map((s) => ({ ...s })));
          },
        };
        res =
          spec.workspace === "worktree" && wantsWrite && params.canUseLocalFs
            ? await runWorktreeIsolatedSubagent(commonOpts)
            : await runSingleSubagent(commonOpts);
      } catch (err) {
        res = {
          id: `cancelled_${idx}`,
          ...(params.parentGroupId ? { groupId: params.parentGroupId } : {}),
          role: spec.role.trim() || `Sub-Agent ${idx + 1}`,
          prompt: spec.prompt.trim(),
          status: "failed",
          failureKind: params.signal.aborted ? "aborted" : "unknown",
          queueWaitMs: Date.now() - waitStart,
          stepsCount: 0,
          summary: params.signal.aborted ? "Cancelled before dispatch." : (err instanceof Error ? err.message : String(err)),
          error: params.signal.aborted ? "Aborted before dispatch" : (err instanceof Error ? err.message : String(err)),
        };
      } finally {
        if (acquiredSlot) releaseProviderSlot(effectiveChain[0]);
        if (params.budgetPool) {
          params.budgetPool.release(leaseId, Math.max(0, snapshots[idx]?.stepsCount ?? 1));
        }
        if (ledger && childReservationId && !params.signal.aborted) {
          ledger.releaseReservation(childReservationId, snapshots[idx]?.status === "done" ? "completed" : "failed");
        }
      }
      snapshots[idx] = res;
      results[idx] = res;
    }
  };

  await Promise.all(Array.from({ length: globalConcurrency }, () => runWorker()));
  return results;
}
