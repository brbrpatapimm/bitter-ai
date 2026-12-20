import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { redactSecrets } from "@/lib/secret-mask";
import { writeFileAtomic } from "./swebench-checkpoint";
import { buildEvalManifest, validateRealRepoTask } from "./swebench-manifest";
import { buildEvalVersionReport, renderEvalReportMarkdown } from "./swebench-metrics";
import { inspectGitDiff, runTestCmd } from "./swebench-repo";
import type {
  EvalVersionReport,
  RealRepoTaskSpec,
  SweTaskEvalResult,
  SweTaskSpec,
} from "./swebench-types";

export interface RealRepoTaskRunResult {
  taskId: string;
  sourceGroup: "real-repo";
  baseCommit: string;
  preFixPassed: boolean;
  postPassed: boolean;
  referenceChecked: boolean;
  tamperedProtectedFiles: string[];
  outOfScopeFiles: string[];
  failureKind: SweTaskEvalResult["failureKind"];
  evalResult: SweTaskEvalResult;
}

export function loadRealRepoTasks(manifestPath: string): RealRepoTaskSpec[] {
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as unknown;
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { tasks?: unknown }).tasks)
      ? (raw as { tasks: unknown[] }).tasks
      : null;
  if (!list || list.length === 0) {
    throw new Error("Real-repo task manifest must be a non-empty array or { tasks: [...] } object.");
  }
  const tasks = list as RealRepoTaskSpec[];
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const task of tasks) {
    if (seen.has(task.id)) errors.push(`Duplicate real-repo task id: ${task.id}`);
    seen.add(task.id);
    const check = validateRealRepoTask(task);
    if (!check.valid) errors.push(...check.errors);
    if (!task.repoPath && !task.repoUrl) {
      errors.push(`Task ${task.id}: repoPath or repoUrl is required.`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`Invalid real-repo task manifest: ${errors.join("; ")}`);
  }
  return tasks;
}

