import "server-only";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runSingleSubagent } from "@/lib/subagents";
import type { SubagentRunResult } from "@/lib/types";
import {
  scoreTournamentCandidate,
  selectDiverseTournamentModels,
  type RunTournamentOptions,
  type TournamentCandidateResult,
  type TournamentCandidateRunner,
  type TournamentModelPick,
  type TournamentSolveResult,
  type WorktreeDelta,
} from "./types";
import {
  applyWinningWorktreeDelta,
  cleanupTournamentWorktrees,
  provisionTournamentWorktree,
  runGitSync,
  verifyAndInspectWorktree,
  type ProvisionedWorktree,
} from "./worktree";
import {
  buildCandidateTaskPrompt,
  buildSynthesisPrompt,
  formatTournamentOutcome,
  hasEditedFiles,
  makeTournamentErrorResult,
  resolveWorktreeCwd,
  validateTournamentPreconditions,
} from "./prompts";

async function executeCandidateAttempt(params: {
  idx: number;
  pick: TournamentModelPick;
  wtRoot: string;
  wtCwd: string;
  taskPrompt: string;
  opts: RunTournamentOptions;
  customRunner?: TournamentCandidateRunner;
  snapshotIdx: number;
  snapshots: SubagentRunResult[];
  candidateDeltas: Map<number, WorktreeDelta>;
  roleOverride?: string;
  perStepTimeoutMs: number;
  summaryPrefix?: string;
}): Promise<TournamentCandidateResult> {
  const cStart = Date.now();
  let runStatus: "done" | "failed" = "done";
  let runSummary = "";
  let runError: string | undefined;

  try {
    if (params.customRunner) {
      const ov = await params.customRunner({
        candidateIndex: params.idx, pick: params.pick, worktreeCwd: params.wtCwd,
        gitTopLevel: params.wtRoot, taskPrompt: params.taskPrompt, signal: params.opts.signal,
      });
      runStatus = ov.status;
      runSummary = ov.summary;
      runError = ov.error;
    } else {
      const subRes = await runSingleSubagent({
        spec: {
          role: params.roleOverride ?? `Tournament #${params.idx + 1} (${params.pick.strategyLabel})`,
          preset: "coder", allowWrite: true, prompt: params.taskPrompt,
          ...(params.roleOverride ? { modelChainOverride: [params.pick.modelId, ...params.opts.primaryModelChain] } : {}),
        },
        modelChain: [params.pick.modelId, ...params.opts.primaryModelChain.filter((m) => m !== params.pick.modelId)],
        canUseLocalFs: true, localCwd: params.wtCwd, allowMutations: true, fileMap: new Map(),
        signal: params.opts.signal, checkpointId: params.opts.checkpointId,
        maxSteps: params.opts.maxStepsPerCandidate ?? 10, perStepTimeoutMs: params.perStepTimeoutMs,
        onProgress: (upd) => {
          params.snapshots[params.snapshotIdx] = {
            ...params.snapshots[params.snapshotIdx],
            stepsCount: upd.stepsCount,
            summary: upd.summary || params.snapshots[params.snapshotIdx].summary,
          };
          params.opts.onCandidateUpdate?.(params.snapshots.map((s) => ({ ...s })));
        },
      });
      runStatus = subRes.status === "failed" ? "failed" : "done";
      runSummary = subRes.summary;
      runError = subRes.error;
    }
  } catch (err) {
    runStatus = "failed";
    runError = err instanceof Error ? err.message : String(err);
    runSummary = `${params.summaryPrefix ? "Synthesis" : "Candidate"} error: ${runError}`;
  }

  const ver = await verifyAndInspectWorktree({ wtRoot: params.wtRoot, wtCwd: params.wtCwd, verifyCommand: params.opts.verifyCommand });
  params.candidateDeltas.set(params.idx, ver.delta);

  const durationMs = Date.now() - cStart;
  const verifyPassed = ver.verifyExitCode === 0;
  const score = scoreTournamentCandidate({
    verifyPassed, changedFilesCount: ver.delta.changedFiles.length + ver.delta.deletedFiles.length,
    diffLines: ver.delta.diffLines, diagnosticErrors: ver.diagnosticErrors,
    qualityWarnings: ver.qualityWarnings, durationMs,
  });

  const label = params.summaryPrefix ? (verifyPassed ? "SYNTHESIS PASS" : "SYNTHESIS FAIL") : (verifyPassed ? "PASS" : "FAIL");
  params.snapshots[params.snapshotIdx] = {
    ...params.snapshots[params.snapshotIdx],
    status: verifyPassed ? "done" : "failed",
    durationMs,
    summary: `${label} (score=${score}, files=${ver.delta.changedFiles.length}, diff=${ver.delta.diffLines}L, diagErr=${ver.diagnosticErrors})`,
  };
  params.opts.onCandidateUpdate?.(params.snapshots.map((s) => ({ ...s })));

  return {
    candidateIndex: params.idx, modelId: params.pick.modelId, family: params.pick.family,
    strategyLabel: params.pick.strategyLabel, status: runStatus, verifyPassed,
    verifyExitCode: ver.verifyExitCode, verifyOutputTail: ver.verifyOutputTail,
    changedFiles: ver.delta.changedFiles, deletedFiles: ver.delta.deletedFiles,
    diffInsertions: ver.delta.diffInsertions, diffDeletions: ver.delta.diffDeletions,
    diffLines: ver.delta.diffLines, diagnosticErrors: ver.diagnosticErrors,
    qualityWarnings: ver.qualityWarnings, durationMs, score, summary: runSummary.slice(0, 600),
    ...(runError ? { error: runError } : {}),
  };
}

