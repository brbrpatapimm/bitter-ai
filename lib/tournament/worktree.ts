import "server-only";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  completeFileCheckpointSnapshot,
  markFileCheckpointFailed,
  recordFileCheckpointSnapshot,
  type CheckpointOwner,
} from "@/lib/checkpoints";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { executeLocalShellCommand } from "@/lib/local-fs";
import { writeFileAtomicSync, type ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import { getFileDiagnostics, invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { runProjectVerification } from "@/lib/project-intel";
import type { WorktreeDelta } from "./types";

export interface ProvisionedWorktree {
  wtRoot: string;
  junctionPath: string | null;
}

export function runGitSync(args: string[], cwd: string, input?: string): { ok: boolean; stdout: string; stderr: string } {
  try {
    const out = execFileSync("git", args, {
      cwd, encoding: "utf8", input, maxBuffer: 20 * 1024 * 1024, timeout: 20_000, windowsHide: true,
    });
    return { ok: true, stdout: out, stderr: "" };
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    return {
      ok: false,
      stdout: typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") || "",
      stderr: typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") || e.message || "",
    };
  }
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

export function provisionTournamentWorktree(params: {
  gitTopLevel: string;
  wtRoot: string;
  mainNodeModules: string;
  hasMainNodeModules: boolean;
  dirtyPatch: string;
}): { ok: true; entry: ProvisionedWorktree } | { ok: false; error: string } {
  const addRes = runGitSync(["worktree", "add", "--detach", params.wtRoot, "HEAD"], params.gitTopLevel);
  if (!addRes.ok) return { ok: false, error: addRes.stderr.slice(0, 220) };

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
  if (params.dirtyPatch.trim()) {
    runGitSync(["apply", "--whitespace=nowarn"], params.wtRoot, params.dirtyPatch);
  }
  return { ok: true, entry: { wtRoot: params.wtRoot, junctionPath } };
}

export function cleanupTournamentWorktrees(
  createdWorktrees: ProvisionedWorktree[],
  gitTopLevel: string,
  tmpBase: string
): void {
  for (const wt of createdWorktrees) {
    if (wt.junctionPath) safelyRemoveJunction(wt.junctionPath);
    runGitSync(["worktree", "remove", "--force", wt.wtRoot], gitTopLevel);
  }
  runGitSync(["worktree", "prune"], gitTopLevel);
  try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch { /* ignore */ }
}

function absorbStatusLine(
  rawLine: string,
  worktreeRoot: string,
  changedFiles: string[],
  deletedFiles: string[],
  fileContents: Map<string, Buffer>
): void {
  if (rawLine.length < 4) return;
  const xy = rawLine.slice(0, 2);
  let rel = rawLine.slice(3).trim();
  if (rel.includes(" -> ")) rel = rel.split(" -> ").pop()!.trim();
  if (rel.startsWith('"') && rel.endsWith('"')) rel = rel.slice(1, -1);
  const norm = rel.replace(/\\/g, "/");
  if (!norm || norm === "node_modules" || norm.startsWith("node_modules/")) return;

  const abs = path.join(worktreeRoot, norm);
  if (xy.includes("D") || !fs.existsSync(abs)) {
    deletedFiles.push(norm);
    return;
  }
  try {
    if (fs.lstatSync(abs).isFile()) {
      changedFiles.push(norm);
      fileContents.set(norm, fs.readFileSync(abs));
    }
  } catch {
    // Skip unreadable
  }
}

function tallyNumstat(worktreeRoot: string, fileContents: Map<string, Buffer>) {
  let diffInsertions = 0;
  let diffDeletions = 0;
  const numstat = runGitSync(["diff", "HEAD", "--numstat"], worktreeRoot);
  if (numstat.ok && numstat.stdout) {
    for (const line of numstat.stdout.split(/\r?\n/)) {
      const m = /^(\d+)\t(\d+)\t(.+)$/.exec(line.trim());
      if (!m) continue;
      diffInsertions += Number(m[1]) || 0;
      diffDeletions += Number(m[2]) || 0;
    }
  }
  for (const [rel, buf] of fileContents.entries()) {
    if (!runGitSync(["ls-files", "--error-unmatch", rel], worktreeRoot).ok) {
      diffInsertions += buf.toString("utf8").split(/\r?\n/).length;
    }
  }
  return { diffInsertions, diffDeletions };
}

export function inspectWorktreeDelta(worktreeRoot: string): WorktreeDelta {
  const changedFiles: string[] = [];
  const deletedFiles: string[] = [];
  const fileContents = new Map<string, Buffer>();

  const statusRes = runGitSync(["status", "--porcelain", "-uall"], worktreeRoot);
  if (statusRes.ok && statusRes.stdout) {
    for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
      absorbStatusLine(rawLine, worktreeRoot, changedFiles, deletedFiles, fileContents);
    }
  }

  const { diffInsertions, diffDeletions } = tallyNumstat(worktreeRoot, fileContents);
  const rawDiff = runGitSync(["diff", "HEAD"], worktreeRoot);
  return {
    changedFiles, deletedFiles, diffInsertions, diffDeletions,
    diffLines: diffInsertions + diffDeletions,
    diffText: (rawDiff.ok ? rawDiff.stdout : "").slice(0, 6_000),
    fileContents,
  };
}

export async function verifyAndInspectWorktree(params: {
  wtRoot: string;
  wtCwd: string;
  verifyCommand?: string;
}): Promise<{
  verifyExitCode: number;
  verifyOutputTail: string;
  delta: WorktreeDelta;
  diagnosticErrors: number;
  qualityWarnings: number;
}> {
  let verifyExitCode = 1;
  let verifyOutputTail = "";
  try {
    const res = params.verifyCommand
      ? await executeLocalShellCommand(params.verifyCommand, params.wtCwd)
      : await runProjectVerification(params.wtCwd, "test");
    verifyExitCode = res.exitCode;
    verifyOutputTail = (res.output || "").trim().slice(-500);
  } catch (err) {
    verifyExitCode = 1;
    verifyOutputTail = err instanceof Error ? err.message : String(err);
  }

  const delta = inspectWorktreeDelta(params.wtRoot);
  let diagnosticErrors = 0;
  let qualityWarnings = 0;
  for (const relFile of delta.changedFiles.slice(0, 12)) {
    const absFile = path.join(params.wtRoot, relFile);
    try {
      const diag = await getFileDiagnostics(absFile, params.wtCwd);
      diagnosticErrors += diag.diagnostics.filter((d) => d.severity === "error").length;
      const text = delta.fileContents.get(relFile)?.toString("utf8") || "";
      qualityWarnings += scanProposedCodeQuality(absFile, text).length;
    } catch {
      // Non-fatal
    }
  }
  return { verifyExitCode, verifyOutputTail, delta, diagnosticErrors, qualityWarnings };
}

interface WorktreeApplyContext {
  winnerModelId: string;
  gitTopLevel: string;
  cwd: string;
  checkpointId: string;
  checkpointOwner?: CheckpointOwner;
}

function canApplyWorktreeSnapshot(snap: { recorded: boolean; reason?: string; backupValid?: boolean }): boolean {
  return snap.recorded || (snap.reason === "already_snapshotted" && snap.backupValid !== false);
}

async function applyChangedWorktreeFile(rel: string, buf: Buffer, ctx: WorktreeApplyContext): Promise<boolean> {
  const dest = path.join(ctx.gitTopLevel, rel);
  const snapshot = await recordFileCheckpointSnapshot({
    checkpointId: ctx.checkpointId, owner: ctx.checkpointOwner, cwd: ctx.cwd, targetPath: dest,
    operation: fs.existsSync(dest) ? "edit" : "create", expectedAfterContent: buf,
    label: `Pre-tournament snapshot (${ctx.winnerModelId})`,
  });
  if (!canApplyWorktreeSnapshot(snapshot)) return false;
  try {
    const expectedBase: ExpectedFileBase | undefined = typeof snapshot.validatedBaseExisted === "boolean"
      ? { existed: snapshot.validatedBaseExisted, hash: snapshot.validatedBaseHash ?? null } : undefined;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    writeFileAtomicSync(dest, buf, expectedBase ? { expectedBase } : undefined);
    const completion = await completeFileCheckpointSnapshot({
      checkpointId: ctx.checkpointId, owner: ctx.checkpointOwner, cwd: ctx.cwd, targetPath: dest,
      operation: snapshot.validatedBaseExisted ? "edit" : "create", operationId: snapshot.operationId, expectedAfterContent: buf,
    });
    if (!completion.completed) return false;
    invalidateDiagnosticsCache(dest, ctx.cwd);
    reindexFileInCodeGraph(ctx.cwd, dest);
    return true;
  } catch (err) {
    await markFileCheckpointFailed({
      checkpointId: ctx.checkpointId, owner: ctx.checkpointOwner, cwd: ctx.cwd, targetPath: dest,
      operationId: snapshot.operationId, reason: err instanceof Error ? err.message : "write_failed",
    });
    return false;
  }
}

async function applyDeletedWorktreeFile(rel: string, ctx: WorktreeApplyContext): Promise<boolean> {
  const dest = path.join(ctx.gitTopLevel, rel);
  if (!fs.existsSync(dest)) return false;
  const snapshot = await recordFileCheckpointSnapshot({
    checkpointId: ctx.checkpointId, owner: ctx.checkpointOwner, cwd: ctx.cwd, targetPath: dest,
    operation: "delete", expectedAfterExisted: false, label: `Pre-tournament delete snapshot (${ctx.winnerModelId})`,
  });
  if (!canApplyWorktreeSnapshot(snapshot)) return false;
  try {
    if (snapshot.validatedBaseExisted && snapshot.validatedBaseHash) {
      const curHash = crypto.createHash("sha256").update(fs.readFileSync(dest)).digest("hex");
      if (curHash !== snapshot.validatedBaseHash) throw new Error("target_changed_before_delete");
    }
    fs.rmSync(dest, { force: true });
    const completion = await completeFileCheckpointSnapshot({
      checkpointId: ctx.checkpointId, owner: ctx.checkpointOwner, cwd: ctx.cwd, targetPath: dest,
      operation: "delete", operationId: snapshot.operationId, expectedAfterExisted: false,
    });
    return completion.completed;
  } catch (err) {
    await markFileCheckpointFailed({
      checkpointId: ctx.checkpointId, owner: ctx.checkpointOwner, cwd: ctx.cwd, targetPath: dest,
      operationId: snapshot.operationId, reason: err instanceof Error ? err.message : "delete_failed",
    });
    return false;
  }
}

export async function applyWinningWorktreeDelta(params: WorktreeApplyContext & {
  winnerDelta: WorktreeDelta;
}): Promise<string[]> {
  const appliedFiles: string[] = [];
  for (const rel of params.winnerDelta.changedFiles) {
    const buf = params.winnerDelta.fileContents.get(rel);
    if (buf && (await applyChangedWorktreeFile(rel, buf, params))) appliedFiles.push(rel);
  }
  for (const rel of params.winnerDelta.deletedFiles) {
    if (await applyDeletedWorktreeFile(rel, params)) appliedFiles.push(rel);
  }
  return appliedFiles;
}
