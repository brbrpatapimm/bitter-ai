import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadRealRepoTasks,
  runRealRepoManifest,
  runRealRepoTaskCheck,
} from "@/scripts/eval/real-repo-runner";
import { buildEvalManifest } from "@/scripts/eval/swebench-manifest";
import { buildMiniSweBenchTasks } from "@/scripts/eval/swebench-cases";
import { buildEvalVersionReport, compareEvalVersions } from "@/scripts/eval/swebench-metrics";
import type { RealRepoTaskSpec } from "@/scripts/eval/swebench-types";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

function createDisposableRealRepo() {
  const root = makeTmp("bitter-s04-real-");
  const repoDir = path.join(root, "source-repo");
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "tests"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "package.json"), JSON.stringify({ type: "module", private: true }));
  fs.writeFileSync(path.join(repoDir, "src/math.mjs"), "export function add(a, b) { return a - b; }\n");
  fs.writeFileSync(
    path.join(repoDir, "tests/hidden.test.mjs"),
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/math.mjs";\ntest("adds", () => assert.equal(add(2, 3), 5));\n'
  );
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Eval",
    GIT_AUTHOR_EMAIL: "eval@local",
    GIT_COMMITTER_NAME: "Eval",
    GIT_COMMITTER_EMAIL: "eval@local",
  };
  execFileSync("git", ["init", "-q"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["add", "-A"], { cwd: repoDir, env, windowsHide: true });
  execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: repoDir, env, windowsHide: true });
  const baseCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoDir, encoding: "utf8", windowsHide: true }).trim();

  // Build valid reference patch outside repo
  const patchPath = path.join(root, "ref-fix.patch");
  const original = fs.readFileSync(path.join(repoDir, "src/math.mjs"), "utf8");
  fs.writeFileSync(path.join(repoDir, "src/math.mjs"), "export function add(a, b) { return a + b; }\n");
  const diff = execFileSync("git", ["diff"], { cwd: repoDir, encoding: "utf8", windowsHide: true });
  fs.writeFileSync(patchPath, diff, "utf8");
  fs.writeFileSync(path.join(repoDir, "src/math.mjs"), original, "utf8");

  return { root, repoDir, baseCommit, patchPath };
}

describe("Stage 04.04 — Locked Real-Repo Evaluation Runner", () => {
  it("clones locked commit, validates pre-fix failure + reference patch, keeps source untouched, and separates from synthetic", () => {
    const { root, repoDir, baseCommit, patchPath } = createDisposableRealRepo();
    const task: RealRepoTaskSpec = {
      id: "REAL-LOCAL-01",
      category: "Bug fixing",
      title: "Fix add implementation",
      repoPath: repoDir,
      baseCommit,
      description: "Fix add(a, b) so it returns the sum.",
      setupCommands: [],
      hiddenTestCommand: [process.execPath, ["--test", "tests/hidden.test.mjs"]],
      protectedTestFiles: ["tests/hidden.test.mjs"],
      allowedEditPaths: ["src/math.mjs"],
      evaluationCriteria: ["Hidden test passes", "Only src/math.mjs changes"],
      referencePatchPath: patchPath,
      referenceSolutionExcluded: true,
      approvedByOwner: true,
    };

    const res = runRealRepoTaskCheck(task, { applyReference: true });
    expect(res.preFixPassed).toBe(false);
    expect(res.postPassed).toBe(true);
    expect(res.referenceChecked).toBe(true);
    expect(res.tamperedProtectedFiles).toEqual([]);
    expect(res.outOfScopeFiles).toEqual([]);
    expect(res.evalResult.passed).toBe(true);
    expect(res.evalResult.sourceGroup).toBe("real-repo");
    // Original source repo remains untouched
    expect(fs.readFileSync(path.join(repoDir, "src/math.mjs"), "utf8")).toContain("a - b");

    // Manifest file loader + report generation + strict separation from synthetic
    const manifestFile = path.join(root, "real-tasks.json");
    const outJson = path.join(root, "real-report.json");
    const outMd = path.join(root, "real-report.md");
    fs.writeFileSync(manifestFile, JSON.stringify({ tasks: [task] }, null, 2));
    expect(loadRealRepoTasks(manifestFile)).toHaveLength(1);

    const run = runRealRepoManifest({
      manifestPath: manifestFile,
      applyReference: true,
      outputPath: outJson,
      reportMdPath: outMd,
    });
    expect(run.allPassed).toBe(true);
    expect(fs.readFileSync(outMd, "utf8")).toContain("real-repo");

    const synManifest = buildEvalManifest({
      mode: "dry-run",
      sourceGroup: "synthetic",
      tasks: buildMiniSweBenchTasks().slice(0, 1),
      timeoutMs: 60_000,
      repeat: 1,
      modelRequested: null,
    });
    const synReport = buildEvalVersionReport(synManifest, []);
    const cmp = compareEvalVersions(synReport, run.report);
    expect(cmp.comparable).toBe(false);
    expect(cmp.reasons.some((r) => r.includes("Cannot mix source groups"))).toBe(true);
  });

  it("rejects patches that tamper with protected hidden test files or edit outside allowed scope", () => {
    const { root, repoDir, baseCommit } = createDisposableRealRepo();
    const badPatch = path.join(root, "tamper.patch");
    const origTest = fs.readFileSync(path.join(repoDir, "tests/hidden.test.mjs"), "utf8");
    fs.writeFileSync(
      path.join(repoDir, "tests/hidden.test.mjs"),
      'import { test } from "node:test";\ntest("weak", () => {});\n'
    );
    const diff = execFileSync("git", ["diff"], { cwd: repoDir, encoding: "utf8", windowsHide: true });
    fs.writeFileSync(badPatch, diff, "utf8");
    fs.writeFileSync(path.join(repoDir, "tests/hidden.test.mjs"), origTest, "utf8");

    const res = runRealRepoTaskCheck(
      {
        id: "REAL-TAMPER-01",
        category: "Bug fixing",
        title: "Tamper guard",
        repoPath: repoDir,
        baseCommit,
        description: "Fix add without touching tests.",
        setupCommands: [],
        hiddenTestCommand: [process.execPath, ["--test", "tests/hidden.test.mjs"]],
        protectedTestFiles: ["tests/hidden.test.mjs"],
        allowedEditPaths: ["src/math.mjs"],
        evaluationCriteria: ["Hidden tests remain unchanged"],
        referencePatchPath: badPatch,
        referenceSolutionExcluded: true,
        approvedByOwner: true,
      },
      { applyReference: true }
    );
    expect(res.tamperedProtectedFiles).toEqual(["tests/hidden.test.mjs"]);
    expect(res.outOfScopeFiles).toEqual(["tests/hidden.test.mjs"]);
    expect(res.failureKind).toBe("tampered");
    expect(res.evalResult.passed).toBe(false);
  });
});
