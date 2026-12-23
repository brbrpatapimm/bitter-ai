import "server-only";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { fetchLiveModels } from "@/lib/llm";
import { resolveModelChain } from "@/lib/models";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { runSingleSubagent } from "@/lib/subagents";
import type { BackgroundAgentSession } from "@/lib/types";
import {
  type InternalBackgroundJob,
  createIsolatedWorktree,
  ensureInitialized,
  inspectWorktreeChanges,
  removeIsolatedWorktree,
  resolveGitRoot,
  runGit,
  runtimeState,
  updateJobInStore,
  writeJobsRaw,
} from "@/lib/background-jobs/store-and-git";
import {
  claimJobAtomically,
  heartbeatJobLease,
  JobInterruptScope,
  transitionJobTerminal,
} from "@/lib/background-jobs/job-lease-coordinator";
import {
  emitStoppedEvent,
  emitTerminalEvent,
  emitToolEffectEvent,
  emitTurnStartedEvent,
  type TimelineProducerContext,
} from "@/lib/workflow/timeline-producer";
import {
  getSharedResourceScheduler,
  type RuntimeResourceSnapshot,
} from "@/lib/perf/resource-budgets";

const PROCESS_WORKER_ID = `bg_worker_${process.pid}`;

export function getBackgroundResourceSnapshot(): RuntimeResourceSnapshot {
  return getSharedResourceScheduler().snapshot();
}

function isTerminalJobStatus(status: BackgroundAgentSession["status"]): boolean {
  return status === "completed" || status === "error" || status === "stopped";
}

export function listBackgroundJobs(): BackgroundAgentSession[] {
  return ensureInitialized().map((j) => ({
    key: j.key, serverJobId: j.key, conversationId: j.conversationId,
    workspaceId: j.workspaceId, workspaceName: j.workspaceName, title: j.title,
    prompt: j.prompt, status: j.status, startedAt: j.startedAt, updatedAt: j.updatedAt,
    finishedAt: j.finishedAt, modelUsed: j.modelUsed, latestStep: j.latestStep,
    stepsCount: j.stepsCount, preview: j.preview, fullOutput: j.fullOutput,
    error: j.error, unread: j.unread, useWorktree: j.useWorktree,
    worktreePath: j.worktreePath, worktreeBranch: j.worktreeBranch,
    worktreeState: j.worktreeState ?? "none",
    changedFiles: j.changedFiles ?? [], diffPreview: j.diffPreview ?? null,
    generation: j.generation ?? 1,
    attempt: j.attempt ?? 1,
    revision: j.revision ?? 1,
    lifecycleState:
      j.lifecycleState ??
      (j.status === "queued"
        ? "queued"
        : j.status === "running"
          ? "active"
          : j.status === "completed"
            ? "completed"
            : j.status === "stopped"
              ? j.userCancelled
                ? "failed"
                : "interrupted"
              : "failed"),
    userCancelled: Boolean(j.userCancelled),
    lastHeartbeatAt: j.lastHeartbeatAt ?? j.updatedAt,
  }));
}

export function enqueueBackgroundJob(input: {
  workspaceId: string;
  workspaceName: string;
  prompt: string;
  localCwd?: string | null;
  modelPreset?: string;
  useWorktree?: boolean;
  conversationId?: string | null;
}): BackgroundAgentSession {
  const jobs = ensureInitialized();
  const id = `job_${randomUUID().slice(0, 10)}`;
  const cleanPrompt = input.prompt.trim();
  const now = Date.now();
  const title = cleanPrompt.replace(/\s+/g, " ").slice(0, 64) || "Background Agent";

  const job: InternalBackgroundJob = {
    key: id, serverJobId: id, conversationId: input.conversationId ?? null,
    workspaceId: input.workspaceId, workspaceName: input.workspaceName || "Workspace",
    title, prompt: cleanPrompt, status: "queued", startedAt: now, updatedAt: now,
    modelUsed: null, latestStep: "Queued for execution...", stepsCount: 0,
    preview: "", fullOutput: null, error: null, unread: false,
    localCwd: input.localCwd ?? null, modelPreset: input.modelPreset || "balanced",
    useWorktree: Boolean(input.useWorktree), worktreePath: null, worktreeBranch: null,
    worktreeState: "none", changedFiles: [], diffPreview: null,
  };

  jobs.unshift(job);
  writeJobsRaw(jobs);
  pumpBackgroundJobQueue();
  return listBackgroundJobs().find((j) => j.key === id) ?? job;
}

