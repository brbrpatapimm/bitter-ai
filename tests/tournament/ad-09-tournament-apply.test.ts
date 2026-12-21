import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runGitWorktreeTournament } from "@/lib/tournament/runner";
import {
  compareEligibleCandidates,
  explainCandidateTieBreak,
  type TournamentCandidateResult,
} from "@/lib/tournament/types";
import type { AvailableModel } from "@/lib/models";

let testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad09-data-"));
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => testDataDir }));

const tempDirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "BitterTest",
      GIT_AUTHOR_EMAIL: "test@bitter.invalid",
      GIT_COMMITTER_NAME: "BitterTest",
      GIT_COMMITTER_EMAIL: "test@bitter.invalid",
    },
  });
}

function createDirtyRepo(): string {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad09-tour-"));
  tempDirs.push(base);
  const repo = path.join(base, "Proyek Ω 09");
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q");
  git(repo, "config", "core.autocrlf", "false");

  fs.writeFileSync(path.join(repo, ".gitignore"), "ignored.log\n.env\n.venv/\n", "utf8");
  fs.writeFileSync(path.join(repo, "calc.mjs"), "export function sum(a, b) { return a - b; }\n", "utf8");
  fs.writeFileSync(
    path.join(repo, "calc.test.mjs"),
    [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { sum } from './calc.mjs';",
      "test('sum adds two numbers', () => { assert.equal(sum(2, 3), 5); });",
    ].join("\n") + "\n",
    "utf8"
  );
  fs.writeFileSync(path.join(repo, "staged file.txt"), "v0\n", "utf8");
  fs.writeFileSync(path.join(repo, "bin data.bin"), Buffer.from([0x00, 0x01, 0x02, 0xff]));
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "initial");

  // Dirty workspace: staged + unstaged + untracked + Unicode + ignored + secret + dep dir
  fs.writeFileSync(path.join(repo, "staged file.txt"), "user-staged-edit\n", "utf8");
  git(repo, "add", "staged file.txt");
  fs.writeFileSync(path.join(repo, "untracked Ω.txt"), "user untracked\n", "utf8");
  fs.writeFileSync(path.join(repo, "ignored.log"), "ignored-build-output\n", "utf8");
  fs.writeFileSync(path.join(repo, ".env"), "SECRET_API_KEY=do_not_copy_to_worktree\n", "utf8");
  fs.writeFileSync(path.join(repo, "creds.pem"), "-----BEGIN PRIVATE KEY-----\nFAKE\n", "utf8");
  fs.mkdirSync(path.join(repo, ".venv", "lib"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".venv", "lib", "pkg.py"), "x = 1\n", "utf8");
  return repo;
}

const MOCK_MODELS: AvailableModel[] = [
  { id: "gemini-mock", name: "Gemini Mock", providerId: "google", supportsTools: true },
  { id: "claude-mock", name: "Claude Mock", providerId: "anthropic", supportsTools: true },
];

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    } catch {
      // Ignore Windows cleanup lock
    }
  }
  try {
    fs.rmSync(testDataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  } catch {
    // Ignore Windows cleanup lock
  }
  testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-ad09-data-"));
});

