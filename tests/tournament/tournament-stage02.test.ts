import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewConversationRollback, rollbackConversationCheckpoints } from "@/lib/checkpoints";
import { handleSolveWithTournament } from "@/lib/chat/tools/subagent-tools";
import { createToolTurnState, type ToolExecutionContext } from "@/lib/chat/tools/context";
import * as baselineMod from "@/lib/tournament/baseline";
import * as atomicWriteMod from "@/lib/local-fs/atomic-write";
import { runGitWorktreeTournament } from "@/lib/tournament/runner";
import { evaluateCandidateEligibility } from "@/lib/tournament/types";

let root: string;
let baseDataDir: string;

vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => baseDataDir }));
vi.mock("@/lib/lsp-diagnostics", () => ({
  getFileDiagnostics: async () => ({ diagnostics: [], summary: "" }),
  invalidateDiagnosticsCache: () => {},
}));
vi.mock("@/lib/code-graph", () => ({ reindexFileInCodeGraph: () => {} }));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-stage02-"));
  baseDataDir = path.join(root, "state");
  fs.mkdirSync(baseDataDir, { recursive: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });
}

function sha256File(p: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

function initBaseRepo(dirName = "repo"): string {
  const repo = path.join(root, dirName);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q");
  git(repo, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(repo, ".gitignore"), "secret.ignored.txt\n");
  fs.writeFileSync(path.join(repo, "staged.txt"), "staged-v0\n");
  fs.writeFileSync(path.join(repo, "unstaged.txt"), "unstaged-v0\n");
  fs.writeFileSync(path.join(repo, "old-name.txt"), "rename-body\n");
  fs.writeFileSync(path.join(repo, "deleted.txt"), "delete-me\n");
  fs.writeFileSync(path.join(repo, "asset.bin"), Buffer.from([0x00, 0xff, 0x10, 0x20]));
  fs.writeFileSync(path.join(repo, "green.test.mjs"), 'import assert from "node:assert/strict"; assert.equal(1 + 1, 2);\n');
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "initial");
  return repo;
}

function countWorktrees(repo: string): number {
  const out = git(repo, "worktree", "list", "--porcelain");
  return out.split(/\r?\n/).filter((l) => l.startsWith("worktree ")).length;
}

