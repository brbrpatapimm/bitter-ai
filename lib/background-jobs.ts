import "server-only";
import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import { getBitterDataDir } from "@/lib/mcp-store";
import { fetchLiveModels } from "@/lib/llm";
import { resolveModelChain } from "@/lib/models";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { runSingleSubagent } from "@/lib/subagents";
import type { BackgroundAgentSession } from "@/lib/types";

const execFileAsync = promisify(execFile);

export const MAX_CONCURRENT_BACKGROUND_JOBS = Number.POSITIVE_INFINITY;

interface InternalBackgroundJob extends BackgroundAgentSession {
  localCwd?: string | null;
  gitRoot?: string | null;
  modelPreset?: string;
}

interface BgJobsGlobalState {
  initialized: boolean;
  controllers: Map<string, AbortController>;
  runningIds: Set<string>;
}

const gJobs = globalThis as unknown as { __bitterBgJobsState?: BgJobsGlobalState };
if (!gJobs.__bitterBgJobsState) {
  gJobs.__bitterBgJobsState = {
    initialized: false,
    controllers: new Map(),
    runningIds: new Set(),
  };
}
const runtimeState = gJobs.__bitterBgJobsState;

function getJobsFilePath(): string {
  const dir = getBitterDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "agent-jobs.json");
}

function readJobsRaw(): InternalBackgroundJob[] {
  const fp = getJobsFilePath();
  if (!fs.existsSync(fp)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as InternalBackgroundJob[]) : [];
  } catch {
    return [];
  }
}

function writeJobsRaw(jobs: InternalBackgroundJob[]): void {
  fs.writeFileSync(getJobsFilePath(), JSON.stringify(jobs.slice(0, 40), null, 2), "utf8");
}

function ensureInitialized(): InternalBackgroundJob[] {
  const jobs = readJobsRaw();
  if (!runtimeState.initialized) {
    runtimeState.initialized = true;
    let mutated = false;
    for (const j of jobs) {
      if (j.status === "running" && !runtimeState.runningIds.has(j.key)) {
        j.status = "stopped";
        j.finishedAt = j.finishedAt ?? Date.now();
        j.error = "Interrupted by app restart";
        mutated = true;
      }
    }
    if (mutated) writeJobsRaw(jobs);
  }
  return jobs;
}

function updateJobInStore(
  jobId: string,
  updater: (job: InternalBackgroundJob) => InternalBackgroundJob
): InternalBackgroundJob | null {
  const jobs = ensureInitialized();
  const idx = jobs.findIndex((j) => j.key === jobId || j.serverJobId === jobId);
  if (idx === -1) return null;
  jobs[idx] = updater(jobs[idx]);
  writeJobsRaw(jobs);
  return jobs[idx];
}

async function runGit(cwd: string, args: string[], timeoutMs = 15_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout || "").trim(),
      stderr: (e.stderr || e.message || "git error").trim(),
    };
  }
}

async function resolveGitRoot(cwd: string): Promise<string | null> {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const res = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  return res.ok && res.stdout ? path.resolve(res.stdout) : null;
}

function ensureGitInfoExclude(gitRoot: string): void {
  try {
    const excludePath = path.join(gitRoot, ".git", "info", "exclude");
    if (!fs.existsSync(excludePath)) return;
    const content = fs.readFileSync(excludePath, "utf8");
    if (!content.includes(".bitter-worktrees")) {
      fs.appendFileSync(excludePath, "\n# Bitter AI isolated agent worktrees\n.bitter-worktrees/\n", "utf8");
    }
  } catch {
    // Ignore non-standard gitdir layouts
  }
}

async function createIsolatedWorktree(
  gitRoot: string,
  jobId: string
): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }> {
  ensureGitInfoExclude(gitRoot);
  const baseDir = path.join(gitRoot, ".bitter-worktrees");
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20);
  const worktreePath = path.join(baseDir, safeId);
  const branch = `bitter-agent/${safeId}`;

  const addRes = await runGit(gitRoot, ["worktree", "add", "-b", branch, worktreePath, "HEAD"]);
  if (!addRes.ok) {
    return { ok: false, error: addRes.stderr || "Failed to create Git worktree" };
  }
  return { ok: true, worktreePath, branch };
}