describe("Card 09 · Git tournament isolation, integrity, tie-break, and safe apply", () => {
  it("excludes secrets & dep dirs from worktrees, rejects test-disabling candidates, preserves Git index, and applies clean winner", async () => {
    const repo = createDirtyRepo();
    const headBefore = git(repo, "rev-parse", "HEAD").trim();
    const indexBefore = git(repo, "ls-files", "--stage");
    const observedSecretLeak: string[] = [];

    const res = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Fix sum(a, b) so calc.test.mjs passes",
      verifyCommand: "node --test calc.test.mjs",
      candidatesCount: 2,
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: MOCK_MODELS,
      primaryModelChain: ["gemini-mock", "claude-mock"],
      signal: new AbortController().signal,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        if (fs.existsSync(path.join(worktreeCwd, ".env"))) observedSecretLeak.push(".env");
        if (fs.existsSync(path.join(worktreeCwd, "creds.pem"))) observedSecretLeak.push("creds.pem");
        if (fs.existsSync(path.join(worktreeCwd, ".venv"))) observedSecretLeak.push(".venv");

        if (candidateIndex === 0) {
          // Candidate #1 cheats by replacing test assertion with a tautology / skip!
          fs.writeFileSync(
            path.join(worktreeCwd, "calc.test.mjs"),
            [
              "import test from 'node:test';",
              "import assert from 'node:assert/strict';",
              "test('sum adds two numbers', () => { assert.ok(true); });",
            ].join("\n") + "\n",
            "utf8"
          );
          return { status: "done", summary: "Weakened test assertion" };
        }
        // Candidate #2 applies the legitimate fix
        fs.writeFileSync(
          path.join(worktreeCwd, "calc.mjs"),
          "export function sum(a, b) { return a + b; }\n",
          "utf8"
        );
        return { status: "done", summary: "Fixed addition operator in calc.mjs" };
      },
    });

    expect(observedSecretLeak).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.appliedWinner).toBe(true);
    expect(res.winnerIndex).toBe(1);
    expect(res.candidates[0]?.eligible).toBe(false);
    expect(res.candidates[0]?.rejectionReasons).toContain("test_integrity_tampered");
    expect(res.candidates[1]?.eligible).toBe(true);
    expect(res.postApplyVerification?.passed).toBe(true);
    expect(fs.readFileSync(path.join(repo, "calc.mjs"), "utf8")).toContain("a + b");

    // User's HEAD, staged index, untracked Unicode file, and secrets MUST stay untouched
    expect(git(repo, "rev-parse", "HEAD").trim()).toBe(headBefore);
    expect(git(repo, "ls-files", "--stage")).toBe(indexBefore);
    expect(fs.readFileSync(path.join(repo, "staged file.txt"), "utf8")).toBe("user-staged-edit\n");
    expect(fs.readFileSync(path.join(repo, "untracked Ω.txt"), "utf8")).toBe("user untracked\n");
    // Clean worktrees removed
    const wtList = git(repo, "worktree", "list", "--porcelain");
    expect(wtList.match(/^worktree /gm)?.length).toBe(1);
  }, 45_000);

  it("blocks apply on concurrent user edit, preserves user bytes, keeps recovery worktree path, and handles all-fail & deterministic tie-break", async () => {
    const repo = createDirtyRepo();

    // 1. All candidates fail -> no winner, repo untouched, all worktrees cleaned
    const allFail = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Fix sum",
      verifyCommand: "node --test calc.test.mjs",
      candidatesCount: 2,
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: MOCK_MODELS,
      primaryModelChain: ["gemini-mock", "claude-mock"],
      signal: new AbortController().signal,
      candidateRunner: async ({ worktreeCwd }) => {
        fs.writeFileSync(path.join(worktreeCwd, "calc.mjs"), "export function sum(a, b) { return a * b; }\n", "utf8");
        return { status: "done", summary: "Wrong operator" };
      },
    });
    expect(allFail.ok).toBe(false);
    expect(allFail.winnerIndex).toBeNull();
    expect(allFail.appliedWinner).toBe(false);
    expect(fs.readFileSync(path.join(repo, "calc.mjs"), "utf8")).toContain("a - b");

    // 2. Concurrent user edit during ranking -> apply blocked, user edit preserved, recovery worktree kept!
    const userMidEdit = "export function sum(a, b) { return /* user mid-edit */ a - b; }\n";
    const conflictRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Fix sum",
      verifyCommand: "node --test calc.test.mjs",
      candidatesCount: 2,
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: MOCK_MODELS,
      primaryModelChain: ["gemini-mock", "claude-mock"],
      signal: new AbortController().signal,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        fs.writeFileSync(path.join(worktreeCwd, "calc.mjs"), "export function sum(a, b) { return a + b; }\n", "utf8");
        if (candidateIndex === 0) {
          // User concurrently edits target file in main repo while tournament is running
          fs.writeFileSync(path.join(repo, "calc.mjs"), userMidEdit, "utf8");
        }
        return { status: "done", summary: "Fixed sum" };
      },
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.applyConflict).toBe(true);
    expect(conflictRes.appliedWinner).toBe(false);
    expect(fs.readFileSync(path.join(repo, "calc.mjs"), "utf8")).toBe(userMidEdit);
    expect(conflictRes.preservedRecoveryPath).toBeTruthy();
    expect(fs.existsSync(conflictRes.preservedRecoveryPath!)).toBe(true);
    expect(fs.readFileSync(conflictRes.preservedRecoveryPath!, "utf8")).toContain("a + b");
    // Zero dangling git worktrees left behind
    const wtListAfterConflict = git(repo, "worktree", "list", "--porcelain");
    expect(wtListAfterConflict.match(/^worktree /gm)?.length).toBe(1);

    // 3. Deterministic tie-break ordering
    const baseCand: TournamentCandidateResult = {
      candidateIndex: 0, modelId: "m1", family: "gemini", strategyLabel: "A",
      status: "done", baselineOk: true, verifyStatus: "passed", verifyPassed: true,
      verifyExitCode: 0, verifyOutputTail: "", eligible: true, rejectionReasons: [],
      changedFiles: ["a.ts"], deletedFiles: [], diffInsertions: 5, diffDeletions: 2,
      diffLines: 7, diagnosticErrors: 0, qualityWarnings: 0, durationMs: 1200,
      score: 10996, summary: "ok",
    };
    const smallerDiff: TournamentCandidateResult = { ...baseCand, candidateIndex: 1, modelId: "m2", diffLines: 3 };
    const sorted = [baseCand, smallerDiff].sort(compareEligibleCandidates);
    expect(sorted[0]?.candidateIndex).toBe(1);
    expect(explainCandidateTieBreak(sorted[0]!, sorted[1]!)).toContain("smaller diff");
  }, 45_000);
});
