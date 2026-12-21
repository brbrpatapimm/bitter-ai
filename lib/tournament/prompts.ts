import "server-only";
import fs from "node:fs";
import path from "node:path";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import type {
  PostApplyVerificationResult,
  RunTournamentOptions,
  TournamentApplyConflict,
  TournamentCandidateResult,
  TournamentModelPick,
  TournamentSolveResult,
  WorktreeDelta,
} from "./types";
import { runGitSync } from "./baseline";

import { evaluateCandidateEligibility } from "./types";

export function makeBaselineFailedCandidate(
  idx: number,
  pick: TournamentModelPick,
  error: string
): TournamentCandidateResult {
  const elig = evaluateCandidateEligibility({
    baselineOk: false, status: "failed", verifyStatus: "skipped", verifyPassed: false,
    changedFilesCount: 0, deletedFilesCount: 0, artifactFilesCount: 0,
  });
  return {
    candidateIndex: idx, modelId: pick.modelId, family: pick.family, strategyLabel: pick.strategyLabel,
    status: "failed", baselineOk: false, verifyStatus: "skipped", verifyPassed: false,
    verifyExitCode: 1, verifyOutputTail: "", eligible: elig.eligible, rejectionReasons: elig.rejectionReasons,
    changedFiles: [], deletedFiles: [], renamedFiles: [], artifactFiles: [],
    diffInsertions: 0, diffDeletions: 0, diffLines: 0, diagnosticErrors: 0, qualityWarnings: 0,
    durationMs: 0, score: -2_000, summary: `Baseline replication failed: ${error}`, error,
  };
}

export function formatCandidateSnapshotSummary(cand: TournamentCandidateResult, prefix?: string): string {
  const tag = prefix ? "SYNTHESIS " : "";
  if (cand.eligible) {
    return `${tag}ELIGIBLE PASS (score=${cand.score}, files=${cand.changedFiles.length + cand.deletedFiles.length}, diff=${cand.diffLines}L, diagErr=${cand.diagnosticErrors})`;
  }
  return `${tag}REJECTED [${cand.rejectionReasons.join(", ")}] (status=${cand.status}, verify=${cand.verifyStatus}, files=${cand.changedFiles.length + cand.deletedFiles.length})`;
}

export function makeTournamentErrorResult(
  startedAt: number,
  winnerReason: string,
  error: string,
  extra?: Partial<TournamentSolveResult>
): TournamentSolveResult {
  return {
    ok: false, appliedWinner: false, winnerIndex: null, winnerModel: null,
    winnerReason, appliedFiles: [], candidates: [], durationMs: Date.now() - startedAt, error,
    ...extra,
  };
}

function safeRealpath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

export function validateTournamentPreconditions(
  opts: RunTournamentOptions,
  startedAt: number
): { ok: true; gitTopLevel: string; relSubdir: string } | { ok: false; result: TournamentSolveResult } {
  if (opts.signal.aborted) {
    return {
      ok: false,
      result: makeTournamentErrorResult(startedAt, "Tournament cancelled before start.", "Aborted by caller signal.", { cancelled: true }),
    };
  }
  const rootCheck = runGitSync(["rev-parse", "--show-toplevel"], opts.cwd);
  if (!rootCheck.ok || !rootCheck.stdout.trim()) {
    return {
      ok: false,
      result: makeTournamentErrorResult(startedAt, "Workspace is not a Git repository.", "Git-Worktree Tournament requires a Git repository (`git init` first)."),
    };
  }
  const realTop = safeRealpath(rootCheck.stdout.trim());
  const realCwd = safeRealpath(opts.cwd);
  const relSubdir = path.relative(realTop, realCwd);
  // Preserve caller's cwd spelling when caller is at repo root (avoids Windows 8.3 short-path mismatch with checkpoints).
  const gitTopLevel = relSubdir === "" ? path.resolve(opts.cwd) : realTop;
  if (!runGitSync(["rev-parse", "--verify", "HEAD"], gitTopLevel).ok) {
    return {
      ok: false,
      result: makeTournamentErrorResult(startedAt, "Git repository has no commits yet.", "Git-Worktree Tournament requires at least 1 commit (`HEAD`) to branch detached worktrees."),
    };
  }
  if (opts.verifyCommand) {
    const cmdPolicy = evaluateLocalCommandPolicy(opts.verifyCommand);
    if (!cmdPolicy.allowed) {
      return {
        ok: false,
        result: makeTournamentErrorResult(startedAt, "Blocked verify command.", `Verify command blocked by safety policy: ${cmdPolicy.reason}`),
      };
    }
  }
  return { ok: true, gitTopLevel, relSubdir };
}