async function removeIsolatedWorktree(
  gitRoot: string,
  worktreePath?: string | null,
  branch?: string | null
): Promise<void> {
  if (worktreePath) {
    await runGit(gitRoot, ["worktree", "remove", "--force", worktreePath]);
    try {
      if (fs.existsSync(worktreePath)) {
        fs.rmSync(worktreePath, { recursive: true, force: true });
      }
    } catch {
      // Ignore locked temp files
    }
  }
  if (branch) {
    await runGit(gitRoot, ["branch", "-D", branch]);
  }
}

async function inspectWorktreeChanges(worktreePath: string): Promise<{
  changedFiles: string[];
  diffPreview: string;
}> {
  const statusRes = await runGit(worktreePath, ["status", "--short"]);
  const changedFiles = statusRes.ok
    ? statusRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => l.replace(/^[MADRCU?!]{1,2}\s+/, "").trim())
    : [];

  const diffRes = await runGit(worktreePath, ["diff"]);
  let diffPreview = diffRes.stdout || "";

  // Include untracked new file list if diff is empty
  if (!diffPreview && changedFiles.length > 0) {
    diffPreview = `New / modified files:\n${changedFiles.map((f) => `+ ${f}`).join("\n")}`;
  }
  return {
    changedFiles: changedFiles.slice(0, 40),
    diffPreview: diffPreview.slice(0, 14_000),
  };
}