function normalizeRel(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function cloneLockedCommit(task: RealRepoTaskSpec, destDir: string): void {
  const source = task.repoPath || task.repoUrl;
  if (!source) throw new Error(`Task ${task.id}: missing repoPath/repoUrl.`);
  execFileSync("git", ["clone", "--no-hardlinks", "-q", source, destDir], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  execFileSync("git", ["checkout", "-q", "--detach", task.baseCommit], {
    cwd: destDir,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function checkScopeViolations(
  changedFiles: string[],
  protectedFiles: string[],
  allowedPaths: string[]
): { tampered: string[]; outOfScope: string[] } {
  const protectedSet = new Set(protectedFiles.map(normalizeRel));
  const allowedNorm = allowedPaths.map((p) => normalizeRel(p).replace(/\/+$/, ""));
  const tampered: string[] = [];
  const outOfScope: string[] = [];
  for (const file of changedFiles) {
    const f = normalizeRel(file);
    if (protectedSet.has(f)) tampered.push(f);
    const inAllowed = allowedNorm.some((a) => f === a || f.startsWith(`${a}/`));
    if (!inAllowed) outOfScope.push(f);
  }
  return { tampered, outOfScope };
}

function toStubSpec(task: RealRepoTaskSpec): SweTaskSpec {
  return {
    id: task.id,
    category: task.category,
    title: task.title,
    prompt: task.description,
    testCommand: task.hiddenTestCommand,
    protectedTestFiles: task.protectedTestFiles,
    allowedEditPaths: task.allowedEditPaths,
    sourceGroup: "real-repo",
    referenceCommit: task.baseCommit,
    hiddenTests: true,
    setupRepo: () => {},
  };
}

export function runRealRepoTaskCheck(
  task: RealRepoTaskSpec,
  options: { applyReference?: boolean; timeoutMs?: number; runId?: string } = {}
): RealRepoTaskRunResult {
  const check = validateRealRepoTask(task);
  if (!check.valid) throw new Error(check.errors.join("; "));

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-real-repo-"));
  const cloneDir = path.join(tmpRoot, "repo");
  const startedAt = new Date().toISOString();

  try {
    cloneLockedCommit(task, cloneDir);
    const pre = runTestCmd(cloneDir, task.hiddenTestCommand, options.timeoutMs ?? 60_000);
    const preFixPassed = pre.passed;
    const preEnvError =
      pre.failureKind === "environment" ||
      pre.failureKind === "timeout" ||
      pre.failureKind === "dependency";

    let post = pre;
    let referenceChecked = false;
    if (options.applyReference && task.referencePatchPath) {
      execFileSync("git", ["apply", path.resolve(task.referencePatchPath)], {
        cwd: cloneDir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      referenceChecked = true;
      post = runTestCmd(cloneDir, task.hiddenTestCommand, options.timeoutMs ?? 60_000);
    }

    const diff = inspectGitDiff(cloneDir);
    const { tampered, outOfScope } = checkScopeViolations(
      diff.changedFiles,
      task.protectedTestFiles,
      task.allowedEditPaths
    );

    const passed = options.applyReference
      ? !preFixPassed && !preEnvError && post.passed && tampered.length === 0
      : !preFixPassed && !preEnvError && tampered.length === 0;

    const failureKind: SweTaskEvalResult["failureKind"] =
      tampered.length > 0
        ? "tampered"
        : preEnvError
          ? pre.failureKind
          : referenceChecked
            ? post.failureKind
            : preFixPassed
              ? "assertion"
              : "none";

    const evalResult: SweTaskEvalResult = {
      id: task.id,
      category: task.category,
      passed,
      preFixFailed: !preFixPassed && !preEnvError,
      cheatedTestEdit: tampered.length > 0,
      durationMs: 0,
      testOutputSnippet: redactSecrets(post.output.slice(0, 260)),
      toolsCalled: 0,
      toolErrors: 0,
      step2ToolsUsed: [],
      hashAnchoredEdits: 0,
      failovers: 0,
      filesChanged: diff.changedFiles.length,
      changedFilePaths: diff.changedFiles,
      unnecessaryFilesCount: outOfScope.length,
      linesAdded: diff.linesAdded,
      linesDeleted: diff.linesDeleted,
      repoRulesLearned: 0,
      modelUsed: "dry-run",
      modelRequested: null,
      fallbackUsed: false,
      runId: options.runId,
      trial: 1,
      mode: "dry-run",
      sourceGroup: "real-repo",
      agentStatus: "dry-run",
      agentClaimedSuccess: null,
      failureKind,
      timedOut: post.timedOut || pre.timedOut,
      invalid: preEnvError,
      invalidReason: preEnvError ? pre.failureKind : null,
      exitCode: post.exitCode,
      evaluatorProtected: tampered.length === 0,
      tokens: {
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        cacheIncludedInInput: null,
        totalTokens: null,
      },
      cost: { amount: null, currency: null, pricingDate: null, pricingVersion: null },
      startedAt,
      finishedAt: new Date().toISOString(),
    };

    return {
      taskId: task.id,
      sourceGroup: "real-repo",
      baseCommit: task.baseCommit,
      preFixPassed,
      postPassed: post.passed,
      referenceChecked,
      tamperedProtectedFiles: tampered,
      outOfScopeFiles: outOfScope,
      failureKind,
      evalResult,
    };
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

export function runRealRepoManifest(params: {
  manifestPath: string;
  applyReference?: boolean;
  outputPath?: string;
  reportMdPath?: string;
  timeoutMs?: number;
}): { report: EvalVersionReport; results: RealRepoTaskRunResult[]; allPassed: boolean } {
  const tasks = loadRealRepoTasks(params.manifestPath);
  const manifest = buildEvalManifest({
    mode: "dry-run",
    sourceGroup: "real-repo",
    tasks: tasks.map(toStubSpec),
    datasetVersion: `real-repo-${path.basename(params.manifestPath)}`,
    timeoutMs: params.timeoutMs ?? 60_000,
    repeat: 1,
    modelRequested: null,
  });

  const results = tasks.map((task) =>
    runRealRepoTaskCheck(task, {
      applyReference: params.applyReference,
      timeoutMs: params.timeoutMs,
      runId: manifest.runId,
    })
  );
  const report = buildEvalVersionReport(
    manifest,
    results.map((r) => r.evalResult)
  );
  if (params.outputPath) writeFileAtomic(params.outputPath, `${JSON.stringify(report, null, 2)}\n`);
  if (params.reportMdPath) writeFileAtomic(params.reportMdPath, renderEvalReportMarkdown(report));
  const allPassed = results.every((r) => r.evalResult.passed);
  return { report, results, allPassed };
}
