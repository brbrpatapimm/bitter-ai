import "server-only";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runSingleSubagent } from "@/lib/subagents";
import { getBitterDataDir } from "@/lib/mcp-store";
import { analyzeTestIntegrity, type DiffEntryForIntegrity } from "@/lib/chat/turn-outcome/verifier";
import type { SubagentRunResult } from "@/lib/types";
import { captureWorkspaceStartManifest, readHeadBlobFingerprint } from "./baseline";
import { diffWorktreeAgainstBaseline } from "./delta";
import {
  buildCandidateTaskPrompt, buildSynthesisPrompt, formatCandidateSnapshotSummary,
  formatTournamentOutcome, hasEditedFiles, makeBaselineFailedCandidate,
  makeTournamentErrorResult, resolveWorktreeCwd, validateTournamentPreconditions,
} from "./prompts";
import {
  compareEligibleCandidates, evaluateCandidateEligibility, explainCandidateTieBreak,
  scoreTournamentCandidate, selectDiverseTournamentModels,
  type RunTournamentOptions, type TournamentCandidateResult, type TournamentCandidateRunner,
  type TournamentCandidateStatus, type TournamentModelPick, type TournamentSolveResult,
  type WorktreeDelta, type WorkspaceStartManifest,
} from "./types";
import {
  applyWinningWorktreeDeltaDetailed, cleanupTournamentWorktrees, provisionTournamentWorktree,
  runVerificationCommand, verifyWorktreeCandidate, type ProvisionedWorktree,
} from "./worktree";