async function tryRunCrossFamilySynthesis(params: {
  opts: RunTournamentOptions;
  picks: TournamentModelPick[];
  candidateResults: TournamentCandidateResult[];
  candidateDeltas: Map<number, WorktreeDelta>;
  createdWorktrees: ProvisionedWorktree[];
  snapshots: SubagentRunResult[];
  gitTopLevel: string;
  relSubdir: string;
  mainNodeModules: string;
  hasMainNodeModules: boolean;
  dirtyPatch: string;
  tmpBase: string;
  runId: string;
}): Promise<TournamentCandidateResult | null> {
  const { opts, picks, candidateResults, candidateDeltas, createdWorktrees, snapshots } = params;
  const editedCandidates = candidateResults.filter((c) => hasEditedFiles(c));
  if (opts.enableCrossSynthesis === false || editedCandidates.length < 2 || opts.signal.aborted) return null;

  const synthWtRoot = path.join(params.tmpBase, "cand-synth");
  const synthProv = provisionTournamentWorktree({
    gitTopLevel: params.gitTopLevel, wtRoot: synthWtRoot,
    mainNodeModules: params.mainNodeModules, hasMainNodeModules: params.hasMainNodeModules, dirtyPatch: params.dirtyPatch,
  });
  if (!synthProv.ok) return null;
  createdWorktrees.push(synthProv.entry);

  const synthPick: TournamentModelPick = {
    modelId: picks[0]?.modelId || opts.primaryModelChain[0] || "auto",
    family: picks[0]?.family || "other",
    strategyLabel: "Cross-Family Patch Synthesis",
    strategyHint: "Fuse the verified strengths of both partial patches and fix all remaining failures.",
  };
  snapshots.push({
    id: `tour_${params.runId}_synth`,
    role: `Cross-Synthesis (${synthPick.modelId.split("::").pop() || synthPick.modelId})`,
    prompt: "Fusing cross-family partial fixes", status: "running", stepsCount: 0,
    summary: "Synthesizing strongest hunks from candidates...",
  });
  opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));

  const synthResult = await executeCandidateAttempt({
    idx: candidateResults.length, pick: synthPick, wtRoot: synthWtRoot,
    wtCwd: resolveWorktreeCwd(synthWtRoot, params.relSubdir),
    taskPrompt: buildSynthesisPrompt(editedCandidates, candidateDeltas, opts),
    opts, customRunner: opts.synthesisRunner, snapshotIdx: snapshots.length - 1, snapshots, candidateDeltas,
    roleOverride: "Cross-Family Synthesizer", perStepTimeoutMs: 45_000, summaryPrefix: "SYNTHESIS",
  });
  candidateResults.push(synthResult);
  return synthResult.verifyPassed && hasEditedFiles(synthResult) ? synthResult : null;
}