export function pumpBackgroundJobQueue(): void {
  const scheduler = getSharedResourceScheduler();
  const jobs = ensureInitialized();
  const queuedCandidates = [...jobs]
    .reverse()
    .filter(
      (j) =>
        j.status === "queued" &&
        !runtimeState.runningIds.has(j.key) &&
        !scheduler.hasJob(j.key)
    );

  for (const queued of queuedCandidates) {
    const jobKey = queued.key;
    const handleId = `bg_slot_${jobKey}`;
    const admitted = scheduler.enqueue({
      jobId: jobKey,
      workspaceId: queued.workspaceId,
      workKind: "background_job",
      run: async (schedulerSignal) => {
        let generation = queued.generation ?? 1;
        let attempt = (queued.attempt ?? 0) + 1;
        try {
          const claim = claimJobAtomically({
            jobId: jobKey,
            workerId: PROCESS_WORKER_ID,
            domain: "background_job",
          });
          if (!claim.claimed || !claim.lease) {
            return;
          }
          generation = claim.lease.generation;
          attempt = claim.lease.attempt;
        } catch {
          // Fallback when SQLite unavailable in minimal mock environments
        }

        scheduler.registerHandle(handleId);
        runtimeState.runningIds.add(jobKey);
        const now = Date.now();
        updateJobInStore(jobKey, (j) => ({
          ...j,
          status: "running",
          lifecycleState: "active",
          generation,
          attempt,
          revision: (j.revision ?? 0) + 1,
          startedAt: now,
          updatedAt: now,
          lastHeartbeatAt: now,
          latestStep: "Starting autonomous background agent...",
        }));
        await runJobInternal(jobKey, generation, schedulerSignal);
      },
      dispose: () => {
        scheduler.releaseHandle(handleId);
        runtimeState.scopes.get(jobKey)?.cancel("Scheduler slot disposed");
        runtimeState.controllers.get(jobKey)?.abort("Scheduler slot disposed");
      },
    });
    if (!admitted.accepted && admitted.code !== "duplicate_job") {
      updateJobInStore(jobKey, (j) =>
        j.status === "queued"
          ? { ...j, updatedAt: Date.now(), latestStep: `Queued (backpressure: ${admitted.code})` }
          : j
      );
    }
  }
}

async function setupJobWorktree(
  jobId: string,
  job: InternalBackgroundJob,
  ac: AbortController
): Promise<{
  aborted: boolean;
  effectiveCwd: string;
  gitRoot: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
}> {
  let effectiveCwd = job.localCwd || process.cwd();
  if (!job.useWorktree || !job.localCwd) {
    return { aborted: false, effectiveCwd, gitRoot: null, worktreePath: null, worktreeBranch: null };
  }
  const gitRoot = await resolveGitRoot(job.localCwd);
  if (!gitRoot) {
    return { aborted: false, effectiveCwd, gitRoot: null, worktreePath: null, worktreeBranch: null };
  }

  updateJobInStore(jobId, (j) => ({
    ...j, gitRoot, updatedAt: Date.now(), latestStep: "Creating isolated Git worktree...",
  }));
  const wt = await createIsolatedWorktree(gitRoot, jobId);
  if (!wt.ok || !wt.worktreePath || !wt.branch) {
    return { aborted: false, effectiveCwd, gitRoot, worktreePath: null, worktreeBranch: null };
  }
  if (ac.signal.aborted || !ensureInitialized().some((j) => j.key === jobId)) {
    await removeIsolatedWorktree(gitRoot, wt.worktreePath, wt.branch);
    return { aborted: true, effectiveCwd, gitRoot, worktreePath: null, worktreeBranch: null };
  }

  const relSub = path.relative(gitRoot, path.resolve(job.localCwd));
  effectiveCwd = relSub && !relSub.startsWith("..") ? path.join(wt.worktreePath, relSub) : wt.worktreePath;
  updateJobInStore(jobId, (j) => ({
    ...j, gitRoot, worktreePath: wt.worktreePath, worktreeBranch: wt.branch,
    worktreeState: "active", updatedAt: Date.now(), latestStep: `Isolated on ${wt.branch}`,
  }));
  return { aborted: false, effectiveCwd, gitRoot, worktreePath: wt.worktreePath, worktreeBranch: wt.branch };
}

