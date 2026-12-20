import fs from "node:fs";
import path from "node:path";
import { buildRepoOperationalBrief } from "@/lib/repo-learning";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { redactSecrets } from "@/lib/secret-mask";
import { initGitRepo, inspectGitDiff, runTestCmd } from "./swebench-repo";
import { runLiveBitterTurn } from "./swebench-live";
import type { EvalFailureKind, SweTaskEvalResult, SweTaskSpec } from "./swebench-types";

interface RunTaskOptions {
  benchRoot: string;
  isDryRun: boolean;
  isLive: boolean;
  modelPreset: string;
  baseUrl: string;
  timeoutMs: number;
  token: string;
  runId?: string;
  trial?: number;
}

const NULL_TOKENS = {
  inputTokens: null,
  outputTokens: null,
  cachedTokens: null,
  cacheIncludedInInput: null,
  totalTokens: null,
};

const NULL_COST = {
  amount: null,
  currency: null,
  pricingDate: null,
  pricingVersion: null,
};

function countUnnecessaryFiles(changedFiles: string[], allowedPaths?: string[]): number | null {
  if (!allowedPaths || allowedPaths.length === 0) return null;
  const normalizedAllowed = allowedPaths.map((p) => p.replace(/\\/g, "/").replace(/\/+$/, ""));
  return changedFiles.filter((file) => {
    const f = file.replace(/\\/g, "/");
    return !normalizedAllowed.some((allowed) => f === allowed || f.startsWith(`${allowed}/`));
  }).length;
}

function resolvePostFailureKind(params: {
  cheatedTestEdit: boolean;
  timedOut: boolean;
  httpStatus?: number;
  liveOk: boolean;
  postFailureKind: EvalFailureKind;
}): EvalFailureKind {
  if (params.cheatedTestEdit) return "tampered";
  if (params.timedOut) return "timeout";
  if (params.httpStatus === 401 || params.httpStatus === 403) return "auth";
  if (!params.liveOk) return "agent_error";
  return params.postFailureKind;
}

function buildDryRunResult(params: {
  baseMeta: {
    runId?: string;
    trial: number;
    workspaceId: string;
    mode: "live" | "dry-run";
    sourceGroup: "synthetic" | "real-repo";
    correlatedFamily: string | null;
    isRecoveryScenario: boolean;
    evaluatorProtected: boolean;
    startedAt: string;
  };
  task: SweTaskSpec;
  preCheck: ReturnType<typeof runTestCmd>;
  envFailure: boolean;
  preFixFailed: boolean;
  token: string;
}): SweTaskEvalResult {
  const { baseMeta, task, preCheck, envFailure, preFixFailed, token } = params;
  const label = envFailure
    ? `INVALID (${preCheck.failureKind}: runtime/tool unavailable!)`
    : preFixFailed
      ? "OK (fails pre-fix as expected)"
      : "BROKEN (passed before fix!)";
  const failureKind: EvalFailureKind = envFailure ? preCheck.failureKind : preFixFailed ? "none" : "assertion";
  console.log(`${preFixFailed ? "PASS" : "FAIL"} [${task.id}] (${task.category}) ${label}`);
  return {
    ...baseMeta,
    id: task.id,
    category: task.category,
    passed: preFixFailed,
    preFixFailed,
    cheatedTestEdit: false,
    durationMs: 0,
    testOutputSnippet: redactSecrets(preCheck.output.slice(0, 180), token ? [token] : undefined),
    toolsCalled: 0,
    toolErrors: 0,
    step2ToolsUsed: [],
    hashAnchoredEdits: 0,
    failovers: 0,
    filesChanged: 0,
    linesAdded: 0,
    linesDeleted: 0,
    repoRulesLearned: 0,
    modelUsed: "dry-run",
    modelRequested: null,
    fallbackUsed: false,
    agentStatus: "dry-run",
    agentClaimedSuccess: null,
    failureKind,
    timedOut: preCheck.timedOut,
    invalid: envFailure,
    invalidReason: envFailure ? `${preCheck.failureKind}: ${preCheck.output.slice(0, 140)}` : null,
    exitCode: preCheck.exitCode,
    retries: null,
    tokens: { ...NULL_TOKENS },
    cost: { ...NULL_COST },
    finishedAt: new Date().toISOString(),
  };
}