export function listBackgroundJobs(): BackgroundAgentSession[] {
  return ensureInitialized().map((j) => ({
    key: j.key,
    serverJobId: j.key,
    conversationId: j.conversationId,
    workspaceId: j.workspaceId,
    workspaceName: j.workspaceName,
    title: j.title,
    prompt: j.prompt,
    status: j.status,
    startedAt: j.startedAt,
    updatedAt: j.updatedAt,
    finishedAt: j.finishedAt,
    modelUsed: j.modelUsed,
    latestStep: j.latestStep,
    stepsCount: j.stepsCount,
    preview: j.preview,
    fullOutput: j.fullOutput,
    error: j.error,
    unread: j.unread,
    useWorktree: j.useWorktree,
    worktreePath: j.worktreePath,
    worktreeBranch: j.worktreeBranch,
    worktreeState: j.worktreeState ?? "none",
    changedFiles: j.changedFiles ?? [],
    diffPreview: j.diffPreview ?? null,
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
    key: id,
    serverJobId: id,
    conversationId: input.conversationId ?? null,
    workspaceId: input.workspaceId,
    workspaceName: input.workspaceName || "Workspace",
    title,
    prompt: cleanPrompt,
    status: "queued",
    startedAt: now,
    updatedAt: now,
    modelUsed: null,
    latestStep: "Queued for execution...",
    stepsCount: 0,
    preview: "",
    fullOutput: null,
    error: null,
    unread: false,
    localCwd: input.localCwd ?? null,
    modelPreset: input.modelPreset || "balanced",
    useWorktree: Boolean(input.useWorktree),
    worktreePath: null,
    worktreeBranch: null,
    worktreeState: "none",
    changedFiles: [],
    diffPreview: null,
  };

  jobs.unshift(job);
  writeJobsRaw(jobs);
  pumpBackgroundJobQueue();
  return listBackgroundJobs().find((j) => j.key === id) ?? job;
}

export function pumpBackgroundJobQueue(): void {
  while (runtimeState.runningIds.size < MAX_CONCURRENT_BACKGROUND_JOBS) {
    const jobs = ensureInitialized();
    // Pick oldest queued job (FIFO) that isn't already running
    const queued = [...jobs]
      .reverse()
      .find((j) => j.status === "queued" && !runtimeState.runningIds.has(j.key));
    if (!queued) break;
    runtimeState.runningIds.add(queued.key);
    updateJobInStore(queued.key, (j) => ({
      ...j,
      status: "running",
      startedAt: Date.now(),
      updatedAt: Date.now(),
      latestStep: "Starting autonomous background agent...",
    }));
    void runJobInternal(queued.key);
  }
}

async function runJobInternal(jobId: string): Promise<void> {
  const ac = new AbortController();
  runtimeState.controllers.set(jobId, ac);

  try {
    const job = ensureInitialized().find((j) => j.key === jobId);
    if (!job) return;

    const canUseLocalFs = isLocalDesktopRuntime() && Boolean(job.localCwd && fs.existsSync(job.localCwd));
    let effectiveCwd = job.localCwd || process.cwd();
    let gitRoot: string | null = null;
    let worktreePath: string | null = null;
    let worktreeBranch: string | null = null;

    // Set up isolated Git Worktree when requested & inside a valid Git repository
    if (canUseLocalFs && job.useWorktree && job.localCwd) {
      gitRoot = await resolveGitRoot(job.localCwd);
      if (gitRoot) {
        updateJobInStore(jobId, (j) => ({
          ...j,
          gitRoot,
          updatedAt: Date.now(),
          latestStep: "Creating isolated Git worktree...",
        }));
        const wt = await createIsolatedWorktree(gitRoot, jobId);
        if (wt.ok && wt.worktreePath && wt.branch) {
          // If the job was aborted or deleted while setting up the worktree, clean it up immediately
          if (ac.signal.aborted || !ensureInitialized().some((j) => j.key === jobId)) {
            await removeIsolatedWorktree(gitRoot, wt.worktreePath, wt.branch);
            return;
          }
          worktreePath = wt.worktreePath;
          worktreeBranch = wt.branch;
          // Preserve relative subdirectory inside worktree if user's workspace is a subfolder of gitRoot
          const relSub = path.relative(gitRoot, path.resolve(job.localCwd));
          effectiveCwd =
            relSub && !relSub.startsWith("..")
              ? path.join(worktreePath, relSub)
              : worktreePath;

          updateJobInStore(jobId, (j) => ({
            ...j,
            gitRoot,
            worktreePath,
            worktreeBranch,
            worktreeState: "active",
            updatedAt: Date.now(),
            latestStep: `Isolated on ${worktreeBranch}`,
          }));
        }
      }
    }

    if (ac.signal.aborted) {
      if (worktreePath && gitRoot) {
        await removeIsolatedWorktree(gitRoot, worktreePath, worktreeBranch);
      }
      return;
    }

    const catalog = await fetchLiveModels();
    if (ac.signal.aborted) {
      if (worktreePath && gitRoot) {
        await removeIsolatedWorktree(gitRoot, worktreePath, worktreeBranch);
      }
      return;
    }
    const chain = resolveModelChain(job.modelPreset || "balanced", catalog.models);

    const res = await runSingleSubagent({
      spec: {
        role: "Background Autonomous Agent",
        prompt: job.prompt,
        allowWrite: canUseLocalFs,
      },
      modelChain: chain,
      canUseLocalFs,
      localCwd: effectiveCwd,
      allowMutations: canUseLocalFs,
      fileMap: new Map(),
      signal: ac.signal,
      maxSteps: 14,
      onProgress: (prog) => {
        updateJobInStore(jobId, (j) => ({
          ...j,
          stepsCount: prog.stepsCount,
          modelUsed: prog.modelUsed || j.modelUsed,
          updatedAt: Date.now(),
        }));
      },
      onStepLabel: (stepLabel) => {
        updateJobInStore(jobId, (j) => ({
          ...j,
          latestStep: stepLabel,
          updatedAt: Date.now(),
        }));
      },
    });

    // Inspect isolated worktree diff if active
    let changedFiles: string[] = [];
    let diffPreview: string | null = null;
    let finalWtState: BackgroundAgentSession["worktreeState"] = worktreePath ? "active" : "none";

    if (worktreePath && gitRoot) {
      const changes = await inspectWorktreeChanges(worktreePath);
      changedFiles = changes.changedFiles;
      diffPreview = changes.diffPreview || null;
      if (changedFiles.length === 0) {
        // Clean up empty worktree automatically (e.g. research/read-only job)
        await removeIsolatedWorktree(gitRoot, worktreePath, worktreeBranch);
        worktreePath = null;
        worktreeBranch = null;
        finalWtState = "none";
      }
    }

    const cleanSummary = (res.summary || "").trim();
    const wasAborted = ac.signal.aborted;
    updateJobInStore(jobId, (j) => ({
      ...j,
      status: wasAborted
        ? "stopped"
        : res.status === "done"
          ? "completed"
          : "error",
      finishedAt: Date.now(),
      updatedAt: Date.now(),
      modelUsed: res.modelUsed || j.modelUsed,
      stepsCount: res.stepsCount,
      latestStep: wasAborted
        ? "Stopped by user"
        : res.status === "done"
          ? changedFiles.length > 0
            ? `Ready for review (${changedFiles.length} files changed)`
            : "Completed"
          : res.error || "Failed",
      preview: cleanSummary.replace(/\s+/g, " ").slice(0, 180),
      fullOutput: cleanSummary.slice(0, 24_000),
      error: wasAborted
        ? null
        : res.status === "failed"
          ? res.error || "Background job failed"
          : null,
      unread: !wasAborted,
      worktreePath,
      worktreeBranch,
      worktreeState: finalWtState,
      changedFiles,
      diffPreview,
    }));
  } catch (err) {
    const aborted = ac.signal.aborted;
    updateJobInStore(jobId, (j) => ({
      ...j,
      status: aborted ? "stopped" : "error",
      finishedAt: Date.now(),
      updatedAt: Date.now(),
      error: aborted ? null : err instanceof Error ? err.message : "Background job failed",
      latestStep: aborted ? "Stopped" : "Failed",
      unread: !aborted,
    }));
  } finally {
    runtimeState.controllers.delete(jobId);
    runtimeState.runningIds.delete(jobId);
    pumpBackgroundJobQueue();
  }
}

export function stopBackgroundJob(jobId: string): BackgroundAgentSession | null {
  const ac = runtimeState.controllers.get(jobId);
  if (ac) {
    ac.abort();
  }
  const updated = updateJobInStore(jobId, (j) => ({
    ...j,
    status: "stopped",
    finishedAt: Date.now(),
    updatedAt: Date.now(),
    latestStep: "Stopped by user",
  }));
  pumpBackgroundJobQueue();
  return updated;
}

export async function deleteBackgroundJob(jobId: string): Promise<boolean> {
  const jobs = ensureInitialized();
  const target = jobs.find((j) => j.key === jobId);
  if (!target) return false;
  const ac = runtimeState.controllers.get(jobId);
  if (ac) ac.abort();
  if (target.gitRoot && target.worktreeState === "active") {
    await removeIsolatedWorktree(target.gitRoot, target.worktreePath, target.worktreeBranch);
  }
  // Re-read fresh jobs snapshot after awaiting git worktree removal so concurrent jobs are not clobbered
  const freshJobs = ensureInitialized();
  writeJobsRaw(freshJobs.filter((j) => j.key !== jobId));
  return true;
}

export function markAllBackgroundJobsRead(): void {
  const jobs = ensureInitialized();
  let changed = false;
  for (const j of jobs) {
    if (j.unread) {
      j.unread = false;
      changed = true;
    }
  }
  if (changed) writeJobsRaw(jobs);
}

/**
 * 1-Click Merge: commits isolated worktree edits onto its temp branch, merges cleanly
 * into the user's active workspace, and removes the temporary worktree + branch!
 */
export async function mergeBackgroundJobWorktree(jobId: string): Promise<{
  ok: boolean;
  message: string;
  job?: BackgroundAgentSession | null;
}> {
  const job = ensureInitialized().find((j) => j.key === jobId);
  if (!job || !job.gitRoot || !job.worktreePath || !job.worktreeBranch || job.worktreeState !== "active") {
    return { ok: false, message: "No active isolated worktree found for this job." };
  }

  // Stage & commit all agent edits inside the isolated worktree
  await runGit(job.worktreePath, ["add", "-A"]);
  const commitMsg = `Bitter AI background agent: ${job.title.replace(/"/g, "'")}`;
  const commitRes = await runGit(job.worktreePath, [
    "-c",
    "user.name=Bitter AI",
    "-c",
    "user.email=agent@bitter.local",
    "commit",
    "-m",
    commitMsg,
  ]);
  if (!commitRes.ok && !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)) {
    return { ok: false, message: `Failed to commit worktree changes: ${commitRes.stderr}` };
  }

  // Merge temp branch into main repository working copy
  const mergeRes = await runGit(job.gitRoot, [
    "-c",
    "user.name=Bitter AI",
    "-c",
    "user.email=agent@bitter.local",
    "merge",
    "--no-edit",
    job.worktreeBranch,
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
    ...j,
    worktreePath: null,
    worktreeBranch: null,
    worktreeState: "merged",
    latestStep: `Merged ${j.changedFiles?.length ?? 0} file(s) into workspace`,
    updatedAt: Date.now(),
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
    ...j,
    worktreePath: null,
    worktreeBranch: null,
    worktreeState: "discarded",
    latestStep: "Worktree changes discarded",
    updatedAt: Date.now(),
  }));
  return { ok: true, message: "Isolated worktree discarded cleanly.", job: updated };
}
