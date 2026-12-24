import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { closeEngineeringDb } from "@/lib/engineering/db";
import {
  createWorkflowRun,
  getWorkflowRun,
  updateWorkflowRun,
} from "@/lib/engineering-store";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import {
  buildNegativeControlEvidenceFromStageResult,
  buildUnitEvidenceFromStageResult,
  evaluateWorkflowMergeDecision,
  extractPassingNegativeControlTests,
} from "@/lib/workflow/verification-decision";
import { runVerificationGateStage } from "@/lib/workflow/stages/verification";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
}

function initFixtureRepo(tmpRoot: string, files: Record<string, string>, updated?: Record<string, string>) {
  const repoDir = path.join(tmpRoot, "repo");
  const wtDir = path.join(tmpRoot, "wt-run");
  fs.mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Fixture"]);
  git(repoDir, ["config", "user.email", "fixture@example.invalid"]);
  git(repoDir, ["config", "core.autocrlf", "false"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);

  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-m", "baseline"]);
  git(repoDir, ["worktree", "add", "-b", "bitter/r83-run", wtDir, "main"]);

  if (updated) {
    for (const [rel, body] of Object.entries(updated)) {
      const abs = path.join(wtDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, body, "utf8");
    }
  }
  return { repoDir, wtDir };
}

describe("Review-83 P1 · Honest evidence kinds, unknown counts, and real pipeline negative_control collection", () => {
  let tmpRoot: string;
  let dbDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-r83-p1-"));
    dbDir = path.join(tmpRoot, "profile");
    fs.mkdirSync(dbDir, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    closeEngineeringDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function makeCtx(repoDir: string, wtDir: string, autonomy: "full_auto" | "semi_auto" = "full_auto"): MutatingExecutionContext {
    const run = createWorkflowRun({
      taskId: null,
      workspaceId: "ws-r83-p1",
      workspaceName: "fixture",
      workspaceCwd: repoDir,
      title: "R83 P1 fixture workflow",
      prompt: "Implement sum with input validation",
      preset: "plan_build_review",
      autonomy,
    });
    updateWorkflowRun(run.id, {
      worktreePath: wtDir,
      worktreeBranch: "bitter/r83-run",
      targetBranch: "refs/heads/main",
      status: "running",
    });
    return {
      run: getWorkflowRun(run.id)!,
      runId: run.id,
      gitRoot: repoDir,
      workCwd: wtDir,
      signal: new AbortController().signal,
    } as unknown as MutatingExecutionContext;
  }

  test("Lint-only, typecheck-only, build-only, and unknown-count unit outputs NEVER qualify as unit assertions", () => {
    // 1. Lint-only
    const lintParsed = parseVerificationOutput("npm run lint", "All files checked cleanly", 0);
    const lintEv = buildUnitEvidenceFromStageResult({
      runId: "r-lint",
      patchFingerprint: "fp1",
      generation: 1,
      verifyCommand: "npm run lint",
      verifyStatus: "passed",
      exitCode: 0,
      parsed: lintParsed,
    });
    expect(lintEv.kind).toBe("lint");
    expect(lintEv.assertionsExecuted).toBe(0);
    expect(lintEv.assertionsCountKnown).toBe(false);

    // 2. Typecheck-only
    const tcParsed = parseVerificationOutput("npx tsc --noEmit", "", 0);
    const tcEv = buildUnitEvidenceFromStageResult({
      runId: "r-tc",
      patchFingerprint: "fp1",
      generation: 1,
      verifyCommand: "npx tsc --noEmit",
      verifyStatus: "passed",
      exitCode: 0,
      parsed: tcParsed,
    });
    expect(tcEv.kind).toBe("typecheck");
    expect(tcEv.assertionsExecuted).toBe(0);

    // 3. Build-only
    const buildParsed = parseVerificationOutput("npm run build", "Build succeeded", 0);
    const buildEv = buildUnitEvidenceFromStageResult({
      runId: "r-build",
      patchFingerprint: "fp1",
      generation: 1,
      verifyCommand: "npm run build",
      verifyStatus: "passed",
      exitCode: 0,
      parsed: buildParsed,
    });
    expect(buildEv.kind).toBe("build");
    expect(buildEv.assertionsExecuted).toBe(0);

    // 4. Unit runner exited 0 with UNKNOWN assertion count -> MUST stay blocked, never fabricate 1!
    const unknownUnitParsed = parseVerificationOutput("npm test", "Done!", 0);
    const unknownUnitEv = buildUnitEvidenceFromStageResult({
      runId: "r-unk",
      patchFingerprint: "fp1",
      generation: 1,
      verifyCommand: "npm test",
      verifyStatus: "passed",
      exitCode: 0,
      parsed: unknownUnitParsed,
    });
    expect(unknownUnitEv.kind).toBe("unit");
    expect(unknownUnitEv.assertionsExecuted).toBe(0);
    expect(unknownUnitEv.assertionsCountKnown).toBe(false);

    const decision = evaluateWorkflowMergeDecision({
      runId: "r-unk",
      changedFiles: ["src/sum.js"],
      currentPatchFingerprint: "fp1",
      currentGeneration: 1,
      evidence: [unknownUnitEv],
      reviewSucceeded: true,
      hasBlockingFindings: false,
      reviewedPatchFingerprint: "fp1",
      verifiedPatchFingerprint: "fp1",
    });
    expect(decision.allowMerge).toBe(false);
    expect(decision.reasons.some((r) => /unknown/i.test(r))).toBe(true);

    // 5. Negative control parser skips # SKIP lines and counts real passing rejection tests
    const tap = [
      "ok 1 - addition",
      "ok 2 - rejects strings",
      "ok 3 - rejects null # SKIP",
    ].join("\n");
    expect(extractPassingNegativeControlTests(tap)).toEqual(["rejects strings"]);
    const negEv = buildNegativeControlEvidenceFromStageResult({
      runId: "r-ok",
      patchFingerprint: "fp1",
      generation: 1,
      verifyCommand: "node --test sum.test.mjs",
      rawOutput: tap,
      exitCode: 0,
      verifyStatus: "passed",
    });
    expect(negEv?.kind).toBe("negative_control");
    expect(negEv?.assertionsExecuted).toBe(1);
    expect(negEv?.assertionsCountKnown).toBe(true);
  });

  test("Lint-only repo emits kind=lint (0 unit assertions) and performs 0 merges", async () => {
    const { repoDir, wtDir } = initFixtureRepo(
      tmpRoot,
      {
        "package.json": JSON.stringify({ name: "lint-only", scripts: { lint: "node --check sum.js" } }),
        "sum.js": "exports.sum = (a, b) => 0;\n",
      },
      {
        "sum.js": "exports.sum = (a, b) => a + b;\n",
      }
    );
    const ctx = makeCtx(repoDir, wtDir);
    const verOut = await runVerificationGateStage(ctx, 0, { generation: 1 });
    expect(verOut.verifyCommand).toContain("lint");
    expect(verOut.verificationEvidence?.some((e) => e.kind === "lint")).toBe(true);
    expect(verOut.verificationEvidence?.some((e) => e.kind === "unit")).toBe(false);

    const decision = await finalizeApprovalGateStage(ctx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: verOut.patchFingerprint,
      verifiedPatchFingerprint: verOut.patchFingerprint,
      latestReviewSummary: "lint ok",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: verOut.verifyStatus,
      verifyCommand: verOut.verifyCommand,
      verifyOutput: verOut.verifyOutput,
      verificationEvidence: verOut.verificationEvidence,
      generation: 1,
    });
    expect(decision?.allowMerge).toBe(false);
    expect(decision?.missingEvidence).toContain("unit");
    expect(decision?.missingEvidence).toContain("negative_control");
    expect(getWorkflowRun(ctx.runId)?.status).not.toBe("merged");
  });

  test("Real backend workflow with happy-path + negative-control test merges once with ZERO test-injected extraEvidence", async () => {
    const { repoDir, wtDir } = initFixtureRepo(
      tmpRoot,
      {
        "package.json": JSON.stringify({ name: "backend-full", scripts: { test: "node --test sum.test.mjs" } }),
        "sum.js": "exports.sum = (x, y) => 0;\n",
        "sum.test.mjs": [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { sum } from "./sum.js";',
          'test("addition", () => assert.equal(sum(2, 3), 5));',
          'test("rejects strings", () => assert.throws(() => sum("a", 1)));',
        ].join("\n"),
      },
      {
        "sum.js": "exports.sum = (x, y) => { if (typeof x !== 'number') throw new Error('bad'); return x + y; };\n",
      }
    );
    const ctx = makeCtx(repoDir, wtDir, "full_auto");

    // ZERO extraEvidence supplied — stage collects BOTH unit:2 AND negative_control:1 from real node --test run!
    const verOut = await runVerificationGateStage(ctx, 0, { generation: 1 });
    expect(verOut.verifyStatus).toBe("passed");
    expect(verOut.verificationEvidence?.find((e) => e.kind === "unit")?.assertionsExecuted).toBe(2);
    expect(verOut.verificationEvidence?.find((e) => e.kind === "negative_control")?.assertionsExecuted).toBe(1);

    const decision = await finalizeApprovalGateStage(ctx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: verOut.patchFingerprint,
      verifiedPatchFingerprint: verOut.patchFingerprint,
      latestReviewSummary: "Review passed cleanly",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: verOut.verifyStatus,
      verifyCommand: verOut.verifyCommand,
      verifyOutput: verOut.verifyOutput,
      verificationEvidence: verOut.verificationEvidence,
      generation: 1,
    });
    expect(decision?.allowMerge).toBe(true);
    expect(decision?.status).toBe("verified");
    // Confirm real Git merge landed in main on the local remote-less repo!
    const mergedContent = fs.readFileSync(path.join(repoDir, "sum.js"), "utf8");
    expect(mergedContent).toContain("throw new Error");
    expect(getWorkflowRun(ctx.runId)?.status).toBe("merged");
  });

  test("Happy-path-only unit suite (no negative control test executed) holds merge at 0 calls", async () => {
    const { repoDir, wtDir } = initFixtureRepo(
      tmpRoot,
      {
        "package.json": JSON.stringify({ name: "happy-only", scripts: { test: "node --test sum.test.mjs" } }),
        "sum.js": "exports.sum = (x, y) => 0;\n",
        "sum.test.mjs": [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { sum } from "./sum.js";',
          'test("addition", () => assert.equal(sum(2, 3), 5));',
        ].join("\n"),
      },
      {
        "sum.js": "exports.sum = (x, y) => x + y;\n",
      }
    );
    const ctx = makeCtx(repoDir, wtDir, "full_auto");
    const verOut = await runVerificationGateStage(ctx, 0, { generation: 1 });
    expect(verOut.verificationEvidence?.find((e) => e.kind === "unit")?.assertionsExecuted).toBe(1);
    expect(verOut.verificationEvidence?.some((e) => e.kind === "negative_control")).toBe(false);

    const decision = await finalizeApprovalGateStage(ctx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: verOut.patchFingerprint,
      verifiedPatchFingerprint: verOut.patchFingerprint,
      latestReviewSummary: "ok",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: verOut.verifyStatus,
      verifyCommand: verOut.verifyCommand,
      verifyOutput: verOut.verifyOutput,
      verificationEvidence: verOut.verificationEvidence,
      generation: 1,
    });
    expect(decision?.allowMerge).toBe(false);
    expect(decision?.missingEvidence).toContain("negative_control");
    expect(fs.readFileSync(path.join(repoDir, "sum.js"), "utf8")).toContain("=> 0");
  });
});