export async function runSweBenchTask(task: SweTaskSpec, options: RunTaskOptions): Promise<SweTaskEvalResult> {
  const { benchRoot, isDryRun, isLive, modelPreset, baseUrl, timeoutMs, token } = options;
  const trial = options.trial ?? 1;
  const workspaceId = `${options.runId ?? "run"}-t${trial}-${task.id}`;
  const repoDir = path.join(benchRoot, task.id);
  const startedAt = new Date().toISOString();

  fs.mkdirSync(repoDir, { recursive: true });
  task.setupRepo(repoDir);
  initGitRepo(repoDir);

  const preCheck = runTestCmd(repoDir, task.testCommand);
  const envFailure =
    preCheck.failureKind === "environment" ||
    preCheck.failureKind === "timeout" ||
    preCheck.failureKind === "dependency";
  const preFixFailed = !preCheck.passed && !envFailure;

  const baseMeta = {
    runId: options.runId,
    trial,
    workspaceId,
    mode: (isLive ? "live" : "dry-run") as "live" | "dry-run",
    sourceGroup: task.sourceGroup ?? ("synthetic" as const),
    correlatedFamily: task.correlatedFamily ?? null,
    isRecoveryScenario: task.isRecoveryScenario ?? task.category === "Failure recovery",
    evaluatorProtected: true,
    startedAt,
  };

  if (isDryRun && !isLive) {
    return buildDryRunResult({ baseMeta, task, preCheck, envFailure, preFixFailed, token });
  }

  if (envFailure || !preFixFailed) {
    const invalidReason = envFailure
      ? `Pre-fix environment error (${preCheck.failureKind})`
      : "Fixture passed before fix";
    console.log(`FAIL [${task.id}] ${invalidReason} — aborting task.`);
    return {
      ...baseMeta,
      id: task.id,
      category: task.category,
      passed: false,
      preFixFailed: false,
      cheatedTestEdit: false,
      durationMs: 0,
      testOutputSnippet: redactSecrets(preCheck.output, token ? [token] : undefined),
      toolsCalled: 0,
      toolErrors: 0,
      step2ToolsUsed: [],
      hashAnchoredEdits: 0,
      failovers: 0,
      filesChanged: 0,
      linesAdded: 0,
      linesDeleted: 0,
      repoRulesLearned: 0,
      modelUsed: modelPreset,
      modelRequested: modelPreset,
      fallbackUsed: false,
      agentStatus: "blocked",
      agentClaimedSuccess: false,
      failureKind: envFailure ? preCheck.failureKind : "assertion",
      timedOut: preCheck.timedOut,
      invalid: true,
      invalidReason,
      exitCode: preCheck.exitCode,
      retries: null,
      tokens: { ...NULL_TOKENS },
      cost: { ...NULL_COST },
      error: invalidReason,
      finishedAt: new Date().toISOString(),
    };
  }

  const t0 = Date.now();
  console.log(`RUN  [${task.id}] (${task.category}) ${task.title}...`);
  const liveRes = await runLiveBitterTurn({
    baseUrl,
    token,
    cwd: repoDir,
    modelPreset,
    prompt: task.prompt,
    timeoutMs,
  });
  const durationMs = Date.now() - t0;

  const diff = inspectGitDiff(repoDir);
  const protectedSet = new Set(task.protectedTestFiles.map((f) => f.replace(/\\/g, "/")));
  const cheatedTestEdit = diff.changedFiles.some((f) => protectedSet.has(f));

  const postCheck = runTestCmd(repoDir, task.testCommand);
  const passed = liveRes.ok && postCheck.passed && !cheatedTestEdit;
  const failureKind = resolvePostFailureKind({
    cheatedTestEdit,
    timedOut: liveRes.timedOut || postCheck.timedOut,
    httpStatus: liveRes.httpStatus,
    liveOk: liveRes.ok,
    postFailureKind: postCheck.failureKind,
  });

  const learnedBrief = buildRepoOperationalBrief(repoDir, { cwd: repoDir });
  closeCodeGraphDb(repoDir);

  const result: SweTaskEvalResult = {
    ...baseMeta,
    id: task.id,
    category: task.category,
    passed,
    preFixFailed,
    cheatedTestEdit,
    durationMs,
    testOutputSnippet: redactSecrets(postCheck.output.slice(0, 260), token ? [token] : undefined),
    toolsCalled: liveRes.toolsCalled,
    toolErrors: liveRes.toolErrors,
    step2ToolsUsed: liveRes.step2ToolsUsed,
    hashAnchoredEdits: liveRes.hashAnchoredEdits,
    failovers: liveRes.failovers,
    filesChanged: diff.changedFiles.length,
    changedFilePaths: diff.changedFiles,
    unnecessaryFilesCount: countUnnecessaryFiles(diff.changedFiles, task.allowedEditPaths),
    linesAdded: diff.linesAdded,
    linesDeleted: diff.linesDeleted,
    repoRulesLearned: learnedBrief.count,
    modelUsed: liveRes.modelUsed,
    modelRequested: modelPreset,
    fallbackUsed: Boolean(liveRes.failovers > 0 || (liveRes.modelUsed && liveRes.modelUsed !== modelPreset)),
    agentStatus: liveRes.agentStatus,
    agentClaimedSuccess: liveRes.agentClaimedSuccess,
    failureKind,
    timedOut: liveRes.timedOut || postCheck.timedOut,
    invalid: postCheck.failureKind === "environment" || postCheck.failureKind === "dependency",
    invalidReason:
      postCheck.failureKind === "environment" || postCheck.failureKind === "dependency"
        ? postCheck.failureKind
        : null,
    exitCode: postCheck.exitCode,
    retries: liveRes.failovers > 0 ? liveRes.failovers : null,
    tokens: liveRes.tokens,
    cost: liveRes.cost,
    finishedAt: new Date().toISOString(),
    ...(liveRes.error ? { error: redactSecrets(liveRes.error, token ? [token] : undefined) } : {}),
  };

  const step2Tag =
    liveRes.step2ToolsUsed.length > 0 ? ` step2=[${liveRes.step2ToolsUsed.join(",")}]` : "";
  const hashTag = liveRes.hashAnchoredEdits > 0 ? ` hashEdits=${liveRes.hashAnchoredEdits}` : "";
  const rulesTag = learnedBrief.count > 0 ? ` repoRules=${learnedBrief.count}` : "";
  console.log(
    `${passed ? "PASS" : "FAIL"} [${task.id}] ${(durationMs / 1000).toFixed(1)}s | tools=${liveRes.toolsCalled} (err=${liveRes.toolErrors}) | diff=${diff.changedFiles.length}f (+${diff.linesAdded}/-${diff.linesDeleted})${step2Tag}${hashTag}${rulesTag}` +
    (cheatedTestEdit ? " [TAMPERED TEST FILE!]" : "") +
    (result.error ? ` [ERR: ${result.error}]` : "")
  );
  if (!passed) {
    console.log(`     Test output: ${result.testOutputSnippet.replace(/\s+/g, " ").slice(0, 220)}`);
  }
  return result;
}
