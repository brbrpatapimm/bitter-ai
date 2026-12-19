import "server-only";

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { recordFileCheckpointSnapshot, type CheckpointOwner } from "@/lib/checkpoints";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import { isModelOnCooldown } from "@/lib/llm";
import { executeLocalShellCommand } from "@/lib/local-fs";
import { getFileDiagnostics, invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { resolveModelChain, type AvailableModel } from "@/lib/models";
import { runProjectVerification } from "@/lib/project-intel";
import { runSingleSubagent } from "@/lib/subagents";
import type { SubagentRunResult } from "@/lib/types";

export type ModelFamily =
  | "gemini"
  | "claude"
  | "openai"
  | "deepseek"
  | "qwen"
  | "llama"
  | "mistral"
  | "other";

export interface TournamentModelPick {
  modelId: string;
  family: ModelFamily;
  strategyLabel: string;
  strategyHint: string;
}

export interface TournamentScoreInput {
  verifyPassed: boolean;
  changedFilesCount: number;
  diffLines: number;
  diagnosticErrors: number;
  qualityWarnings: number;
  durationMs: number;
}

export interface TournamentCandidateResult {
  candidateIndex: number;
  modelId: string;
  family: ModelFamily;
  strategyLabel: string;
  status: "done" | "failed";
  verifyPassed: boolean;
  verifyExitCode: number;
  verifyOutputTail: string;
  changedFiles: string[];
  deletedFiles: string[];
  diffInsertions: number;
  diffDeletions: number;
  diffLines: number;
  diagnosticErrors: number;
  qualityWarnings: number;
  durationMs: number;
  score: number;
  summary: string;
  error?: string;
}

export interface TournamentSolveResult {
  ok: boolean;
  appliedWinner: boolean;
  synthesizedWinner?: boolean;
  winnerIndex: number | null;
  winnerModel: string | null;
  winnerReason: string;
  appliedFiles: string[];
  candidates: TournamentCandidateResult[];
  comparativeSynthesisHint?: string;
  durationMs: number;
  error?: string;
}

export type TournamentCandidateRunner = (ctx: {
  candidateIndex: number;
  pick: TournamentModelPick;
  worktreeCwd: string;
  gitTopLevel: string;
  taskPrompt: string;
  signal: AbortSignal;
}) => Promise<{ status: "done" | "failed"; summary: string; modelUsed?: string; error?: string }>;

export interface RunTournamentOptions {
  cwd: string;
  problem: string;
  verifyCommand?: string;
  candidatesCount?: number;
  applyWinner?: boolean;
  liveModels: AvailableModel[];
  primaryModelChain: string[];
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxStepsPerCandidate?: number;
  /** When true (default), runs a 3rd isolated Cross-Synthesis pass fusing both candidates' diffs & failure logs if no single candidate passes 100%. */
  enableCrossSynthesis?: boolean;
  onCandidateUpdate?: (agents: SubagentRunResult[]) => void;
  /** Optional deterministic solver override for unit/integration testing without live LLM calls. */
  candidateRunner?: TournamentCandidateRunner;
  /** Optional deterministic cross-synthesis runner override for testing. */
  synthesisRunner?: TournamentCandidateRunner;
}

const STRATEGY_ANGLES: Array<{ label: string; hint: string }> = [
  {
    label: "Surgical Root-Cause",
    hint: "Focus on the minimal, narrowest root-cause patch with zero unnecessary refactoring. Inspect callers with `find_callers`/`read_symbol`, edit cleanly with hash-anchored `edit_file`, and run the verification command.",
  },
  {
    label: "Structural & Edge-Case Hardening",
    hint: "Analyze underlying data/state invariants and edge cases carefully, fix the architectural cause cleanly (including any missing guard or regression test), and verify 100% pass.",
  },
  {
    label: "Defensive Clean Rewrite",
    hint: "Audit assumptions across the failing call path, eliminate subtle race/boundary bugs cleanly, keep the diff focused, and verify 100% pass.",
  },
];

export function classifyModelFamily(modelId: string): ModelFamily {
  const lower = (modelId || "").toLowerCase();
  if (/gemini|hydrogen|neon|gemma/.test(lower)) return "gemini";
  if (/claude|sonnet|opus|haiku/.test(lower)) return "claude";
  if (/gpt-|o1\b|o3\b|o4\b|codex|openai/.test(lower)) return "openai";
  if (/deepseek/.test(lower)) return "deepseek";
  if (/qwen/.test(lower)) return "qwen";
  if (/llama|nemotron/.test(lower)) return "llama";
  if (/mistral|devstral|codestral/.test(lower)) return "mistral";
  return "other";
}

/**
 * Selects `count` (default 2, max 3) healthy tool-capable models prioritizing
 * DISTINCT model families (e.g. Gemini + Claude, or Gemini + DeepSeek/Qwen)
 * so parallel tournament candidates bring genuinely diverse reasoning priors.
 */
export function selectDiverseTournamentModels(
  liveModels: AvailableModel[],
  primaryModelChain: string[],
  count = 2
): TournamentModelPick[] {
  const targetCount = Math.min(Math.max(Math.floor(count), 2), 3);
  const smartest = resolveModelChain("smartest", liveModels);
  const toolCapableMap = new Map(liveModels.map((m) => [m.id, m.supportsTools !== false]));

  const pool: string[] = [];
  const seen = new Set<string>();
  for (const id of [...primaryModelChain, ...smartest]) {
    if (!id || id === "auto" || id.startsWith("auto:") || seen.has(id)) continue;
    if (toolCapableMap.has(id) && toolCapableMap.get(id) === false) continue;
    if (isModelOnCooldown(id)) continue;
    seen.add(id);
    pool.push(id);
  }
  if (pool.length === 0) {
    for (const id of primaryModelChain) {
      if (id && !seen.has(id)) {
        seen.add(id);
        pool.push(id);
      }
    }
  }
  if (pool.length === 0) {
    pool.push("auto");
  }

  const chosen: Array<{ modelId: string; family: ModelFamily }> = [];
  const usedFamilies = new Set<ModelFamily>();

  // Pass 1: maximize family diversity (e.g. Gemini + Claude / DeepSeek / Qwen)
  for (const id of pool) {
    if (chosen.length >= targetCount) break;
    const fam = classifyModelFamily(id);
    if (!usedFamilies.has(fam)) {
      usedFamilies.add(fam);
      chosen.push({ modelId: id, family: fam });
    }
  }

  // Pass 2: distinct model IDs if fewer distinct families are configured
  for (const id of pool) {
    if (chosen.length >= targetCount) break;
    if (!chosen.some((c) => c.modelId === id)) {
      chosen.push({ modelId: id, family: classifyModelFamily(id) });
    }
  }

  // Pass 3: strategy-diverse copies on primary model if only 1 model exists
  while (chosen.length < targetCount) {
    chosen.push({ modelId: pool[0], family: classifyModelFamily(pool[0]) });
  }

  return chosen.map((c, idx) => ({
    modelId: c.modelId,
    family: c.family,
    strategyLabel: STRATEGY_ANGLES[idx % STRATEGY_ANGLES.length].label,
    strategyHint: STRATEGY_ANGLES[idx % STRATEGY_ANGLES.length].hint,
  }));
}

/**
 * Deterministic objective scoring function for tournament candidates.
 * Verification pass is the strict dominant criterion (+10,000), followed by
 * actual code change, zero compiler diagnostics, zero quality warnings,
 * and smallest/cleanest surgical diff.
 */
export function scoreTournamentCandidate(m: TournamentScoreInput): number {
  let score = 0;
  if (m.verifyPassed) score += 10_000;
  if (m.changedFilesCount > 0) score += 500;
  else score -= 1_000;

  if (m.diagnosticErrors === 0) score += 400;
  else score -= Math.min(1_500, m.diagnosticErrors * 150);

  if (m.qualityWarnings === 0) score += 100;
  else score -= Math.min(300, m.qualityWarnings * 30);

  // Clean/surgical diff bonus: penalize bloated diffs gently among passing candidates
  score -= Math.min(250, Math.round(Math.max(0, m.diffLines) * 0.5));
  score -= Math.min(100, Math.max(0, m.changedFilesCount - 1) * 8);
  score -= Math.min(50, Math.round(Math.max(0, m.durationMs) / 4_000));
  return score;
}

function runGitSync(args: string[], cwd: string, input?: string): { ok: boolean; stdout: string; stderr: string } {
  try {
    const out = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      input,
      maxBuffer: 20 * 1024 * 1024,
      timeout: 20_000,
      windowsHide: true,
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

function isSymlinkOrJunction(targetPath: string): boolean {
  try {
    return fs.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function safelyRemoveJunction(linkPath: string): void {
  if (!isSymlinkOrJunction(linkPath)) return;
  try {
    fs.unlinkSync(linkPath);
  } catch {
    try {
      fs.rmdirSync(linkPath);
    } catch {
      // Ignore cleanup error
    }
  }
}

interface WorktreeDelta {
  changedFiles: string[];
  deletedFiles: string[];
  diffInsertions: number;
  diffDeletions: number;
  diffLines: number;
  diffText: string;
  fileContents: Map<string, Buffer>;
}

function inspectWorktreeDelta(worktreeRoot: string): WorktreeDelta {
  const changedFiles: string[] = [];
  const deletedFiles: string[] = [];
  const fileContents = new Map<string, Buffer>();

  const statusRes = runGitSync(["status", "--porcelain", "-uall"], worktreeRoot);
  if (statusRes.ok && statusRes.stdout) {
    for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
      if (rawLine.length < 4) continue;
      const xy = rawLine.slice(0, 2);
      let rel = rawLine.slice(3).trim();
      if (rel.includes(" -> ")) {
        rel = rel.split(" -> ").pop()!.trim();
      }
      if (rel.startsWith('"') && rel.endsWith('"')) {
        rel = rel.slice(1, -1);
      }
      const norm = rel.replace(/\\/g, "/");
      if (!norm || norm === "node_modules" || norm.startsWith("node_modules/")) continue;

      const abs = path.join(worktreeRoot, norm);
      if (xy.includes("D") || !fs.existsSync(abs)) {
        deletedFiles.push(norm);
      } else {
        try {
          if (fs.lstatSync(abs).isFile()) {
            changedFiles.push(norm);
            fileContents.set(norm, fs.readFileSync(abs));
          }
        } catch {
          // Skip unreadable
        }
      }
    }
  }

  let diffInsertions = 0;
  let diffDeletions = 0;
  const numstat = runGitSync(["diff", "HEAD", "--numstat"], worktreeRoot);
  if (numstat.ok && numstat.stdout) {
    for (const line of numstat.stdout.split(/\r?\n/)) {
      const m = /^(\d+)\t(\d+)\t(.+)$/.exec(line.trim());
      if (m) {
        diffInsertions += Number(m[1]) || 0;
        diffDeletions += Number(m[2]) || 0;
      }
    }
  }
  // Account for untracked newly added files in diffLines
  for (const [rel, buf] of fileContents.entries()) {
    const tracked = runGitSync(["ls-files", "--error-unmatch", rel], worktreeRoot).ok;
    if (!tracked) {
      const lineCount = buf.toString("utf8").split(/\r?\n/).length;
      diffInsertions += lineCount;
    }
  }

  const rawDiff = runGitSync(["diff", "HEAD"], worktreeRoot);
  const diffText = (rawDiff.ok ? rawDiff.stdout : "").slice(0, 6_000);

  return {
    changedFiles,
    deletedFiles,
    diffInsertions,
    diffDeletions,
    diffLines: diffInsertions + diffDeletions,
    diffText,
    fileContents,
  };
}

/**
 * Runs a Multi-Model Git-Worktree Tournament Solver:
 * 1. Spawns 2-3 isolated detached `git worktree` sandboxes (with zero-copy `node_modules` junctions
 *    and current dirty patch carried over so the user's working tree stays untouched).
 * 2. Runs diverse frontier models concurrently against the exact same problem.
 * 3. Independently executes the exact same verification command + inline compiler diagnostics
 *    inside each worktree and scores every candidate objectively.
 * 4. Atomically applies the verified winning patch (with automatic rollback checkpoints) and
 *    guarantees complete worktree cleanup in `finally`.
 */
export async function runGitWorktreeTournament(
  opts: RunTournamentOptions
): Promise<TournamentSolveResult> {
  const startedAt = Date.now();
  const rootCheck = runGitSync(["rev-parse", "--show-toplevel"], opts.cwd);
  if (!rootCheck.ok || !rootCheck.stdout.trim()) {
    return {
      ok: false,
      appliedWinner: false,
      winnerIndex: null,
      winnerModel: null,
      winnerReason: "Workspace is not a Git repository.",
      appliedFiles: [],
      candidates: [],
      durationMs: Date.now() - startedAt,
      error: "Git-Worktree Tournament requires a Git repository (`git init` first).",
    };
  }

  const gitTopLevel = path.resolve(rootCheck.stdout.trim());
  const headCheck = runGitSync(["rev-parse", "--verify", "HEAD"], gitTopLevel);
  if (!headCheck.ok) {
    return {
      ok: false,
      appliedWinner: false,
      winnerIndex: null,
      winnerModel: null,
      winnerReason: "Git repository has no commits yet.",
      appliedFiles: [],
      candidates: [],
      durationMs: Date.now() - startedAt,
      error: "Git-Worktree Tournament requires at least 1 commit (`HEAD`) to branch detached worktrees.",
    };
  }

  if (opts.verifyCommand) {
    const cmdPolicy = evaluateLocalCommandPolicy(opts.verifyCommand);
    if (!cmdPolicy.allowed) {
      return {
        ok: false,
        appliedWinner: false,
        winnerIndex: null,
        winnerModel: null,
        winnerReason: "Blocked verify command.",
        appliedFiles: [],
        candidates: [],
        durationMs: Date.now() - startedAt,
        error: `Verify command blocked by safety policy: ${cmdPolicy.reason}`,
      };
    }
  }

  const relSubdir = path.relative(gitTopLevel, path.resolve(opts.cwd));
  const picks = selectDiverseTournamentModels(
    opts.liveModels,
    opts.primaryModelChain,
    opts.candidatesCount ?? 2
  );

  // Capture any uncommitted working-tree diff so isolated worktrees start from the user's current state
  const dirtyDiffRes = runGitSync(["diff", "HEAD", "--binary"], gitTopLevel);
  const dirtyPatch = dirtyDiffRes.ok ? dirtyDiffRes.stdout : "";

  const runId = randomUUID().slice(0, 8);
  const tmpBase = path.join(os.tmpdir(), `bitter-tournament-${runId}`);
  fs.mkdirSync(tmpBase, { recursive: true });

  const createdWorktrees: Array<{ wtRoot: string; junctionPath: string | null }> = [];
  const snapshots: SubagentRunResult[] = picks.map((p, i) => ({
    id: `tour_${runId}_${i}`,
    role: `Candidate ${i + 1} (${p.family}: ${p.modelId.split("::").pop() || p.modelId})`,
    prompt: opts.problem.slice(0, 240),
    status: "running",
    stepsCount: 0,
    summary: `Isolated worktree · ${p.strategyLabel}`,
  }));
  opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));

  const candidateDeltas = new Map<number, WorktreeDelta>();

  try {
    // Provision isolated worktrees up front (sequential git worktree add avoids `.git/worktrees` lock contention)
    const worktreeDirs: string[] = [];
    const mainNodeModules = path.join(gitTopLevel, "node_modules");
    const hasMainNodeModules = fs.existsSync(mainNodeModules);

    for (let i = 0; i < picks.length; i++) {
      const wtRoot = path.join(tmpBase, `cand-${i}`);
      const addRes = runGitSync(["worktree", "add", "--detach", wtRoot, "HEAD"], gitTopLevel);
      if (!addRes.ok) {
        throw new Error(`Failed creating git worktree #${i}: ${addRes.stderr.slice(0, 220)}`);
      }
      let junctionPath: string | null = null;
      if (hasMainNodeModules) {
        const wtNodeModules = path.join(wtRoot, "node_modules");
        if (!fs.existsSync(wtNodeModules)) {
          try {
            fs.symlinkSync(mainNodeModules, wtNodeModules, "junction");
            junctionPath = wtNodeModules;
          } catch {
            // Non-fatal if OS disallows junction
          }
        }
      }
      if (dirtyPatch.trim()) {
        runGitSync(["apply", "--whitespace=nowarn"], wtRoot, dirtyPatch);
      }
      createdWorktrees.push({ wtRoot, junctionPath });
      worktreeDirs.push(wtRoot);
    }

    // Run all tournament candidates concurrently in their isolated worktrees
    const candidateResults = await Promise.all(
      picks.map(async (pick, idx): Promise<TournamentCandidateResult> => {
        const cStart = Date.now();
        const wtRoot = worktreeDirs[idx];
        const wtCwd = relSubdir && !relSubdir.startsWith("..") ? path.join(wtRoot, relSubdir) : wtRoot;
        const taskPrompt = [
          `[TOURNAMENT CANDIDATE #${idx + 1} — ${pick.strategyLabel}]`,
          pick.strategyHint,
          "",
          "PROBLEM TO SOLVE:",
          opts.problem,
          "",
          opts.verifyCommand
            ? `REQUIRED VERIFICATION COMMAND (must pass exit code 0): ${opts.verifyCommand}`
            : "REQUIRED VERIFICATION: Run `run_verification(kind='test')` (or project tests/typecheck) until exit code 0.",
          "",
          "Rules: You are working in an isolated Git worktree. Do NOT run `git commit` or `git push`. Edit only what is needed to fix the problem cleanly and verify it passes.",
        ].join("\n");

        let runStatus: "done" | "failed" = "done";
        let runSummary = "";
        let runError: string | undefined;

        try {
          if (opts.candidateRunner) {
            const customRes = await opts.candidateRunner({
              candidateIndex: idx,
              pick,
              worktreeCwd: wtCwd,
              gitTopLevel: wtRoot,
              taskPrompt,
              signal: opts.signal,
            });
            runStatus = customRes.status;
            runSummary = customRes.summary;
            runError = customRes.error;
          } else {
            const subRes = await runSingleSubagent({
              spec: {
                role: `Tournament #${idx + 1} (${pick.strategyLabel})`,
                preset: "coder",
                allowWrite: true,
                prompt: taskPrompt,
              },
              modelChain: [pick.modelId, ...opts.primaryModelChain.filter((m) => m !== pick.modelId)],
              canUseLocalFs: true,
              localCwd: wtCwd,
              allowMutations: true,
              fileMap: new Map(),
              signal: opts.signal,
              maxSteps: opts.maxStepsPerCandidate ?? 10,
              perStepTimeoutMs: 75_000,
              onProgress: (upd) => {
                snapshots[idx] = {
                  ...snapshots[idx],
                  stepsCount: upd.stepsCount,
                  summary: upd.summary || snapshots[idx].summary,
                };
                opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));
              },
            });
            runStatus = subRes.status === "failed" ? "failed" : "done";
            runSummary = subRes.summary;
            runError = subRes.error;
          }
        } catch (err) {
          runStatus = "failed";
          runError = err instanceof Error ? err.message : String(err);
          runSummary = `Candidate error: ${runError}`;
        }

        // Independently verify this candidate inside its isolated worktree
        let verifyExitCode = 1;
        let verifyOutputTail = "";
        try {
          if (opts.verifyCommand) {
            const cmdRes = await executeLocalShellCommand(opts.verifyCommand, wtCwd);
            verifyExitCode = cmdRes.exitCode;
            verifyOutputTail = (cmdRes.output || "").trim().slice(-500);
          } else {
            const autoVer = await runProjectVerification(wtCwd, "test");
            verifyExitCode = autoVer.exitCode;
            verifyOutputTail = (autoVer.output || "").trim().slice(-500);
          }
        } catch (err) {
          verifyExitCode = 1;
          verifyOutputTail = err instanceof Error ? err.message : String(err);
        }

        const delta = inspectWorktreeDelta(wtRoot);
        candidateDeltas.set(idx, delta);

        // Run fast inline diagnostics + code quality scan on every modified file
        let diagnosticErrors = 0;
        let qualityWarnings = 0;
        for (const relFile of delta.changedFiles.slice(0, 12)) {
          const absFile = path.join(wtRoot, relFile);
          try {
            const diag = await getFileDiagnostics(absFile, wtCwd);
            diagnosticErrors += diag.diagnostics.filter((d) => d.severity === "error").length;
            const text = delta.fileContents.get(relFile)?.toString("utf8") || "";
            qualityWarnings += scanProposedCodeQuality(absFile, text).length;
          } catch {
            // Non-fatal
          }
        }

        const durationMs = Date.now() - cStart;
        const verifyPassed = verifyExitCode === 0;
        const score = scoreTournamentCandidate({
          verifyPassed,
          changedFilesCount: delta.changedFiles.length + delta.deletedFiles.length,
          diffLines: delta.diffLines,
          diagnosticErrors,
          qualityWarnings,
          durationMs,
        });

        snapshots[idx] = {
          ...snapshots[idx],
          status: verifyPassed ? "done" : "failed",
          durationMs,
          summary: `${verifyPassed ? "PASS" : "FAIL"} (score=${score}, files=${delta.changedFiles.length}, diff=${delta.diffLines}L, diagErr=${diagnosticErrors})`,
        };
        opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));

        return {
          candidateIndex: idx,
          modelId: pick.modelId,
          family: pick.family,
          strategyLabel: pick.strategyLabel,
          status: runStatus,
          verifyPassed,
          verifyExitCode,
          verifyOutputTail,
          changedFiles: delta.changedFiles,
          deletedFiles: delta.deletedFiles,
          diffInsertions: delta.diffInsertions,
          diffDeletions: delta.diffDeletions,
          diffLines: delta.diffLines,
          diagnosticErrors,
          qualityWarnings,
          durationMs,
          score,
          summary: runSummary.slice(0, 600),
          ...(runError ? { error: runError } : {}),
        };
      })
    );

    // Rank candidates by objective score (highest wins)
    const ranked = [...candidateResults].sort((a, b) => b.score - a.score);
    let best: TournamentCandidateResult | null = ranked[0] ?? null;
    let hasVerifiedWinner = Boolean(
      best && best.verifyPassed && best.changedFiles.length + best.deletedFiles.length > 0
    );
    let synthesizedWinner = false;

    // Cross-Family Patch Synthesis Pass (Phase 3):
    // When >=2 candidates produced diffs across distinct attempts yet none passed 100% alone,
    // spawn a 3rd isolated worktree fed BOTH unified diffs + BOTH exact failure tails to fuse
    // their strongest fixes and eliminate the remaining assertion failures.
    const editedCandidates = candidateResults.filter(
      (c) => c.changedFiles.length + c.deletedFiles.length > 0
    );
    if (
      !hasVerifiedWinner &&
      opts.enableCrossSynthesis !== false &&
      editedCandidates.length >= 2 &&
      !opts.signal.aborted
    ) {
      const synthIdx = candidateResults.length;
      const synthWtRoot = path.join(tmpBase, "cand-synth");
      const synthAdd = runGitSync(["worktree", "add", "--detach", synthWtRoot, "HEAD"], gitTopLevel);
      if (synthAdd.ok) {
        let synthJunction: string | null = null;
        if (hasMainNodeModules) {
          const wtNodeModules = path.join(synthWtRoot, "node_modules");
          if (!fs.existsSync(wtNodeModules)) {
            try {
              fs.symlinkSync(mainNodeModules, wtNodeModules, "junction");
              synthJunction = wtNodeModules;
            } catch {
              // Non-fatal
            }
          }
        }
        if (dirtyPatch.trim()) {
          runGitSync(["apply", "--whitespace=nowarn"], synthWtRoot, dirtyPatch);
        }
        createdWorktrees.push({ wtRoot: synthWtRoot, junctionPath: synthJunction });

        const synthPick: TournamentModelPick = {
          modelId: picks[0]?.modelId || opts.primaryModelChain[0] || "auto",
          family: picks[0]?.family || "other",
          strategyLabel: "Cross-Family Patch Synthesis",
          strategyHint:
            "Fuse the verified strengths of both partial patches and fix all remaining failures.",
        };
        const synthStart = Date.now();
        snapshots.push({
          id: `tour_${runId}_synth`,
          role: `Cross-Synthesis (${synthPick.modelId.split("::").pop() || synthPick.modelId})`,
          prompt: "Fusing cross-family partial fixes",
          status: "running",
          stepsCount: 0,
          summary: "Synthesizing strongest hunks from candidates...",
        });
        opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));

        const candidateDossiers = editedCandidates
          .slice(0, 2)
          .map((c) => {
            const d = candidateDeltas.get(c.candidateIndex);
            return [
              `=== CANDIDATE #${c.candidateIndex + 1} (${c.modelId} [${c.family}] · ${c.strategyLabel}) ===`,
              `Files: ${c.changedFiles.join(", ") || "(none)"} | exitCode=${c.verifyExitCode} | diagErr=${c.diagnosticErrors}`,
              `Verification output tail:\n${c.verifyOutputTail || c.error || "(none)"}`,
              `Unified diff:\n${d?.diffText || "(binary or untracked files)"}`,
            ].join("\n");
          })
          .join("\n\n");

        const synthWtCwd =
          relSubdir && !relSubdir.startsWith("..") ? path.join(synthWtRoot, relSubdir) : synthWtRoot;
        const synthPrompt = [
          "[TOURNAMENT CROSS-FAMILY SYNTHESIS]",
          "Multiple models attempted this problem in isolated worktrees and each solved part of it, but failed specific remaining checks.",
          "Inspect both candidate diffs and exact verification failures below, synthesize ONE clean minimal patch combining the valid fixes while resolving every remaining failure, and verify exit code 0.",
          "",
          "ORIGINAL PROBLEM:",
          opts.problem,
          "",
          opts.verifyCommand
            ? `REQUIRED VERIFICATION COMMAND: ${opts.verifyCommand}`
            : "Verify with `run_verification(kind='test')`.",
          "",
          candidateDossiers,
        ].join("\n");

        let synthStatus: "done" | "failed" = "done";
        let synthSummary = "";
        let synthError: string | undefined;
        try {
          if (opts.synthesisRunner) {
            const ov = await opts.synthesisRunner({
              candidateIndex: synthIdx,
              pick: synthPick,
              worktreeCwd: synthWtCwd,
              gitTopLevel: synthWtRoot,
              taskPrompt: synthPrompt,
              signal: opts.signal,
            });
            synthStatus = ov.status;
            synthSummary = ov.summary;
            synthError = ov.error;
          } else {
            const subRes = await runSingleSubagent({
              spec: {
                role: "Cross-Family Synthesizer",
                preset: "coder",
                allowWrite: true,
                prompt: synthPrompt,
                modelChainOverride: [synthPick.modelId, ...opts.primaryModelChain],
              },
              modelChain: [synthPick.modelId, ...opts.primaryModelChain],
              canUseLocalFs: true,
              localCwd: synthWtCwd,
              allowMutations: true,
              fileMap: new Map<string, string>(),
              signal: opts.signal,
              checkpointId: opts.checkpointId,
              maxSteps: Math.max(4, Math.min(10, opts.maxStepsPerCandidate ?? 8)),
              perStepTimeoutMs: 45_000,
            });
            synthStatus = subRes.status === "failed" ? "failed" : "done";
            synthSummary = subRes.summary;
            synthError = subRes.error;
          }
        } catch (err) {
          synthStatus = "failed";
          synthError = err instanceof Error ? err.message : String(err);
          synthSummary = `Synthesis error: ${synthError}`;
        }

        let synthExitCode = 1;
        let synthOutputTail = "";
        try {
          if (opts.verifyCommand) {
            const cmdRes = await executeLocalShellCommand(opts.verifyCommand, synthWtCwd);
            synthExitCode = cmdRes.exitCode;
            synthOutputTail = (cmdRes.output || "").trim().slice(-500);
          } else {
            const autoVer = await runProjectVerification(synthWtCwd, "test");
            synthExitCode = autoVer.exitCode;
            synthOutputTail = (autoVer.output || "").trim().slice(-500);
          }
        } catch (err) {
          synthExitCode = 1;
          synthOutputTail = err instanceof Error ? err.message : String(err);
        }

        const synthDelta = inspectWorktreeDelta(synthWtRoot);
        candidateDeltas.set(synthIdx, synthDelta);
        let synthDiagErr = 0;
        let synthQualWarn = 0;
        for (const relFile of synthDelta.changedFiles.slice(0, 12)) {
          const absFile = path.join(synthWtRoot, relFile);
          try {
            const diag = await getFileDiagnostics(absFile, synthWtCwd);
            synthDiagErr += diag.diagnostics.filter((d) => d.severity === "error").length;
            const text = synthDelta.fileContents.get(relFile)?.toString("utf8") || "";
            synthQualWarn += scanProposedCodeQuality(absFile, text).length;
          } catch {
            // Non-fatal
          }
        }

        const synthDur = Date.now() - synthStart;
        const synthPassed = synthExitCode === 0;
        const synthScore = scoreTournamentCandidate({
          verifyPassed: synthPassed,
          changedFilesCount: synthDelta.changedFiles.length + synthDelta.deletedFiles.length,
          diffLines: synthDelta.diffLines,
          diagnosticErrors: synthDiagErr,
          qualityWarnings: synthQualWarn,
          durationMs: synthDur,
        });

        const synthResult: TournamentCandidateResult = {
          candidateIndex: synthIdx,
          modelId: synthPick.modelId,
          family: synthPick.family,
          strategyLabel: synthPick.strategyLabel,
          status: synthStatus,
          verifyPassed: synthPassed,
          verifyExitCode: synthExitCode,
          verifyOutputTail: synthOutputTail,
          changedFiles: synthDelta.changedFiles,
          deletedFiles: synthDelta.deletedFiles,
          diffInsertions: synthDelta.diffInsertions,
          diffDeletions: synthDelta.diffDeletions,
          diffLines: synthDelta.diffLines,
          diagnosticErrors: synthDiagErr,
          qualityWarnings: synthQualWarn,
          durationMs: synthDur,
          score: synthScore,
          summary: synthSummary.slice(0, 600),
          ...(synthError ? { error: synthError } : {}),
        };
        candidateResults.push(synthResult);
        snapshots[snapshots.length - 1] = {
          ...snapshots[snapshots.length - 1],
          status: synthPassed ? "done" : "failed",
          durationMs: synthDur,
          summary: `${synthPassed ? "SYNTHESIS PASS" : "SYNTHESIS FAIL"} (score=${synthScore}, files=${synthDelta.changedFiles.length}, diff=${synthDelta.diffLines}L)`,
        };
        opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));

        if (synthPassed && synthDelta.changedFiles.length + synthDelta.deletedFiles.length > 0) {
          best = synthResult;
          hasVerifiedWinner = true;
          synthesizedWinner = true;
        }
      }
    }

    const appliedFiles: string[] = [];
    let appliedWinner = false;

    if (hasVerifiedWinner && best && opts.applyWinner !== false) {
      const winnerDelta = candidateDeltas.get(best.candidateIndex);
      if (winnerDelta) {
        const cpId = opts.checkpointId || `cp_tournament_${Date.now()}_${runId}`;
        for (const rel of winnerDelta.changedFiles) {
          const dest = path.join(gitTopLevel, rel);
          await recordFileCheckpointSnapshot({
            checkpointId: cpId,
            owner: opts.checkpointOwner,
            cwd: opts.cwd,
            targetPath: dest,
            label: `Pre-tournament snapshot (${best.modelId})`,
          });
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          const buf = winnerDelta.fileContents.get(rel);
          if (buf) {
            fs.writeFileSync(dest, buf);
            appliedFiles.push(rel);
            invalidateDiagnosticsCache(dest, opts.cwd);
            reindexFileInCodeGraph(opts.cwd, dest);
          }
        }
        for (const rel of winnerDelta.deletedFiles) {
          const dest = path.join(gitTopLevel, rel);
          await recordFileCheckpointSnapshot({
            checkpointId: cpId,
            owner: opts.checkpointOwner,
            cwd: opts.cwd,
            targetPath: dest,
            label: `Pre-tournament delete snapshot (${best.modelId})`,
          });
          if (fs.existsSync(dest)) {
            fs.rmSync(dest, { force: true });
            appliedFiles.push(rel);
          }
        }
        appliedWinner = appliedFiles.length > 0;
      }
    }

    const winnerReason = hasVerifiedWinner && best
      ? `${synthesizedWinner ? "Cross-Family Synthesis" : `Candidate #${best.candidateIndex + 1}`} (${best.modelId} · ${best.strategyLabel}) won with score ${best.score} (verify PASS, ${best.diagnosticErrors} diag errors, ${best.changedFiles.length} file(s), ${best.diffLines} diff lines).`
      : "No candidate produced a verified passing patch; main workspace left untouched.";

    // When no single candidate passed 100%, synthesize a compact comparative diagnostic brief
    // so the orchestrator can combine partial insights across families without starting from scratch.
    let comparativeSynthesisHint: string | undefined;
    if (!hasVerifiedWinner && candidateResults.length >= 2) {
      const lines = candidateResults.map((c) => {
        const files = c.changedFiles.slice(0, 6).join(", ") || "(no edits)";
        const errTail = (c.verifyOutputTail || c.error || "failed").replace(/\s+/g, " ").slice(0, 220);
        return `- Candidate #${c.candidateIndex + 1} (${c.modelId} [${c.family}] · ${c.strategyLabel}): files=[${files}], diagErr=${c.diagnosticErrors}, exit=${c.verifyExitCode}, tail="${errTail}"`;
      });
      comparativeSynthesisHint = [
        "Cross-family tournament comparative breakdown (combine the valid fixes and address remaining failures):",
        ...lines,
      ].join("\n");
    }

    return {
      ok: hasVerifiedWinner,
      appliedWinner,
      ...(synthesizedWinner ? { synthesizedWinner: true } : {}),
      winnerIndex: hasVerifiedWinner && best ? best.candidateIndex : null,
      winnerModel: hasVerifiedWinner && best ? best.modelId : null,
      winnerReason,
      appliedFiles,
      candidates: candidateResults,
      ...(comparativeSynthesisHint ? { comparativeSynthesisHint } : {}),
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      appliedWinner: false,
      winnerIndex: null,
      winnerModel: null,
      winnerReason: "Tournament aborted due to worktree error.",
      appliedFiles: [],
      candidates: [],
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    // Guaranteed cleanup: unlink junctions FIRST (never touch real node_modules!), remove worktrees, prune
    for (const wt of createdWorktrees) {
      if (wt.junctionPath) {
        safelyRemoveJunction(wt.junctionPath);
      }
      runGitSync(["worktree", "remove", "--force", wt.wtRoot], gitTopLevel);
    }
    runGitSync(["worktree", "prune"], gitTopLevel);
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // Ignore temp dir cleanup error
    }
  }
}
