import "server-only";
import fs from "node:fs";
import path from "node:path";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { executeLocalShellCommand } from "@/lib/local-fs";
import { getFileDiagnostics } from "@/lib/lsp-diagnostics";
import { runProjectVerification } from "@/lib/project-intel";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { captureWorktreeStatusPaths, replicateBaselineToWorktree, runGitSync } from "./baseline";
import type {
  PostApplyVerificationResult,
  TournamentVerifyStatus,
  WorktreeDelta,
  WorkspaceFileFingerprint,
  WorkspaceStartManifest,
} from "./types";

export { runGitSync };
export {
  applyWinningWorktreeDelta,
  applyWinningWorktreeDeltaDetailed,
  type ApplyWorktreeDeltaParams,
  type WorktreeApplyOutcome,
} from "./apply";

export interface ProvisionedWorktree {
  wtRoot: string;
  junctionPath: string | null;
  baselineOverlay: Map<string, WorkspaceFileFingerprint>;
}

function safelyRemoveJunction(linkPath: string): void {
  try {
    if (!fs.lstatSync(linkPath).isSymbolicLink()) return;
  } catch {
    return;
  }
  try {
    fs.unlinkSync(linkPath);
  } catch {
    try { fs.rmdirSync(linkPath); } catch { /* ignore */ }
  }
}

function cleanupSingleWorktreeAdmin(gitTopLevel: string, wtRoot: string): void {
  const adminRoot = path.join(gitTopLevel, ".git", "worktrees");
  if (!fs.existsSync(adminRoot)) return;
  const targetNorm = path.resolve(wtRoot).toLowerCase();
  try {
    for (const name of fs.readdirSync(adminRoot)) {
      const entryDir = path.join(adminRoot, name);
      const gitdirFile = path.join(entryDir, "gitdir");
      if (!fs.existsSync(gitdirFile)) continue;
      const recorded = path.resolve(path.dirname(fs.readFileSync(gitdirFile, "utf8").trim())).toLowerCase();
      if (recorded === targetNorm) {
        fs.rmSync(entryDir, { recursive: true, force: true });
      }
    }
  } catch {
    // Non-fatal fallback
  }
}

function removeSingleTournamentWorktree(wt: { wtRoot: string; junctionPath: string | null }, gitTopLevel: string): void {
  if (wt.junctionPath) safelyRemoveJunction(wt.junctionPath);
  const rem = runGitSync(["worktree", "remove", "--force", wt.wtRoot], gitTopLevel);
  if (!rem.ok) {
    cleanupSingleWorktreeAdmin(gitTopLevel, wt.wtRoot);
    try { fs.rmSync(wt.wtRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }); } catch { /* ignore */ }
  }
}

export function provisionTournamentWorktree(params: {
  gitTopLevel: string;
  wtRoot: string;
  mainNodeModules: string;
  hasMainNodeModules: boolean;
  startManifest: WorkspaceStartManifest;
}): { ok: true; entry: ProvisionedWorktree } | { ok: false; error: string } {
  const addRes = runGitSync(["worktree", "add", "--detach", params.wtRoot, params.startManifest.headOid], params.gitTopLevel);
  if (!addRes.ok) return { ok: false, error: addRes.stderr.slice(0, 240) };

  let junctionPath: string | null = null;
  if (params.hasMainNodeModules) {
    const wtNodeModules = path.join(params.wtRoot, "node_modules");
    if (!fs.existsSync(wtNodeModules)) {
      try {
        fs.symlinkSync(params.mainNodeModules, wtNodeModules, "junction");
        junctionPath = wtNodeModules;
      } catch {
        // Non-fatal if OS disallows junction
      }
    }
  }

  const repl = replicateBaselineToWorktree(params.wtRoot, params.startManifest);
  if (!repl.ok) {
    removeSingleTournamentWorktree({ wtRoot: params.wtRoot, junctionPath }, params.gitTopLevel);
    return { ok: false, error: repl.error };
  }
  return { ok: true, entry: { wtRoot: params.wtRoot, junctionPath, baselineOverlay: repl.baselineOverlay } };
}

