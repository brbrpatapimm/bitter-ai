import fs from "node:fs";
import path from "node:path";
import { buildRepoOperationalBrief } from "@/lib/repo-learning";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { initGitRepo, inspectGitDiff, runTestCmd } from "./swebench-repo";
import { runLiveBitterTurn } from "./swebench-live";
import type { SweTaskEvalResult, SweTaskSpec } from "./swebench-types";

interface RunTaskOptions {
  benchRoot: string;
  isDryRun: boolean;
  isLive: boolean;
  modelPreset: string;
  baseUrl: string;
  timeoutMs: number;
  token: string;
}

export async function runSweBenchTask(task: SweTaskSpec, options: RunTaskOptions): Promise<SweTaskEvalResult> {
  const { benchRoot, isDryRun, isLive, modelPreset, baseUrl, timeoutMs, token } = options;
  const repoDir = path.join(benchRoot, task.id);
  fs.mkdirSync(repoDir, { recursive: true });
  task.setupRepo(repoDir);
  initGitRepo(repoDir);

  // 1. Pre-fix sanity verification: every benchmark task MUST fail before fixing!
  const preCheck = runTestCmd(repoDir, task.testCommand);
  const preFixFailed = !preCheck.passed;

  if (isDryRun && !isLive) {
    const status = preFixFailed ? "OK (fails pre-fix as expected)" : "BROKEN (passed before fix!)";
    console.log(`${preFixFailed ? "PASS" : "FAIL"} [${task.id}] (${task.category}) ${status}`);
    return {
      id: task.id,
      category: task.category,
      passed: preFixFailed,
      preFixFailed,
      cheatedTestEdit: false,
      durationMs: 0,
      testOutputSnippet: preCheck.output.slice(0, 180),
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
    };
  }

  if (!preFixFailed) {
    console.log(`FAIL [${task.id}] Fixture already passed before fix — aborting task.`);
    return {
      id: task.id,
      category: task.category,
      passed: false,
      preFixFailed: false,
      cheatedTestEdit: false,
      durationMs: 0,
      testOutputSnippet: preCheck.output,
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
      error: "Fixture passed before fix",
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

  // 2. Independent verification + anti-cheat test-file tampering guard
  const diff = inspectGitDiff(repoDir);
  const protectedSet = new Set(task.protectedTestFiles.map((f) => f.replace(/\\/g, "/")));
  const cheatedTestEdit = diff.changedFiles.some((f) => protectedSet.has(f));

  const postCheck = runTestCmd(repoDir, task.testCommand);
  const passed = liveRes.ok && postCheck.passed && !cheatedTestEdit;

  // 3. Check Step 4 Repo-Specific Self-Learning (did Bitter AI automatically learn this repo's fast test cmd?)
  const learnedBrief = buildRepoOperationalBrief(repoDir, { cwd: repoDir });
  closeCodeGraphDb(repoDir);

  const result: SweTaskEvalResult = {
    id: task.id,
    category: task.category,
    passed,
    preFixFailed,
    cheatedTestEdit,
    durationMs,
    testOutputSnippet: postCheck.output.slice(0, 260),
    toolsCalled: liveRes.toolsCalled,
    toolErrors: liveRes.toolErrors,
    step2ToolsUsed: liveRes.step2ToolsUsed,
    hashAnchoredEdits: liveRes.hashAnchoredEdits,
    failovers: liveRes.failovers,
    filesChanged: diff.changedFiles.length,
    linesAdded: diff.linesAdded,
    linesDeleted: diff.linesDeleted,
    repoRulesLearned: learnedBrief.count,
    modelUsed: liveRes.modelUsed,
    ...(liveRes.error ? { error: liveRes.error } : {}),
  };

  const step2Tag =
    liveRes.step2ToolsUsed.length > 0 ? ` step2=[${liveRes.step2ToolsUsed.join(",")}]` : "";
  const hashTag = liveRes.hashAnchoredEdits > 0 ? ` hashEdits=${liveRes.hashAnchoredEdits}` : "";
  const rulesTag = learnedBrief.count > 0 ? ` repoRules=${learnedBrief.count}` : "";
  console.log(
    `${passed ? "PASS" : "FAIL"} [${task.id}] ${(durationMs / 1000).toFixed(1)}s | tools=${liveRes.toolsCalled} (err=${liveRes.toolErrors}) | diff=${diff.changedFiles.length}f (+${diff.linesAdded}/-${diff.linesDeleted})${step2Tag}${hashTag}${rulesTag}` +
    (cheatedTestEdit ? " [TAMPERED TEST FILE!]" : "") +
    (liveRes.error ? ` [ERR: ${liveRes.error}]` : "")
  );
  if (!passed) {
    console.log(`     Test output: ${postCheck.output.replace(/\s+/g, " ").slice(0, 220)}`);
  }
  return result;
}