async function executeCandidateAttempt(params: {
  idx: number;
  pick: TournamentModelPick;
  prov: ProvisionedWorktree;
  wtCwd: string;
  taskPrompt: string;
  opts: RunTournamentOptions;
  startManifest: WorkspaceStartManifest;
  customRunner?: TournamentCandidateRunner;
  snapshotIdx: number;
  snapshots: SubagentRunResult[];
  candidateDeltas: Map<number, WorktreeDelta>;
  roleOverride?: string;
  perStepTimeoutMs: number;
  summaryPrefix?: string;
}): Promise<TournamentCandidateResult> {
  const cStart = Date.now();
  let runStatus: TournamentCandidateStatus = "done";
  let runSummary = "";
  let runError: string | undefined;

  try {
    if (params.opts.signal.aborted) {
      runStatus = "cancelled";
      runSummary = "Cancelled before candidate execution.";
    } else if (params.customRunner) {
      const ov = await params.customRunner({
        candidateIndex: params.idx, pick: params.pick, worktreeCwd: params.wtCwd,
        gitTopLevel: params.prov.wtRoot, taskPrompt: params.taskPrompt, signal: params.opts.signal,
      });
      runStatus = params.opts.signal.aborted ? "cancelled" : ov.status;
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
      runStatus = params.opts.signal.aborted ? "cancelled" : subRes.status === "failed" ? "failed" : "done";
      runSummary = subRes.summary;
      runError = subRes.error;
    }
  } catch (err) {
    runStatus = params.opts.signal.aborted ? "cancelled" : "failed";
    runError = err instanceof Error ? err.message : String(err);
    runSummary = `${params.summaryPrefix ? "Synthesis" : "Candidate"} error: ${runError}`;
  }

  // 02.04: Measure candidate delta BEFORE running verification so test/build outputs cannot earn credit.
  const preVerifyDelta = diffWorktreeAgainstBaseline(
    params.prov.wtRoot, params.prov.baselineOverlay, params.startManifest.headOid, params.startManifest
  );
  params.candidateDeltas.set(params.idx, preVerifyDelta);

  const candidateDiffs: DiffEntryForIntegrity[] = [];
  for (const rel of preVerifyDelta.changedFiles) {
    const beforeBuf =
      params.startManifest.startContents.get(rel) ??
      readHeadBlobFingerprint(params.prov.wtRoot, params.startManifest.headOid, rel).buf;
    const afterBuf = preVerifyDelta.fileContents.get(rel);
    candidateDiffs.push({
      path: rel,
      originalContent: beforeBuf ? beforeBuf.toString("utf8") : "",
      proposedContent: afterBuf ? afterBuf.toString("utf8") : "",
    });
  }
  for (const rel of preVerifyDelta.deletedFiles) {
    const beforeBuf =
      params.startManifest.startContents.get(rel) ??
      readHeadBlobFingerprint(params.prov.wtRoot, params.startManifest.headOid, rel).buf;
    candidateDiffs.push({
      path: rel,
      originalContent: beforeBuf ? beforeBuf.toString("utf8") : "",
      proposedContent: "",
    });
  }
  const integrity = analyzeTestIntegrity(
    candidateDiffs,
    params.opts.evaluatorPaths?.length ? { evaluatorPaths: params.opts.evaluatorPaths } : undefined
  );
  const testIntegrityTampered = Boolean(integrity.requiresHumanReview || integrity.evaluatorTampered);

  const ver = await verifyWorktreeCandidate({
    wtRoot: params.prov.wtRoot, wtCwd: params.wtCwd, verifyCommand: params.opts.verifyCommand,
    signal: params.opts.signal, timeoutMs: params.opts.verifyTimeoutMs, preVerifyDelta,
  });
  if (params.opts.signal.aborted && runStatus === "done") runStatus = "cancelled";

  const combinedArtifacts = Array.from(new Set([...(preVerifyDelta.artifactFiles ?? []), ...ver.verifyArtifactFiles]));
  const durationMs = Date.now() - cStart;
  const elig = evaluateCandidateEligibility({
    baselineOk: true, status: runStatus, verifyStatus: ver.verifyStatus, verifyPassed: ver.verifyPassed,
    changedFilesCount: preVerifyDelta.changedFiles.length, deletedFilesCount: preVerifyDelta.deletedFiles.length,
    artifactFilesCount: combinedArtifacts.length,
    testIntegrityTampered,
    testIntegritySignals: integrity.tamperingSignals,
  });
  const score = scoreTournamentCandidate({
    verifyPassed: ver.verifyPassed,
    changedFilesCount: preVerifyDelta.changedFiles.length + preVerifyDelta.deletedFiles.length,
    diffLines: preVerifyDelta.diffLines, diagnosticErrors: ver.diagnosticErrors,
    qualityWarnings: ver.qualityWarnings, durationMs,
  });

  const result: TournamentCandidateResult = {
    candidateIndex: params.idx, modelId: params.pick.modelId, family: params.pick.family,
    strategyLabel: params.pick.strategyLabel, status: runStatus, baselineOk: true,
    verifyStatus: ver.verifyStatus, verifyPassed: ver.verifyPassed, verifyExitCode: ver.verifyExitCode,
    verifyOutputTail: ver.verifyOutputTail, eligible: elig.eligible, rejectionReasons: elig.rejectionReasons,
    ...(testIntegrityTampered ? { testIntegrityTampered: true, testIntegritySignals: integrity.tamperingSignals } : {}),
    changedFiles: preVerifyDelta.changedFiles, deletedFiles: preVerifyDelta.deletedFiles,
    renamedFiles: preVerifyDelta.renamedFiles ?? [], artifactFiles: combinedArtifacts,
    diffInsertions: preVerifyDelta.diffInsertions, diffDeletions: preVerifyDelta.diffDeletions,
    diffLines: preVerifyDelta.diffLines, diagnosticErrors: ver.diagnosticErrors,
    qualityWarnings: ver.qualityWarnings, durationMs, score, summary: runSummary.slice(0, 600),
    ...(runError ? { error: runError } : {}),
  };

  params.snapshots[params.snapshotIdx] = {
    ...params.snapshots[params.snapshotIdx],
    status: result.eligible ? "done" : "failed",
    durationMs,
    summary: formatCandidateSnapshotSummary(result, params.summaryPrefix),
  };
  params.opts.onCandidateUpdate?.(params.snapshots.map((s) => ({ ...s })));
  return result;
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
  startManifest: WorkspaceStartManifest;
  tmpBase: string;
  runId: string;
}): Promise<TournamentCandidateResult | null> {
  const { opts, picks, candidateResults, candidateDeltas, createdWorktrees, snapshots } = params;
  const synthesisSources = candidateResults.filter(
    (c) => c.baselineOk && c.status === "done" && hasEditedFiles(c)
  );
  if (opts.enableCrossSynthesis === false || synthesisSources.length < 2 || opts.signal.aborted) return null;

  const synthWtRoot = path.join(params.tmpBase, "cand-synth");
  const synthProv = provisionTournamentWorktree({
    gitTopLevel: params.gitTopLevel, wtRoot: synthWtRoot,
    mainNodeModules: params.mainNodeModules, hasMainNodeModules: params.hasMainNodeModules,
    startManifest: params.startManifest,
  });
  const synthPick: TournamentModelPick = {
    modelId: picks[0]?.modelId || opts.primaryModelChain[0] || "auto",
    family: picks[0]?.family || "other",
    strategyLabel: "Cross-Family Patch Synthesis",
    strategyHint: "Fuse the verified strengths of both partial patches and fix all remaining failures.",
  };
  if (!synthProv.ok) {
    candidateResults.push(makeBaselineFailedCandidate(candidateResults.length, synthPick, synthProv.error));
    return null;
  }
  createdWorktrees.push(synthProv.entry);

  snapshots.push({
    id: `tour_${params.runId}_synth`,
    role: `Cross-Synthesis (${synthPick.modelId.split("::").pop() || synthPick.modelId})`,
    prompt: "Fusing cross-family partial fixes", status: "running", stepsCount: 0,
    summary: "Synthesizing strongest hunks from candidates...",
  });
  opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));

  const synthResult = await executeCandidateAttempt({
    idx: candidateResults.length, pick: synthPick, prov: synthProv.entry,
    wtCwd: resolveWorktreeCwd(synthWtRoot, params.relSubdir),
    taskPrompt: buildSynthesisPrompt(synthesisSources, candidateDeltas, opts),
    opts, startManifest: params.startManifest, customRunner: opts.synthesisRunner,
    snapshotIdx: snapshots.length - 1, snapshots, candidateDeltas,
    roleOverride: "Cross-Family Synthesizer", perStepTimeoutMs: 45_000, summaryPrefix: "SYNTHESIS",
  });
  candidateResults.push(synthResult);
  return synthResult.eligible ? synthResult : null;
}

