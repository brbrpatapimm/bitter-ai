import "server-only";
import path from "node:path";
import { evaluateLocalCommandPolicy } from "@/lib/command-policy";
import type {
  RunTournamentOptions,
  TournamentCandidateResult,
  TournamentModelPick,
  TournamentSolveResult,
  WorktreeDelta,
} from "./types";
import { runGitSync } from "./worktree";

export function makeTournamentErrorResult(
  startedAt: number,
  winnerReason: string,
  error: string
): TournamentSolveResult {
  return {
    ok: false, appliedWinner: false, winnerIndex: null, winnerModel: null,
    winnerReason, appliedFiles: [], candidates: [], durationMs: Date.now() - startedAt, error,
  };
}

export function validateTournamentPreconditions(
  opts: RunTournamentOptions,
  startedAt: number
): { ok: true; gitTopLevel: string } | { ok: false; result: TournamentSolveResult } {
  const rootCheck = runGitSync(["rev-parse", "--show-toplevel"], opts.cwd);
  if (!rootCheck.ok || !rootCheck.stdout.trim()) {
    return {
      ok: false,
      result: makeTournamentErrorResult(startedAt, "Workspace is not a Git repository.", "Git-Worktree Tournament requires a Git repository (`git init` first)."),
    };
  }
  const gitTopLevel = path.resolve(rootCheck.stdout.trim());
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
  return { ok: true, gitTopLevel };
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

export function formatTournamentOutcome(params: {
  hasVerifiedWinner: boolean;
  synthesizedWinner: boolean;
  best: TournamentCandidateResult | null;
  appliedFiles: string[];
  candidateResults: TournamentCandidateResult[];
  startedAt: number;
}): TournamentSolveResult {
  const { hasVerifiedWinner, synthesizedWinner, best, appliedFiles, candidateResults, startedAt } = params;
  const winnerReason = hasVerifiedWinner && best
    ? `${synthesizedWinner ? "Cross-Family Synthesis" : `Candidate #${best.candidateIndex + 1}`} (${best.modelId} · ${best.strategyLabel}) won with score ${best.score} (verify PASS, ${best.diagnosticErrors} diag errors, ${best.changedFiles.length} file(s), ${best.diffLines} diff lines).`
    : "No candidate produced a verified passing patch; main workspace left untouched.";

  const comparativeSynthesisHint = !hasVerifiedWinner && candidateResults.length >= 2
    ? [
        "Cross-family tournament comparative breakdown (combine the valid fixes and address remaining failures):",
        ...candidateResults.map((c) => {
          const files = c.changedFiles.slice(0, 6).join(", ") || "(no edits)";
          const errTail = (c.verifyOutputTail || c.error || "failed").replace(/\s+/g, " ").slice(0, 220);
          return `- Candidate #${c.candidateIndex + 1} (${c.modelId} [${c.family}] · ${c.strategyLabel}): files=[${files}], diagErr=${c.diagnosticErrors}, exit=${c.verifyExitCode}, tail="${errTail}"`;
        }),
      ].join("\n")
    : undefined;

  return {
    ok: hasVerifiedWinner,
    appliedWinner: appliedFiles.length > 0,
    ...(synthesizedWinner ? { synthesizedWinner: true } : {}),
    winnerIndex: hasVerifiedWinner && best ? best.candidateIndex : null,
    winnerModel: hasVerifiedWinner && best ? best.modelId : null,
    winnerReason,
    appliedFiles,
    candidates: candidateResults,
    ...(comparativeSynthesisHint ? { comparativeSynthesisHint } : {}),
    durationMs: Date.now() - startedAt,
  };
}