async function runJobInternal(
  jobId: string,
  generation = 1,
  externalSignal?: AbortSignal
): Promise<void> {
  const scope = new JobInterruptScope();
  const ac = new AbortController();
  const onExternalAbort = () => {
    scope.cancel("Stopped by scheduler");
    ac.abort(externalSignal?.reason ?? "Stopped by scheduler");
  };
  if (externalSignal) {
    if (externalSignal.aborted) onExternalAbort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  scope.signal.addEventListener("abort", () => ac.abort(scope.signal.reason), { once: true });
  runtimeState.scopes.set(jobId, scope);
  runtimeState.controllers.set(jobId, ac);

  const isStaleGeneration = (j: InternalBackgroundJob): boolean =>
    (typeof j.generation === "number" && j.generation !== generation) ||
    isTerminalJobStatus(j.status);

  try {
    const job = ensureInitialized().find((j) => j.key === jobId);
    if (!job || isStaleGeneration(job)) return;

    const timelineCtx: TimelineProducerContext | null =
      job.localCwd && fs.existsSync(job.localCwd)
        ? {
            ownerId: "local",
            workspaceRoot: job.localCwd,
            runId: jobId,
            taskId: job.conversationId ?? jobId,
            attempt: job.attempt ?? 1,
            generation,
          }
        : null;
    if (timelineCtx) {
      emitTurnStartedEvent(timelineCtx, {
        modelRequested: job.modelPreset || "balanced",
        summary: `Background job started: ${job.title}`,
      });
    }

    const canUseLocalFs = isLocalDesktopRuntime() && Boolean(job.localCwd && fs.existsSync(job.localCwd));
    const wtInfo = canUseLocalFs
      ? await setupJobWorktree(jobId, job, ac)
      : { aborted: false, effectiveCwd: job.localCwd || process.cwd(), gitRoot: null, worktreePath: null, worktreeBranch: null };
    if (wtInfo.aborted) return;

    let { worktreePath, worktreeBranch } = wtInfo;
    const { effectiveCwd, gitRoot } = wtInfo;

    const catalog = await fetchLiveModels();
    if (ac.signal.aborted) {
      if (worktreePath && gitRoot) await removeIsolatedWorktree(gitRoot, worktreePath, worktreeBranch);
      return;
    }

    const res = await runSingleSubagent({
      spec: { role: "Background Autonomous Agent", prompt: job.prompt, allowWrite: canUseLocalFs },
      modelChain: resolveModelChain(job.modelPreset || "balanced", catalog.models),
      canUseLocalFs, localCwd: effectiveCwd, allowMutations: canUseLocalFs,
      fileMap: new Map(), signal: ac.signal, maxSteps: 14,
      onProgress: (prog) => {
        const now = Date.now();
        try {
          heartbeatJobLease({
            jobId,
            workerId: PROCESS_WORKER_ID,
            generation,
            madeProgress: true,
            nowMs: now,
          });
        } catch {
          // Non-fatal in mock runtime
        }
        updateJobInStore(jobId, (j) => {
          if (isStaleGeneration(j)) return j;
          return {
            ...j,
            stepsCount: prog.stepsCount,
            modelUsed: prog.modelUsed || j.modelUsed,
            updatedAt: now,
            lastHeartbeatAt: now,
          };
        });
      },
      onStepLabel: (stepLabel) => {
        const now = Date.now();
        updateJobInStore(jobId, (j) => {
          if (isStaleGeneration(j)) return j;
          return { ...j, latestStep: stepLabel, updatedAt: now, lastHeartbeatAt: now };
        });
      },
    });

    let changedFiles: string[] = [];
    let diffPreview: string | null = null;
    let finalWtState: BackgroundAgentSession["worktreeState"] = worktreePath ? "active" : "none";

    if (worktreePath && gitRoot) {
      const changes = await inspectWorktreeChanges(worktreePath);
      changedFiles = changes.changedFiles;
      diffPreview = changes.diffPreview || null;
      if (changedFiles.length === 0) {
        await removeIsolatedWorktree(gitRoot, worktreePath, worktreeBranch);
        worktreePath = null;
        worktreeBranch = null;
        finalWtState = "none";
      }
    }

    const cleanSummary = (res.summary || "").trim();
    const wasAborted = ac.signal.aborted;
    const now = Date.now();
    if (timelineCtx) {
      if (changedFiles.length > 0) {
        emitToolEffectEvent(timelineCtx, {
          summary: `Background job modified ${changedFiles.length} file(s).`,
          changedFiles,
          receiptId: `bg-${jobId}-g${generation}`,
        });
      }
      if (wasAborted) {
        emitStoppedEvent(timelineCtx, { summary: "Background job stopped by user." });
      } else {
        emitTerminalEvent(timelineCtx, {
          status: res.status === "done" ? "completed" : "failed",
          reasonCode: res.status === "done" ? "background_completed" : "background_failed",
          modelActual: res.modelUsed || job.modelUsed || null,
          summary:
            res.status === "done"
              ? changedFiles.length > 0
                ? `Background job ready for review (${changedFiles.length} files changed).`
                : "Background job completed."
              : res.error || "Background job failed.",
        });
      }
    }
    try {
      transitionJobTerminal({
        jobId,
        workerId: PROCESS_WORKER_ID,
        generation,
        targetStatus: wasAborted ? "cancelled" : res.status === "done" ? "completed" : "failed",
        userCancelled: wasAborted,
        error: wasAborted ? null : res.status === "failed" ? res.error || "Background job failed" : null,
        nowMs: now,
      });
    } catch {
      // Non-fatal in mock runtime
    }
    updateJobInStore(jobId, (j) => {
      if (isStaleGeneration(j)) return j;
      return {
        ...j,
        status: wasAborted ? "stopped" : res.status === "done" ? "completed" : "error",
        lifecycleState: wasAborted
          ? "failed"
          : res.status === "done"
            ? changedFiles.length > 0
              ? "awaiting_confirmation"
              : "completed"
            : "failed",
        userCancelled: wasAborted || j.userCancelled,
        finishedAt: now,
        updatedAt: now,
        lastHeartbeatAt: now,
        modelUsed: res.modelUsed || j.modelUsed,
        stepsCount: res.stepsCount,
        latestStep: wasAborted
          ? "Stopped by user"
          : res.status === "done"
            ? changedFiles.length > 0 ? `Ready for review (${changedFiles.length} files changed)` : "Completed"
            : res.error || "Failed",
        preview: cleanSummary.replace(/\s+/g, " ").slice(0, 180),
        fullOutput: cleanSummary.slice(0, 24_000),
        error: wasAborted ? null : res.status === "failed" ? res.error || "Background job failed" : null,
        unread: !wasAborted,
        worktreePath,
        worktreeBranch,
        worktreeState: finalWtState,
        changedFiles,
        diffPreview,
      };
    });
  } catch (err) {
    const aborted = ac.signal.aborted;
    const now = Date.now();
    try {
      transitionJobTerminal({
        jobId,
        workerId: PROCESS_WORKER_ID,
        generation,
        targetStatus: aborted ? "cancelled" : "failed",
        userCancelled: aborted,
        error: aborted ? null : err instanceof Error ? err.message : "Background job failed",
        nowMs: now,
      });
    } catch {
      // Non-fatal
    }
    updateJobInStore(jobId, (j) => {
      if (isStaleGeneration(j)) return j;
      return {
        ...j,
        status: aborted ? "stopped" : "error",
        lifecycleState: "failed",
        userCancelled: aborted || j.userCancelled,
        finishedAt: now,
        updatedAt: now,
        error: aborted ? null : err instanceof Error ? err.message : "Background job failed",
        latestStep: aborted ? "Stopped" : "Failed",
        unread: !aborted,
      };
    });
  } finally {
    if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    runtimeState.scopes.delete(jobId);
    runtimeState.controllers.delete(jobId);
    runtimeState.runningIds.delete(jobId);
    pumpBackgroundJobQueue();
  }
}

export function stopBackgroundJob(jobId: string): BackgroundAgentSession | null {
  getSharedResourceScheduler().stopJob(jobId);
  runtimeState.scopes.get(jobId)?.cancel("Stopped by user");
  runtimeState.controllers.get(jobId)?.abort();
  const now = Date.now();
  try {
    transitionJobTerminal({
      jobId,
      targetStatus: "cancelled",
      userCancelled: true,
      error: "Stopped by user",
      nowMs: now,
    });
  } catch {
    // Non-fatal
  }
  const updated = updateJobInStore(jobId, (j) => {
    if (isTerminalJobStatus(j.status)) return j;
    return {
      ...j,
      status: "stopped",
      lifecycleState: "failed",
      userCancelled: true,
      finishedAt: now,
      updatedAt: now,
      latestStep: "Stopped by user",
    };
  });
  if (updated) {
    const rawJob = ensureInitialized().find((j) => j.key === jobId);
    if (rawJob?.localCwd && fs.existsSync(rawJob.localCwd)) {
      emitStoppedEvent(
        {
          ownerId: "local",
          workspaceRoot: rawJob.localCwd,
          runId: jobId,
          taskId: rawJob.conversationId ?? jobId,
          attempt: rawJob.attempt ?? 1,
          generation: rawJob.generation ?? 1,
        },
        { summary: "Background job stopped by user." }
      );
    }
  }
  pumpBackgroundJobQueue();
  return updated;
}

export async function deleteBackgroundJob(jobId: string): Promise<boolean> {
  const target = ensureInitialized().find((j) => j.key === jobId);
  if (!target) return false;
  runtimeState.controllers.get(jobId)?.abort();
  if (target.gitRoot && target.worktreeState === "active") {
    await removeIsolatedWorktree(target.gitRoot, target.worktreePath, target.worktreeBranch);
  }
  writeJobsRaw(ensureInitialized().filter((j) => j.key !== jobId));
  return true;
}

export function markAllBackgroundJobsRead(): void {
  const jobs = ensureInitialized();
  let changed = false;
  for (const j of jobs) {
    if (j.unread) { j.unread = false; changed = true; }
  }
  if (changed) writeJobsRaw(jobs);
}

export async function mergeBackgroundJobWorktree(jobId: string): Promise<{
  ok: boolean;
  message: string;
  job?: BackgroundAgentSession | null;
}> {
  const job = ensureInitialized().find((j) => j.key === jobId);
  if (!job || !job.gitRoot || !job.worktreePath || !job.worktreeBranch || job.worktreeState !== "active") {
    return { ok: false, message: "No active isolated worktree found for this job." };
  }

  await runGit(job.worktreePath, ["add", "-A"]);
  const commitMsg = `Bitter AI background agent: ${job.title.replace(/"/g, "'")}`;
  const commitRes = await runGit(job.worktreePath, [
    "-c", "user.name=Bitter AI", "-c", "user.email=agent@bitter.local", "commit", "-m", commitMsg,
  ]);
  if (!commitRes.ok && !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)) {
    return { ok: false, message: `Failed to commit worktree changes: ${commitRes.stderr}` };
  }

  const mergeRes = await runGit(job.gitRoot, [
    "-c", "user.name=Bitter AI", "-c", "user.email=agent@bitter.local", "merge", "--no-edit", job.worktreeBranch,
  ]);
  if (!mergeRes.ok) {
    await runGit(job.gitRoot, ["merge", "--abort"]);
    return {
      ok: false,
      message: `Merge conflict detected (aborted cleanly to protect your workspace): ${mergeRes.stderr || mergeRes.stdout}`,
    };
  }

  await removeIsolatedWorktree(job.gitRoot, job.worktreePath, job.worktreeBranch);
  const updated = updateJobInStore(jobId, (j) => ({
    ...j, worktreePath: null, worktreeBranch: null, worktreeState: "merged",
    latestStep: `Merged ${j.changedFiles?.length ?? 0} file(s) into workspace`, updatedAt: Date.now(),
  }));
  return {
    ok: true,
    message: `Merged ${job.changedFiles?.length ?? 0} changed file(s) into your workspace and cleaned up worktree.`,
    job: updated,
  };
}

export async function discardBackgroundJobWorktree(jobId: string): Promise<{
  ok: boolean;
  message: string;
  job?: BackgroundAgentSession | null;
}> {
  const job = ensureInitialized().find((j) => j.key === jobId);
  if (!job || !job.gitRoot || job.worktreeState !== "active") {
    return { ok: false, message: "No active isolated worktree to discard." };
  }
  await removeIsolatedWorktree(job.gitRoot, job.worktreePath, job.worktreeBranch);
  const updated = updateJobInStore(jobId, (j) => ({
    ...j, worktreePath: null, worktreeBranch: null, worktreeState: "discarded",
    latestStep: "Worktree changes discarded", updatedAt: Date.now(),
  }));
  return { ok: true, message: "Isolated worktree discarded cleanly.", job: updated };
}