function cancelledResult(candidateResults: TournamentCandidateResult[], startedAt: number): TournamentSolveResult {
  return formatTournamentOutcome({
    hasVerifiedWinner: false, synthesizedWinner: false, previewOnly: false, cancelled: true,
    best: null, appliedFiles: [], candidateResults, startedAt,
  });
}

export async function runGitWorktreeTournament(opts: RunTournamentOptions): Promise<TournamentSolveResult> {
  const startedAt = Date.now();
  const pre = validateTournamentPreconditions(opts, startedAt);
  if (!pre.ok) return pre.result;
  const { gitTopLevel, relSubdir } = pre;

  const picks = selectDiverseTournamentModels(opts.liveModels, opts.primaryModelChain, opts.candidatesCount ?? 2);
  const startManifest = captureWorkspaceStartManifest(gitTopLevel);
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
    const provisioned: Array<{ ok: true; entry: ProvisionedWorktree } | { ok: false; error: string }> = [];

    for (let i = 0; i < picks.length; i++) {
      if (opts.signal.aborted) return cancelledResult([], startedAt);
      const wtRoot = path.join(tmpBase, `cand-${i}`);
      const prov = provisionTournamentWorktree({ gitTopLevel, wtRoot, mainNodeModules, hasMainNodeModules, startManifest });
      provisioned.push(prov);
      if (prov.ok) createdWorktrees.push(prov.entry);
    }

    const candidateResults = await Promise.all(
      picks.map((pick, idx) => {
        const prov = provisioned[idx];
        if (!prov.ok) {
          const failed = makeBaselineFailedCandidate(idx, pick, prov.error);
          snapshots[idx] = { ...snapshots[idx], status: "failed", summary: formatCandidateSnapshotSummary(failed) };
          opts.onCandidateUpdate?.(snapshots.map((s) => ({ ...s })));
          return Promise.resolve(failed);
        }
        return executeCandidateAttempt({
          idx, pick, prov: prov.entry, wtCwd: resolveWorktreeCwd(prov.entry.wtRoot, relSubdir),
          taskPrompt: buildCandidateTaskPrompt(idx, pick, opts),
          opts, startManifest, customRunner: opts.candidateRunner,
          snapshotIdx: idx, snapshots, candidateDeltas, perStepTimeoutMs: 75_000,
        });
      })
    );
    if (opts.signal.aborted) return cancelledResult(candidateResults, startedAt);

    // 02.05: Filter strictly eligible candidates BEFORE sorting with deterministic tie-break.
    const eligibleDirect = candidateResults.filter((c) => c.eligible).sort(compareEligibleCandidates);
    let best: TournamentCandidateResult | null = eligibleDirect[0] ?? null;
    const tieBreakReason =
      eligibleDirect.length >= 2 ? explainCandidateTieBreak(eligibleDirect[0], eligibleDirect[1]) : undefined;
    let synthesizedWinner = false;
    if (!best) {
      const synthWin = await tryRunCrossFamilySynthesis({
        opts, picks, candidateResults, candidateDeltas, createdWorktrees, snapshots,
        gitTopLevel, relSubdir, mainNodeModules, hasMainNodeModules, startManifest, tmpBase, runId,
      });
      if (synthWin) {
        best = synthWin;
        synthesizedWinner = true;
      }
    }
    if (opts.signal.aborted) return cancelledResult(candidateResults, startedAt);

    if (!best || opts.applyWinner === false) {
      return formatTournamentOutcome({
        hasVerifiedWinner: Boolean(best), synthesizedWinner, previewOnly: Boolean(best),
        cancelled: false, best, appliedFiles: [], candidateResults, startedAt, tieBreakReason,
      });
    }

    const winnerDelta = candidateDeltas.get(best.candidateIndex);
    if (!winnerDelta) {
      return makeTournamentErrorResult(startedAt, "Winner delta missing.", "Internal error: missing winner delta.", { candidates: candidateResults });
    }

    const applyRes = await applyWinningWorktreeDeltaDetailed({
      winnerDelta, winnerModelId: best.modelId, gitTopLevel, cwd: opts.cwd,
      checkpointId: opts.checkpointId || `cp_tournament_${Date.now()}_${runId}`,
      checkpointOwner: opts.checkpointOwner, startManifest,
    });
    if (!applyRes.ok) {
      let preservedRecoveryPath: string | undefined;
      try {
        const recDir = path.join(getBitterDataDir(), "tournament-recovery");
        fs.mkdirSync(recDir, { recursive: true });
        const patchPath = path.join(recDir, `tournament-${runId}-cand${best.candidateIndex + 1}.patch`);
        const metaPath = path.join(recDir, `tournament-${runId}-cand${best.candidateIndex + 1}.json`);
        fs.writeFileSync(patchPath, winnerDelta.diffText || "", "utf8");
        fs.writeFileSync(
          metaPath,
          JSON.stringify(
            {
              runId,
              createdAt: new Date().toISOString(),
              winnerIndex: best.candidateIndex,
              winnerModel: best.modelId,
              changedFiles: winnerDelta.changedFiles,
              deletedFiles: winnerDelta.deletedFiles,
              conflicts: applyRes.conflicts,
              failedFiles: applyRes.failedFiles,
              patchPath,
            },
            null,
            2
          ),
          "utf8"
        );
        preservedRecoveryPath = patchPath;
      } catch {
        // Non-fatal recovery export failure
      }
      return formatTournamentOutcome({
        hasVerifiedWinner: true, synthesizedWinner, previewOnly: false, cancelled: false,
        best, appliedFiles: applyRes.appliedFiles, candidateResults, startedAt,
        applyConflict: applyRes.conflict, conflictFiles: applyRes.conflicts,
        partialApply: applyRes.partialApply, rolledBackFiles: applyRes.rolledBackFiles,
        failedApplyFiles: applyRes.failedFiles, applyError: applyRes.error,
        tieBreakReason,
        ...(preservedRecoveryPath ? { preservedRecoveryPath } : {}),
      });
    }

    const postApplyVerification = await runVerificationCommand({
      cwd: opts.cwd, verifyCommand: opts.verifyCommand, signal: opts.signal, timeoutMs: opts.verifyTimeoutMs,
    });

    return formatTournamentOutcome({
      hasVerifiedWinner: true, synthesizedWinner, previewOnly: false, cancelled: false,
      best, appliedFiles: applyRes.appliedFiles, candidateResults, startedAt, postApplyVerification,
      verificationDrift: Boolean(!postApplyVerification.passed && best.verifyPassed),
      tieBreakReason,
    });
  } catch (err) {
    return makeTournamentErrorResult(startedAt, "Tournament aborted due to worktree error.", err instanceof Error ? err.message : String(err));
  } finally {
    cleanupTournamentWorktrees(createdWorktrees, gitTopLevel, tmpBase);
  }
}