export async function runGitWorktreeTournament(opts: RunTournamentOptions): Promise<TournamentSolveResult> {
  const startedAt = Date.now();
  const pre = validateTournamentPreconditions(opts, startedAt);
  if (!pre.ok) return pre.result;
  const { gitTopLevel } = pre;

  const relSubdir = path.relative(gitTopLevel, path.resolve(opts.cwd));
  const picks = selectDiverseTournamentModels(opts.liveModels, opts.primaryModelChain, opts.candidatesCount ?? 2);
  const dirtyDiffRes = runGitSync(["diff", "HEAD", "--binary"], gitTopLevel);
  const dirtyPatch = dirtyDiffRes.ok ? dirtyDiffRes.stdout : "";
  const runId = randomUUID().slice(0, 8);
  const tmpBase = path.join(os.tmpdir(), `bitter-tournament-${runId}`);
  fs.mkdirSync(tmpBase, { recursive: true });

  const createdWorktrees: ProvisionedWorktree[] = [];
  const snapshots: SubagentRunResult[] = picks.map((p, i) => ({
    id: `tour_${runId}_${i}`,
    role: `Candidate ${i + 1} (${p.family}: ${p.modelId.split("::").pop() || p.modelId})`,
    prompt: opts.problem.slice(0, 240), status: "running", stepsCount: 0,
    summary: `Isolated worktree · ${p.strategyLabel}`,
  }));
  opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));
  const candidateDeltas = new Map<number, WorktreeDelta>();

  try {
    const mainNodeModules = path.join(gitTopLevel, "node_modules");
    const hasMainNodeModules = fs.existsSync(mainNodeModules);
    const worktreeDirs: string[] = [];

    for (let i = 0; i < picks.length; i++) {
      const wtRoot = path.join(tmpBase, `cand-${i}`);
      const prov = provisionTournamentWorktree({ gitTopLevel, wtRoot, mainNodeModules, hasMainNodeModules, dirtyPatch });
      if (!prov.ok) throw new Error(`Failed creating git worktree #${i}: ${prov.error}`);
      createdWorktrees.push(prov.entry);
      worktreeDirs.push(wtRoot);
    }

    const candidateResults = await Promise.all(
      picks.map((pick, idx) =>
        executeCandidateAttempt({
          idx, pick, wtRoot: worktreeDirs[idx], wtCwd: resolveWorktreeCwd(worktreeDirs[idx], relSubdir),
          taskPrompt: buildCandidateTaskPrompt(idx, pick, opts),
          opts, customRunner: opts.candidateRunner, snapshotIdx: idx, snapshots, candidateDeltas, perStepTimeoutMs: 75_000,
        })
      )
    );

    let best: TournamentCandidateResult | null = [...candidateResults].sort((a, b) => b.score - a.score)[0] ?? null;
    let hasVerifiedWinner = Boolean(best?.verifyPassed && hasEditedFiles(best));
    let synthesizedWinner = false;

    if (!hasVerifiedWinner) {
      const synthWin = await tryRunCrossFamilySynthesis({
        opts, picks, candidateResults, candidateDeltas, createdWorktrees, snapshots,
        gitTopLevel, relSubdir, mainNodeModules, hasMainNodeModules, dirtyPatch, tmpBase, runId,
      });
      if (synthWin) {
        best = synthWin;
        hasVerifiedWinner = true;
        synthesizedWinner = true;
      }
    }

    let appliedFiles: string[] = [];
    const winnerDelta = hasVerifiedWinner && best && opts.applyWinner !== false ? candidateDeltas.get(best.candidateIndex) : undefined;
    if (winnerDelta && best) {
      appliedFiles = await applyWinningWorktreeDelta({
        winnerDelta, winnerModelId: best.modelId, gitTopLevel, cwd: opts.cwd,
        checkpointId: opts.checkpointId || `cp_tournament_${Date.now()}_${runId}`, checkpointOwner: opts.checkpointOwner,
      });
    }

    return formatTournamentOutcome({
      hasVerifiedWinner, synthesizedWinner, best, appliedFiles, candidateResults, startedAt,
    });
  } catch (err) {
    return makeTournamentErrorResult(startedAt, "Tournament aborted due to worktree error.", err instanceof Error ? err.message : String(err));
  } finally {
    cleanupTournamentWorktrees(createdWorktrees, gitTopLevel, tmpBase);
  }
}
