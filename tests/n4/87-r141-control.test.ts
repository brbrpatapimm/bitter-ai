// Based on tests/n4/84-verification-evidence-kinds.test.ts at bitter-ai d199387. Remote-less temp Git only.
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

  test("Duplicate command is not an independent negative control", async () => { const name="adds two numbers";
    const { repoDir, wtDir } = initFixtureRepo(
      tmpRoot,
      {
        "package.json": JSON.stringify({ name: "happy-only", scripts: { test: "node --test sum.test.mjs", "test:negative-control": "node --test sum.test.mjs" } }),
        "sum.js": "exports.sum = (x, y) => 0;\n",
        "sum.test.mjs": [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { sum } from "./sum.js";',
          `test(${JSON.stringify(name)}, () => assert.equal(sum(-2, -3), -5));`,
        ].join("\n"),
      },
      {
        "sum.js": "exports.sum = (x, y) => x + y;\n",
      }
    );
    const ctx = makeCtx(repoDir, wtDir, "full_auto");
    const verOut = await runVerificationGateStage(ctx, 0, { generation: 1 });
    expect(verOut.verificationEvidence?.find((e) => e.kind === "unit")?.assertionsExecuted).toBe(1);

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
    const content = fs.readFileSync(path.join(repoDir, "sum.js"), "utf8").trim();
    console.log("Review 141 Git", JSON.stringify({name,command:verOut.verifyCommand, kinds:verOut.verificationEvidence?.map(e=>e.kind), allowMerge:decision?.allowMerge,status:getWorkflowRun(ctx.runId)?.status, content}));
    expect(decision?.allowMerge).toBe(false);
    expect(decision?.missingEvidence).toContain("negative_control");
    expect(fs.readFileSync(path.join(repoDir, "sum.js"), "utf8")).toContain("=> 0");
  }, 30000);
});

