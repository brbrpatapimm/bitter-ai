import "server-only";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { getBitterDataDir } from "@/lib/mcp-store";
import type { BackgroundAgentSession } from "@/lib/types";
import type { JobInterruptScope } from "@/lib/background-jobs/job-lease-coordinator";

const execFileAsync = promisify(execFile);

export const MAX_CONCURRENT_BACKGROUND_JOBS = Number.POSITIVE_INFINITY;

export interface InternalBackgroundJob extends BackgroundAgentSession {
  localCwd?: string | null;
  gitRoot?: string | null;
  modelPreset?: string;
}

interface BgJobsGlobalState {
  initialized: boolean;
  controllers: Map<string, AbortController>;
  scopes: Map<string, JobInterruptScope>;
  runningIds: Set<string>;
}

const gJobs = globalThis as unknown as { __bitterBgJobsState?: BgJobsGlobalState };
if (!gJobs.__bitterBgJobsState) {
  gJobs.__bitterBgJobsState = {
    initialized: false,
    controllers: new Map(),
    scopes: new Map(),
    runningIds: new Set(),
  };
}
if (!gJobs.__bitterBgJobsState.scopes) {
  gJobs.__bitterBgJobsState.scopes = new Map();
}
export const runtimeState = gJobs.__bitterBgJobsState;

function getJobsFilePath(): string {
  const dir = getBitterDataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "agent-jobs.json");
}

function readJobsRaw(): InternalBackgroundJob[] {
  const fp = getJobsFilePath();
  if (!fs.existsSync(fp)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, "")) as unknown;
    return Array.isArray(parsed) ? (parsed as InternalBackgroundJob[]) : [];
  } catch {
    return [];
  }
}

export function writeJobsRaw(jobs: InternalBackgroundJob[]): void {
  fs.writeFileSync(getJobsFilePath(), JSON.stringify(jobs.slice(0, 40), null, 2), "utf8");
}

export function ensureInitialized(): InternalBackgroundJob[] {
  const jobs = readJobsRaw();
  if (!runtimeState.initialized) {
    runtimeState.initialized = true;
    let mutated = false;
    for (const j of jobs) {
      if (j.status === "running" && !runtimeState.runningIds.has(j.key)) {
        j.status = "stopped";
        j.lifecycleState = j.worktreeState === "active" ? "awaiting_confirmation" : "interrupted";
        j.finishedAt = j.finishedAt ?? Date.now();
        j.error =
          j.worktreeState === "active"
            ? "Interrupted by app restart (worktree changes awaiting confirmation)"
            : "Interrupted by app restart";
        mutated = true;
      }
    }
    if (mutated) writeJobsRaw(jobs);
  }
  return jobs;
}

export function updateJobInStore(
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

export async function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 15_000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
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

export async function resolveGitRoot(cwd: string): Promise<string | null> {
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

export async function createIsolatedWorktree(
  gitRoot: string,
  jobId: string
): Promise<{ ok: boolean; worktreePath?: string; branch?: string; error?: string }> {
  ensureGitInfoExclude(gitRoot);
  const baseDir = path.join(gitRoot, ".bitter-worktrees");
  if (!fs.existsSync(baseDir)) fs.mkdirSync(baseDir, { recursive: true });
  const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20);
  const worktreePath = path.join(baseDir, safeId);
  const branch = `bitter-agent/${safeId}`;

  const addRes = await runGit(gitRoot, ["worktree", "add", "-b", branch, worktreePath, "HEAD"]);
  if (!addRes.ok) {
    return { ok: false, error: addRes.stderr || "Failed to create Git worktree" };
  }
  return { ok: true, worktreePath, branch };
}

export async function removeIsolatedWorktree(
  gitRoot: string,
  worktreePath?: string | null,
  branch?: string | null
): Promise<void> {
  if (worktreePath) {
    await runGit(gitRoot, ["worktree", "remove", "--force", worktreePath]);
    try {
      if (fs.existsSync(worktreePath)) fs.rmSync(worktreePath, { recursive: true, force: true });
    } catch {
      // Ignore locked temp files
    }
  }
  if (branch) await runGit(gitRoot, ["branch", "-D", branch]);
}

export async function inspectWorktreeChanges(worktreePath: string): Promise<{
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
  if (!diffPreview && changedFiles.length > 0) {
    diffPreview = `New / modified files:\n${changedFiles.map((f) => `+ ${f}`).join("\n")}`;
  }
  return { changedFiles: changedFiles.slice(0, 40), diffPreview: diffPreview.slice(0, 14_000) };
}