export function resolveWorktreeCwd(wtRoot: string, relSubdir: string): string {
  return relSubdir && !relSubdir.startsWith("..") ? path.join(wtRoot, relSubdir) : wtRoot;
}

export function hasEditedFiles(cand: TournamentCandidateResult | null): boolean {
  return Boolean(cand && cand.changedFiles.length + cand.deletedFiles.length > 0);
}

export function buildCandidateTaskPrompt(idx: number, pick: TournamentModelPick, opts: RunTournamentOptions): string {
  return [
    `[TOURNAMENT CANDIDATE #${idx + 1} — ${pick.strategyLabel}]`,
    pick.strategyHint, "", "PROBLEM TO SOLVE:", opts.problem, "",
    opts.verifyCommand
      ? `REQUIRED VERIFICATION COMMAND (must pass exit code 0): ${opts.verifyCommand}`
      : "REQUIRED VERIFICATION: Run `run_verification(kind='test')` (or project tests/typecheck) until exit code 0.",
    "", "Rules: You are working in an isolated Git worktree. Do NOT run `git commit` or `git push`. Edit only what is needed to fix the problem cleanly and verify it passes.",
  ].join("\n");
}

export function buildSynthesisPrompt(
  editedCandidates: TournamentCandidateResult[],
  candidateDeltas: Map<number, WorktreeDelta>,
  opts: RunTournamentOptions
): string {
  const dossiers = editedCandidates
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
  return [
    "[TOURNAMENT CROSS-FAMILY SYNTHESIS]",
    "Multiple models attempted this problem in isolated worktrees and each solved part of it, but failed specific remaining checks.",
    "Inspect both candidate diffs and exact verification failures below, synthesize ONE clean minimal patch combining the valid fixes while resolving every remaining failure, and verify exit code 0.",
    "", "ORIGINAL PROBLEM:", opts.problem, "",
    opts.verifyCommand ? `REQUIRED VERIFICATION COMMAND: ${opts.verifyCommand}` : "Verify with `run_verification(kind='test')`.",
    "", dossiers,
  ].join("\n");
}

function buildComparativeHint(candidateResults: TournamentCandidateResult[]): string | undefined {
  if (candidateResults.length < 2) return undefined;
  return [
    "Cross-family tournament comparative breakdown (rejected candidates and reasons):",
    ...candidateResults.map((c) => {
      const files = c.changedFiles.slice(0, 6).join(", ") || "(no relevant edits)";
      const reasons = c.rejectionReasons.join(", ") || "none";
      const errTail = (c.verifyOutputTail || c.error || "failed").replace(/\s+/g, " ").slice(0, 180);
      return `- Candidate #${c.candidateIndex + 1} (${c.modelId} [${c.family}] · ${c.strategyLabel}): status=${c.status}, verify=${c.verifyStatus}, rejected=[${reasons}], files=[${files}], tail="${errTail}"`;
    }),
  ].join("\n");
}

interface FormatOutcomeParams {
  hasVerifiedWinner: boolean;
  synthesizedWinner: boolean;
  previewOnly: boolean;
  cancelled: boolean;
  best: TournamentCandidateResult | null;
  appliedFiles: string[];
  candidateResults: TournamentCandidateResult[];
  startedAt: number;
  applyConflict?: boolean;
  conflictFiles?: TournamentApplyConflict[];
  partialApply?: boolean;
  rolledBackFiles?: string[];
  failedApplyFiles?: string[];
  postApplyVerification?: PostApplyVerificationResult;
  verificationDrift?: boolean;
  preservedRecoveryPath?: string;
  tieBreakReason?: string;
  applyError?: string;
}