describe("Stage 02 — Tournament Safety & Eligibility Matrix (02.01–02.08, T04, T14, T16)", () => {
  it("02.01 & 02.02 & T14: replicates staged, unstaged, rename, delete, untracked, binary & Unicode baseline without ignored files and rejects zero-delta candidates", async () => {
    const repo = initBaseRepo("Proyek Ω 01");
    const unicodeSub = path.join(repo, "sub Ω dir");
    fs.mkdirSync(unicodeSub, { recursive: true });

    // Prepare rich user dirty state
    fs.writeFileSync(path.join(repo, "staged.txt"), "staged-v1\n");
    git(repo, "add", "staged.txt");
    fs.writeFileSync(path.join(repo, "unstaged.txt"), "unstaged-v1\n");
    git(repo, "mv", "old-name.txt", "sub Ω dir/renamed Ω.txt");
    fs.rmSync(path.join(repo, "deleted.txt"));
    fs.writeFileSync(path.join(unicodeSub, "untracked Ω.txt"), "untracked-user-body\n");
    fs.writeFileSync(path.join(repo, "asset.bin"), Buffer.from([0x00, 0xaa, 0xbb, 0xff]));
    fs.writeFileSync(path.join(repo, "secret.ignored.txt"), "PRIVATE_SECRET_DO_NOT_COPY\n");

    const headBefore = git(repo, "rev-parse", "HEAD");
    const statusBefore = git(repo, "status", "--porcelain=v1", "-uall");
    const indexBefore = git(repo, "ls-files", "--stage");
    const cachedBefore = git(repo, "diff", "--cached");
    const binHashBefore = sha256File(path.join(repo, "asset.bin"));

    const observedInWorktrees: Array<{
      staged: string; unstaged: string; renamed: string; oldExists: boolean;
      delExists: boolean; untracked: string; binHash: string; secretExists: boolean;
    }> = [];

    const res = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Inspect baseline without editing",
      verifyCommand: "node green.test.mjs",
      applyWinner: false,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      candidateRunner: async ({ worktreeCwd }) => {
        observedInWorktrees.push({
          staged: fs.readFileSync(path.join(worktreeCwd, "staged.txt"), "utf8"),
          unstaged: fs.readFileSync(path.join(worktreeCwd, "unstaged.txt"), "utf8"),
          renamed: fs.readFileSync(path.join(worktreeCwd, "sub Ω dir/renamed Ω.txt"), "utf8"),
          oldExists: fs.existsSync(path.join(worktreeCwd, "old-name.txt")),
          delExists: fs.existsSync(path.join(worktreeCwd, "deleted.txt")),
          untracked: fs.readFileSync(path.join(worktreeCwd, "sub Ω dir/untracked Ω.txt"), "utf8"),
          binHash: sha256File(path.join(worktreeCwd, "asset.bin")),
          secretExists: fs.existsSync(path.join(worktreeCwd, "secret.ignored.txt")),
        });
        return { status: "done", summary: "Touched nothing" };
      },
    });

    expect(observedInWorktrees).toHaveLength(2);
    for (const obs of observedInWorktrees) {
      expect(obs).toEqual({
        staged: "staged-v1\n",
        unstaged: "unstaged-v1\n",
        renamed: "rename-body\n",
        oldExists: false,
        delExists: false,
        untracked: "untracked-user-body\n",
        binHash: binHashBefore,
        secretExists: false,
      });
    }
    expect(res.ok).toBe(false);
    expect(res.winnerIndex).toBeNull();
    expect(res.appliedWinner).toBe(false);
    expect(res.appliedFiles).toEqual([]);
    expect(res.candidates.every((c) => !c.eligible && c.rejectionReasons.includes("no_relevant_delta"))).toBe(true);
    expect(res.candidates.every((c) => c.changedFiles.length === 0 && c.deletedFiles.length === 0)).toBe(true);

    // User repo HEAD, status, index, cached diff, and binary hash are untouched
    expect(git(repo, "rev-parse", "HEAD")).toBe(headBefore);
    expect(git(repo, "status", "--porcelain=v1", "-uall")).toBe(statusBefore);
    expect(git(repo, "ls-files", "--stage")).toBe(indexBefore);
    expect(git(repo, "diff", "--cached")).toBe(cachedBefore);
    expect(sha256File(path.join(repo, "asset.bin"))).toBe(binHashBefore);
    expect(countWorktrees(repo)).toBe(1);
  }, 60_000);

  it("02.03: aborts candidate evaluation when baseline patch fails to replicate and leaks 0 worktrees", async () => {
    const repo = initBaseRepo("repo-bad-baseline");
    const realCapture = baselineMod.captureWorkspaceStartManifest;
    vi.spyOn(baselineMod, "captureWorkspaceStartManifest").mockImplementation((topLevel) => {
      const real = realCapture(topLevel);
      return {
        ...real,
        dirtyTrackedPatch: [
          "diff --git a/staged.txt b/staged.txt",
          "--- a/staged.txt",
          "+++ b/staged.txt",
          "@@ -1,1 +1,1 @@",
          "-NON_EXISTENT_HUNK_LINE",
          "+BROKEN_PATCH",
          "",
        ].join("\n"),
      };
    });

    let runnerCalls = 0;
    const res = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Should not run on failed baseline",
      verifyCommand: "node green.test.mjs",
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      candidateRunner: async () => {
        runnerCalls += 1;
        return { status: "done", summary: "Should never execute" };
      },
    });

    expect(runnerCalls).toBe(0);
    expect(res.ok).toBe(false);
    expect(res.winnerIndex).toBeNull();
    expect(res.appliedWinner).toBe(false);
    expect(res.candidates).toHaveLength(2);
    expect(res.candidates.every((c) => !c.baselineOk && !c.eligible && c.rejectionReasons.includes("baseline_replication_failed"))).toBe(true);
    expect(countWorktrees(repo)).toBe(1);
  }, 60_000);

  it("02.04: measures delta BEFORE verification, excludes test/build artifacts, and handles Unicode/space/binary/rename edits", async () => {
    const repo = initBaseRepo("repo-artifacts");
    fs.writeFileSync(
      path.join(repo, "emit-artifacts.test.mjs"),
      [
        'import fs from "node:fs";',
        'fs.mkdirSync("coverage", { recursive: true });',
        'fs.writeFileSync("coverage/lcov.info", "SF:test\\n");',
        'fs.writeFileSync("verify-side-effect.bin", Buffer.from([0x00, 0x01, 0xff]));',
      ].join("\n")
    );
    git(repo, "add", "emit-artifacts.test.mjs");
    git(repo, "commit", "-qm", "add artifact-emitting test");

    const res = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Add Unicode source and binary asset",
      verifyCommand: "node emit-artifacts.test.mjs",
      candidatesCount: 3,
      applyWinner: false,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-0", "mock-1", "mock-2"],
      signal: new AbortController().signal,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        if (candidateIndex === 0) {
          // Zero edits -> only verification creates coverage/lcov.info & verify-side-effect.bin
          return { status: "done", summary: "No edits at all" };
        }
        if (candidateIndex === 1) {
          // Edits ONLY a build/test artifact file
          fs.mkdirSync(path.join(worktreeCwd, "coverage"), { recursive: true });
          fs.writeFileSync(path.join(worktreeCwd, "coverage/manual.lcov"), "fake\n");
          return { status: "done", summary: "Only touched coverage artifact" };
        }
        // Candidate 2: real nested Unicode+space source file + binary file
        const targetDir = path.join(worktreeCwd, "Proyek Ω 01");
        fs.mkdirSync(targetDir, { recursive: true });
        fs.writeFileSync(path.join(targetDir, "fix Ω.mjs"), "export const ok = true;\n");
        fs.writeFileSync(path.join(targetDir, "data.bin"), Buffer.from([0x00, 0xfe, 0xff]));
        return { status: "done", summary: "Added real Unicode and binary files" };
      },
    });

    expect(res.ok).toBe(true);
    expect(res.previewOnly).toBe(true);
    expect(res.appliedWinner).toBe(false);
    expect(res.winnerIndex).toBe(2);

    const [c0, c1, c2] = res.candidates;
    expect(c0.eligible).toBe(false);
    expect(c0.changedFiles).toEqual([]);
    expect(c0.rejectionReasons).toContain("only_test_or_build_artifacts");
    expect(c0.artifactFiles).toContain("coverage/lcov.info");
    expect(c0.artifactFiles).toContain("verify-side-effect.bin");

    expect(c1.eligible).toBe(false);
    expect(c1.changedFiles).toEqual([]);
    expect(c1.rejectionReasons).toContain("only_test_or_build_artifacts");

    expect(c2.eligible).toBe(true);
    expect(c2.changedFiles).toEqual(["Proyek Ω 01/data.bin", "Proyek Ω 01/fix Ω.mjs"]);
    expect(c2.changedFiles).not.toContain("coverage/lcov.info");
    expect(c2.changedFiles).not.toContain("verify-side-effect.bin");
    expect(fs.existsSync(path.join(repo, "Proyek Ω 01"))).toBe(false);
    expect(countWorktrees(repo)).toBe(1);
  }, 60_000);

  it("02.05: filters failed/ineligible candidates before ranking, rejects unavailable verification, and enforces synthesis eligibility", async () => {
    const repo = initBaseRepo("repo-eligibility");

    // 1. High-score failed candidate (tiny 1-line edit) vs lower-score passing done candidate (50-line edit)
    const directRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Fix staged.txt",
      verifyCommand: "node green.test.mjs",
      applyWinner: false,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-high-fail", "mock-low-pass"],
      signal: new AbortController().signal,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        if (candidateIndex === 0) {
          fs.writeFileSync(path.join(worktreeCwd, "staged.txt"), "tiny\n");
          return { status: "failed", summary: "Failed execution despite tiny diff and passing verify" };
        }
        const bigger = Array.from({ length: 50 }, (_, i) => `line-${i}`).join("\n") + "\n";
        fs.writeFileSync(path.join(worktreeCwd, "staged.txt"), bigger);
        return { status: "done", summary: "Valid done fix with larger diff" };
      },
    });
    expect(directRes.candidates[0].score).toBeGreaterThan(directRes.candidates[1].score);
    expect(directRes.candidates[0].eligible).toBe(false);
    expect(directRes.candidates[0].rejectionReasons).toContain("execution_failed");
    expect(directRes.candidates[1].eligible).toBe(true);
    expect(directRes.ok).toBe(true);
    expect(directRes.winnerIndex).toBe(1);

    // 2. Done candidate with real delta + unavailable verification (no verifyCommand in bare repo with no package.json/test runner)
    const bareRepo = path.join(root, "bare-no-verifier");
    fs.mkdirSync(bareRepo, { recursive: true });
    git(bareRepo, "init", "-q");
    fs.writeFileSync(path.join(bareRepo, "readme.txt"), "hello\n");
    git(bareRepo, "add", ".");
    git(bareRepo, "commit", "-qm", "init");

    const unavailRes = await runGitWorktreeTournament({
      cwd: bareRepo,
      problem: "Edit readme",
      applyWinner: false,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      candidateRunner: async ({ worktreeCwd }) => {
        fs.writeFileSync(path.join(worktreeCwd, "readme.txt"), "updated\n");
        return { status: "done", summary: "Updated readme" };
      },
    });
    expect(unavailRes.ok).toBe(false);
    expect(unavailRes.winnerIndex).toBeNull();
    expect(unavailRes.candidates.every((c) => c.verifyStatus === "unavailable" && c.rejectionReasons.includes("verification_unavailable"))).toBe(true);

    // 3. Cross-family synthesis must pass the EXACT same eligibility rules (status=failed rejected even when verify passes)
    const synthFailRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Synthesis failure guard",
      verifyCommand: 'node -e "const s=require(\'fs\').readFileSync(\'staged.txt\',\'utf8\'); if (!s.includes(\'BOTH\')) process.exit(1);"',
      applyWinner: false,
      enableCrossSynthesis: true,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        fs.writeFileSync(path.join(worktreeCwd, "staged.txt"), candidateIndex === 0 ? "PART_A\n" : "PART_B\n");
        return { status: "done", summary: "Partial" };
      },
      synthesisRunner: async ({ worktreeCwd }) => {
        fs.writeFileSync(path.join(worktreeCwd, "staged.txt"), "BOTH\n");
        return { status: "failed", summary: "Synthesizer crashed after edit" };
      },
    });
    expect(synthFailRes.candidates).toHaveLength(3);
    expect(synthFailRes.candidates[2].verifyPassed).toBe(true);
    expect(synthFailRes.candidates[2].eligible).toBe(false);
    expect(synthFailRes.candidates[2].rejectionReasons).toContain("execution_failed");
    expect(synthFailRes.ok).toBe(false);
    expect(synthFailRes.winnerIndex).toBeNull();

    // Pure eligibility table sanity check
    expect(evaluateCandidateEligibility({
      baselineOk: true, status: "done", verifyStatus: "passed", verifyPassed: true,
      changedFilesCount: 1, deletedFilesCount: 0, artifactFilesCount: 0,
    })).toEqual({ eligible: true, rejectionReasons: [] });
  }, 60_000);

  it("02.06 & T04: handleSolveWithTournament returns no-winner on dirty repo + failing candidates and persists rejection panel for UI reload", async () => {
    const repo = initBaseRepo("repo-tool-path");
    fs.writeFileSync(path.join(repo, "staged.txt"), "user-staged-edit\n");
    git(repo, "add", "staged.txt");
    const indexBefore = git(repo, "ls-files", "--stage");

    const spy = vi.spyOn(await import("@/lib/tournament/runner"), "runGitWorktreeTournament");
    const chatMessages: ToolExecutionContext["chatMessages"] = [];
    const collectedToolItems: ToolExecutionContext["collectedToolItems"] = [];
    const sentEvents: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const toolTurn = createToolTurnState("mock-1", repo);

    // Call real handleSolveWithTournament with deterministic failing candidates via runner options override
    const realRunner = runGitWorktreeTournament;
    spy.mockImplementationOnce((opts) =>
      realRunner({
        ...opts,
        enableCrossSynthesis: false,
        candidateRunner: async () => ({ status: "failed", summary: "Mock failure" }),
      })
    );

    await handleSolveWithTournament({
      args: { problem: "Fix bug", verify_command: "node green.test.mjs", candidates: 2, apply_winner: false },
      canUseLocalFs: true,
      isPlanMode: false,
      chatMessages,
      call: { id: "call_t04", name: "solve_with_tournament", arguments: "{}" },
      send: (event: string, payload: Record<string, unknown>) => sentEvents.push({ event, payload }),
      liveCatalog: { models: [], live: true },
      modelChain: ["mock-1", "mock-2"],
      request: new Request("http://127.0.0.1/api/chat"),
      turnCheckpointId: "cp_t04",
      checkpointOwner: { conversationId: "conv-t04", userMessageId: "u-t04" },
      cleanPreviewCounts: new Map(),
      toolsUsed: [],
      collectedToolItems,
      toolTurn,
    } as unknown as ToolExecutionContext);

    const payload = JSON.parse(String(chatMessages[0]?.content));
    expect(payload.ok).toBe(false);
    expect(payload.winnerIndex).toBeNull();
    expect(payload.appliedWinner).toBe(false);
    expect(payload.appliedFiles).toEqual([]);
    expect(toolTurn.hadFileEdits).toBe(false);
    expect(toolTurn.verification.status).toBe("pending");

    const persistedGroup = collectedToolItems.find((i) => i.kind === "subagent_group");
    expect(persistedGroup).toBeTruthy();
    if (persistedGroup && persistedGroup.kind === "subagent_group") {
      expect(persistedGroup.agents).toHaveLength(2);
      expect(persistedGroup.agents.every((a) => a.status === "failed" && a.summary.includes("REJECTED"))).toBe(true);
    }
    expect(git(repo, "ls-files", "--stage")).toBe(indexBefore);
    expect(fs.readFileSync(path.join(repo, "staged.txt"), "utf8")).toBe("user-staged-edit\n");
  }, 60_000);

  it("02.07 & T16 & G02: blocks apply on mid-run external conflict, applies clean winner with Stage 01 Undo & main re-verification, and preserves Git index", async () => {
    const repo = initBaseRepo("repo-t16");
    fs.writeFileSync(path.join(repo, "bug.mjs"), "export const add = (a, b) => a - b;\n");
    fs.writeFileSync(
      path.join(repo, "bug.test.mjs"),
      'import assert from "node:assert/strict"; import { add } from "./bug.mjs"; assert.equal(add(2, 3), 5);\n'
    );
    git(repo, "add", "bug.mjs", "bug.test.mjs");
    git(repo, "commit", "-qm", "add red repro test");

    // User has unrelated staged change in Git index
    fs.writeFileSync(path.join(repo, "staged.txt"), "user-staged-must-survive\n");
    git(repo, "add", "staged.txt");
    const indexBefore = git(repo, "ls-files", "--stage");
    const cachedBefore = git(repo, "diff", "--cached");

    // 1. T16 Conflict: user edits bug.mjs in main workspace while tournament is running
    const conflictRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Fix add()",
      verifyCommand: "node bug.test.mjs",
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        if (candidateIndex === 0) {
          // External user modifies target file in main workspace while candidate runs!
          fs.writeFileSync(path.join(repo, "bug.mjs"), "// USER LIVE EDIT\nexport const add = (a, b) => a - b;\n");
          fs.writeFileSync(path.join(worktreeCwd, "bug.mjs"), "export const add = (a, b) => a + b;\n");
          return { status: "done", summary: "Fixed add" };
        }
        return { status: "failed", summary: "Skip" };
      },
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.appliedWinner).toBe(false);
    expect(conflictRes.applyConflict).toBe(true);
    expect(conflictRes.conflictFiles).toEqual([{ path: "bug.mjs", reason: "workspace_changed_during_tournament" }]);
    expect(conflictRes.appliedFiles).toEqual([]);
    expect(fs.readFileSync(path.join(repo, "bug.mjs"), "utf8")).toContain("USER LIVE EDIT");
    expect(git(repo, "ls-files", "--stage")).toBe(indexBefore);

    // 2. Clean apply from current baseline + main-workspace post-apply verification + Stage 01 Undo
    fs.writeFileSync(path.join(repo, "bug.mjs"), "export const add = (a, b) => a - b;\n");
    const owner = { conversationId: "conv-g02", userMessageId: "u-g02" };
    const cleanRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Fix add()",
      verifyCommand: "node bug.test.mjs",
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      checkpointId: "cp_g02",
      checkpointOwner: owner,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        if (candidateIndex === 0) {
          fs.writeFileSync(path.join(worktreeCwd, "bug.mjs"), "export const add = (a, b) => a + b;\n");
          return { status: "done", summary: "Fixed add" };
        }
        return { status: "failed", summary: "Skip" };
      },
    });

    expect(cleanRes.ok).toBe(true);
    expect(cleanRes.appliedWinner).toBe(true);
    expect(cleanRes.appliedFiles).toEqual(["bug.mjs"]);
    expect(cleanRes.postApplyVerification?.passed).toBe(true);
    expect(fs.readFileSync(path.join(repo, "bug.mjs"), "utf8")).toBe("export const add = (a, b) => a + b;\n");
    expect(git(repo, "ls-files", "--stage")).toBe(indexBefore);
    expect(git(repo, "diff", "--cached")).toBe(cachedBefore);

    // Stage 01 Undo cleanly reverts bug.mjs while keeping staged.txt untouched
    const scope = {
      cwd: repo, baseDataDir, conversationId: owner.conversationId,
      removedMessageIds: new Set([owner.userMessageId]), keptMessageIds: new Set<string>(),
    };
    const preview = await previewConversationRollback(scope);
    expect(preview.summary.restore).toBe(1);
    const rb = await rollbackConversationCheckpoints({ ...scope, previewHashes: preview.previewHashes, previewScope: preview.previewScope });
    expect(rb.status).toBe("completed");
    expect(fs.readFileSync(path.join(repo, "bug.mjs"), "utf8")).toBe("export const add = (a, b) => a - b;\n");
    expect(fs.readFileSync(path.join(repo, "staged.txt"), "utf8")).toBe("user-staged-must-survive\n");
    expect(countWorktrees(repo)).toBe(1);
  }, 60_000);

  it("02.08: rolls back mid-apply partial failures safely, handles Stop/timeout, and never removes user worktrees", async () => {
    const repo = initBaseRepo("repo-0208");
    // Create a local node_modules folder to verify Windows junction creation & clean removal
    const mainNm = path.join(repo, "node_modules");
    fs.mkdirSync(mainNm, { recursive: true });
    fs.writeFileSync(path.join(mainNm, "sentinel.txt"), "keep-main-node-modules\n");

    const userWorktree = path.join(root, "user-own-worktree");
    git(repo, "worktree", "add", "--detach", userWorktree, "HEAD");
    expect(countWorktrees(repo)).toBe(2);

    // 1. Mid-apply partial failure on 2nd file: 1st file rolled back safely (and external edit on already-touched file preserved if diverged)
    const origWriteAtomic = atomicWriteMod.writeFileAtomicSync;
    let writeCount = 0;
    const writeSpy = vi.spyOn(atomicWriteMod, "writeFileAtomicSync").mockImplementation((target, content, opts) => {
      writeCount += 1;
      if (writeCount === 2) {
        throw new Error("Simulated EACCES on second file");
      }
      return origWriteAtomic(target, content, opts);
    });

    const partialRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Edit two files",
      verifyCommand: "node green.test.mjs",
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
        if (candidateIndex === 0) {
          fs.writeFileSync(path.join(worktreeCwd, "staged.txt"), "staged-new\n");
          fs.writeFileSync(path.join(worktreeCwd, "unstaged.txt"), "unstaged-new\n");
          return { status: "done", summary: "Edited 2 files" };
        }
        return { status: "failed", summary: "Skip" };
      },
    });
    writeSpy.mockRestore();

    expect(partialRes.ok).toBe(false);
    expect(partialRes.appliedWinner).toBe(false);
    expect(partialRes.partialApply).toBe(true);
    expect(partialRes.failedApplyFiles).toEqual(["unstaged.txt"]);
    expect(partialRes.rolledBackFiles).toEqual(["staged.txt"]);
    expect(fs.readFileSync(path.join(repo, "staged.txt"), "utf8")).toBe("staged-v0\n");
    expect(fs.readFileSync(path.join(repo, "unstaged.txt"), "utf8")).toBe("unstaged-v0\n");
    expect(fs.readFileSync(path.join(mainNm, "sentinel.txt"), "utf8")).toBe("keep-main-node-modules\n");
    expect(countWorktrees(repo)).toBe(2);
    expect(fs.existsSync(userWorktree)).toBe(true);

    // 2. Stop / Abort mid-run leaves 0 tournament worktrees and preserves user worktree + main node_modules
    const ac = new AbortController();
    const stopRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Abort mid-run",
      verifyCommand: 'node -e "setTimeout(() => {}, 15000)"',
      applyWinner: true,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: ac.signal,
      candidateRunner: async ({ worktreeCwd }) => {
        fs.writeFileSync(path.join(worktreeCwd, "staged.txt"), "aborted-edit\n");
        ac.abort();
        return { status: "done", summary: "Aborted" };
      },
    });
    expect(stopRes.ok).toBe(false);
    expect(stopRes.cancelled).toBe(true);
    expect(stopRes.appliedWinner).toBe(false);
    expect(stopRes.winnerIndex).toBeNull();
    expect(fs.readFileSync(path.join(repo, "staged.txt"), "utf8")).toBe("staged-v0\n");
    expect(countWorktrees(repo)).toBe(2);
    expect(fs.existsSync(userWorktree)).toBe(true);

    // 3. Verification timeout kills hanging child process and cleans up all run worktrees/junctions
    const timeoutRes = await runGitWorktreeTournament({
      cwd: repo,
      problem: "Timeout verify command",
      verifyCommand: 'node -e "setTimeout(() => {}, 15000)"',
      verifyTimeoutMs: 1200,
      applyWinner: false,
      enableCrossSynthesis: false,
      liveModels: [],
      primaryModelChain: ["mock-a", "mock-b"],
      signal: new AbortController().signal,
      candidateRunner: async ({ worktreeCwd }) => {
        fs.writeFileSync(path.join(worktreeCwd, "staged.txt"), "timed-out-edit\n");
        return { status: "done", summary: "Edited before verify timeout" };
      },
    });
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.winnerIndex).toBeNull();
    expect(timeoutRes.candidates.every((c) => !c.verifyPassed && !c.eligible)).toBe(true);
    expect(fs.readFileSync(path.join(mainNm, "sentinel.txt"), "utf8")).toBe("keep-main-node-modules\n");
    expect(countWorktrees(repo)).toBe(2);

    // Clean up user worktree before afterEach deletes root
    git(repo, "worktree", "remove", "--force", userWorktree);
  }, 60_000);
});