export function cleanupTournamentWorktrees(
  createdWorktrees: Array<{ wtRoot: string; junctionPath: string | null }>,
  gitTopLevel: string,
  tmpBase: string,
  preserveWorktreeRoots?: ReadonlySet<string>
): void {
  let keptAny = false;
  for (const wt of createdWorktrees) {
    if (preserveWorktreeRoots && preserveWorktreeRoots.has(path.resolve(wt.wtRoot).toLowerCase())) {
      keptAny = true;
      continue;
    }
    removeSingleTournamentWorktree(wt, gitTopLevel);
  }
  if (!keptAny) {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 });
    } catch {
      // Ignore locked temp dir on Windows
    }
  }
}

export async function runVerificationCommand(params: {
  cwd: string;
  verifyCommand?: string;
  signal: AbortSignal;
  timeoutMs?: number;
}): Promise<PostApplyVerificationResult> {
  if (params.signal.aborted) {
    return { ran: false, passed: false, status: "skipped", exitCode: 130, outputTail: "Verification skipped due to cancellation." };
  }
  try {
    if (params.verifyCommand) {
      const res = await executeLocalShellCommand(params.verifyCommand, params.cwd, {
        signal: params.signal,
        ...(params.timeoutMs ? { timeoutMs: params.timeoutMs } : {}),
      });
      const aborted = params.signal.aborted || res.exitCode === 130;
      const parsed = parseVerificationOutput(params.verifyCommand, res.output || "", res.exitCode);
      const status: TournamentVerifyStatus = aborted
        ? "skipped"
        : parsed.effectiveStatus === "pending"
          ? "skipped"
          : parsed.effectiveStatus;
      return { ran: !aborted, passed: status === "passed", status, exitCode: res.exitCode, outputTail: (res.output || "").trim().slice(-500) };
    }
    const proj = await runProjectVerification(params.cwd, "test");
    const status: TournamentVerifyStatus =
      proj.status === "unavailable"
        ? "unavailable"
        : proj.status === "skipped"
          ? "skipped"
          : proj.exitCode === 0
            ? "passed"
            : "failed";
    return { ran: status !== "unavailable", passed: status === "passed", status, exitCode: proj.exitCode, outputTail: (proj.output || "").trim().slice(-500) };
  } catch (err) {
    const status: TournamentVerifyStatus = params.signal.aborted ? "skipped" : "failed";
    return { ran: false, passed: false, status, exitCode: 1, outputTail: err instanceof Error ? err.message : String(err) };
  }
}

export async function verifyWorktreeCandidate(params: {
  wtRoot: string;
  wtCwd: string;
  verifyCommand?: string;
  signal: AbortSignal;
  timeoutMs?: number;
  preVerifyDelta: WorktreeDelta;
}): Promise<{
  verifyStatus: TournamentVerifyStatus;
  verifyPassed: boolean;
  verifyExitCode: number;
  verifyOutputTail: string;
  diagnosticErrors: number;
  qualityWarnings: number;
  verifyArtifactFiles: string[];
}> {
  const preStatus = captureWorktreeStatusPaths(params.wtRoot);
  const ver = await runVerificationCommand({
    cwd: params.wtCwd, verifyCommand: params.verifyCommand,
    signal: params.signal, timeoutMs: params.timeoutMs,
  });
  const postStatus = captureWorktreeStatusPaths(params.wtRoot);
  const verifyArtifactFiles: string[] = [];
  for (const [rel, postHash] of postStatus.entries()) {
    if (!preStatus.has(rel) || preStatus.get(rel) !== postHash) {
      verifyArtifactFiles.push(rel);
    }
  }

  let diagnosticErrors = 0;
  let qualityWarnings = 0;
  if (!params.signal.aborted) {
    for (const relFile of params.preVerifyDelta.changedFiles.slice(0, 12)) {
      const buf = params.preVerifyDelta.fileContents.get(relFile);
      if (!buf || buf.includes(0)) continue;
      const absFile = path.join(params.wtRoot, relFile);
      try {
        const diag = await getFileDiagnostics(absFile, params.wtCwd);
        diagnosticErrors += diag.diagnostics.filter((d) => d.severity === "error").length;
        qualityWarnings += scanProposedCodeQuality(absFile, buf.toString("utf8")).length;
      } catch {
        // Non-fatal diagnostics failure
      }
    }
  }

  return {
    verifyStatus: ver.status, verifyPassed: ver.passed, verifyExitCode: ver.exitCode,
    verifyOutputTail: ver.outputTail, diagnosticErrors, qualityWarnings, verifyArtifactFiles,
  };
}