function formatAppliedWinnerOutcome(params: FormatOutcomeParams, best: TournamentCandidateResult): TournamentSolveResult {
  const { synthesizedWinner, appliedFiles, candidateResults, startedAt, postApplyVerification } = params;
  const synthTag = synthesizedWinner ? { synthesizedWinner: true as const } : {};
  const tieTag = params.tieBreakReason ? { tieBreakReason: params.tieBreakReason } : {};
  const recoveryTag = params.preservedRecoveryPath
    ? { preservedRecoveryPath: params.preservedRecoveryPath }
    : {};
  const recoverySuffix = params.preservedRecoveryPath
    ? ` Recovery patch saved at: ${params.preservedRecoveryPath}`
    : "";
  const winnerLabel = synthesizedWinner ? "Cross-Family Synthesis" : `Candidate #${best.candidateIndex + 1}`;
  if (params.applyConflict) {
    return {
      ok: false, appliedWinner: false, applyConflict: true, conflictFiles: params.conflictFiles, ...synthTag, ...tieTag, ...recoveryTag,
      winnerIndex: best.candidateIndex, winnerModel: best.modelId,
      winnerReason: `Apply blocked: workspace file(s) changed during tournament (${(params.conflictFiles ?? []).map((c) => c.path).join(", ")}); user edits preserved.${recoverySuffix}`,
      appliedFiles: [], candidates: candidateResults, durationMs: Date.now() - startedAt, error: params.applyError,
    };
  }
  if (params.partialApply) {
    return {
      ok: false, appliedWinner: false, partialApply: true,
      rolledBackFiles: params.rolledBackFiles, failedApplyFiles: params.failedApplyFiles, ...synthTag, ...tieTag, ...recoveryTag,
      winnerIndex: best.candidateIndex, winnerModel: best.modelId,
      winnerReason: `Apply failed mid-way on ${(params.failedApplyFiles ?? []).join(", ")}; rolled back ${(params.rolledBackFiles ?? []).length} file(s).${recoverySuffix}`,
      appliedFiles, candidates: candidateResults, durationMs: Date.now() - startedAt, error: params.applyError,
    };
  }
  if (postApplyVerification && !postApplyVerification.passed) {
    return {
      ok: false, appliedWinner: appliedFiles.length > 0, postApplyVerification,
      verificationDrift: Boolean(params.verificationDrift ?? best.verifyPassed), ...synthTag, ...tieTag,
      winnerIndex: best.candidateIndex, winnerModel: best.modelId,
      winnerReason: `Patch applied (${appliedFiles.length} file(s)) but post-apply verification in main workspace failed (exit=${postApplyVerification.exitCode}, drifted from worktree pass).`,
      appliedFiles, candidates: candidateResults, durationMs: Date.now() - startedAt,
      error: postApplyVerification.outputTail || "Post-apply verification failed.",
    };
  }
  return {
    ok: true, appliedWinner: appliedFiles.length > 0, ...synthTag, ...tieTag,
    ...(postApplyVerification ? { postApplyVerification } : {}),
    winnerIndex: best.candidateIndex, winnerModel: best.modelId,
    winnerReason: `${winnerLabel} (${best.modelId} · ${best.strategyLabel}) won with score ${best.score} (verify PASS, ${best.diagnosticErrors} diag errors, ${best.changedFiles.length} file(s), ${best.diffLines} diff lines${params.tieBreakReason ? `; ${params.tieBreakReason}` : ""}).`,
    appliedFiles, candidates: candidateResults, durationMs: Date.now() - startedAt,
  };
}

export function formatTournamentOutcome(params: FormatOutcomeParams): TournamentSolveResult {
  const { hasVerifiedWinner, synthesizedWinner, previewOnly, cancelled, best, candidateResults, startedAt } = params;
  if (cancelled) {
    return {
      ok: false, appliedWinner: false, cancelled: true, winnerIndex: null, winnerModel: null,
      winnerReason: "Tournament cancelled before completion; main workspace left untouched.",
      appliedFiles: [], candidates: candidateResults, durationMs: Date.now() - startedAt,
      error: "Aborted by caller signal.",
    };
  }
  if (!hasVerifiedWinner || !best) {
    const reasonsSummary = candidateResults
      .map((c) => `#${c.candidateIndex + 1}: ${c.rejectionReasons.join("+") || "ineligible"}`)
      .join("; ");
    return {
      ok: false, appliedWinner: false, winnerIndex: null, winnerModel: null,
      winnerReason: `No eligible verified winner (${reasonsSummary || "no candidates"}); main workspace left untouched.`,
      appliedFiles: [], candidates: candidateResults,
      comparativeSynthesisHint: buildComparativeHint(candidateResults),
      durationMs: Date.now() - startedAt,
    };
  }
  if (previewOnly) {
    const label = synthesizedWinner ? "Cross-Family Synthesis" : `Candidate #${best.candidateIndex + 1}`;
    return {
      ok: true, appliedWinner: false, previewOnly: true,
      ...(synthesizedWinner ? { synthesizedWinner: true } : {}),
      ...(params.tieBreakReason ? { tieBreakReason: params.tieBreakReason } : {}),
      winnerIndex: best.candidateIndex, winnerModel: best.modelId,
      winnerReason: `Preview only — winning patch from ${label} (${best.modelId}) was NOT applied to the main workspace (score ${best.score}, ${best.changedFiles.length + best.deletedFiles.length} file(s)${params.tieBreakReason ? `; ${params.tieBreakReason}` : ""}).`,
      appliedFiles: [], candidates: candidateResults, durationMs: Date.now() - startedAt,
    };
  }
  return formatAppliedWinnerOutcome(params, best);
}
