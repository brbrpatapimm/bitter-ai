/**
 * Bitter AI — Local Mini SWE-bench Empirical Benchmark Harness (Stage 04)
 *
 * Modes:
 *   npm run eval:swebench -- --dry-run [--only=SWE-04,SWE-07] [--output=report.json] [--report-md=report.md]
 *   npm run eval:swebench -- --compare=baseline.json,candidate.json [--report-md=comparison.md]
 *   npm run eval:swebench -- --live --allow-live --model=<provider::model> [--pilot] [--max-cost-usd=1] [--resume] [--output=run.json]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildMiniSweBenchTasks } from "./eval/swebench-cases";
import {
  appendTaskCheckpoint,
  checkpointPathForOutput,
  loadCheckpointedResults,
  resultAttemptKey,
  writeFileAtomic,
  writeManifestCheckpoint,
} from "./eval/swebench-checkpoint";
import { getFlagValue, handleCompareMode, parseRunOptions } from "./eval/swebench-cli";
import { runRealRepoManifest } from "./eval/real-repo-runner";
import {
  checkLivePreflight,
  evaluateLiveStopCondition,
  readLocalAuthToken,
} from "./eval/swebench-live";
import {
  buildEvalManifest,
  compareEvalManifests,
  filterTasksByOnlyArg,
  validateSyntheticDataset,
} from "./eval/swebench-manifest";
import {
  buildEvalVersionReport,
  computeEffectiveTotalTokens,
  renderEvalReportMarkdown,
} from "./eval/swebench-metrics";
import { reportSweBench } from "./eval/swebench-reporter";
import { runSweBenchTask } from "./eval/swebench-run-task";
import type { EvalManifest, SweTaskEvalResult, SweTaskSpec } from "./eval/swebench-types";

export { buildMiniSweBenchTasks } from "./eval/swebench-cases";
export type { SweTaskEvalResult, SweTaskSpec } from "./eval/swebench-types";

function assertResumeCompatible(existingManifest: EvalManifest, currentManifest: EvalManifest, requestedRunId?: string): void {
  const diff = compareEvalManifests(existingManifest, currentManifest);
  const reasons = diff.differences
    .filter((d) => d.severity === "breaking" || d.field === "repeat" || d.field === "commitSha")
    .map((d) => `${d.field}: ${JSON.stringify(d.baseline)} != ${JSON.stringify(d.candidate)}`);
  if (existingManifest.pilotOnly !== currentManifest.pilotOnly) {
    reasons.push(`pilotOnly: ${existingManifest.pilotOnly} != ${currentManifest.pilotOnly}`);
  }
  if (requestedRunId && existingManifest.runId !== requestedRunId) {
    reasons.push(`runId: ${existingManifest.runId} != ${requestedRunId}`);
  }
  if (reasons.length > 0) {
    throw new Error(`Resume rejected due to incompatible checkpoint manifest (${reasons.join("; ")}).`);
  }
}

function restoreCheckpointState(checkpointFile: string | undefined, resume: boolean) {
  const completedMap = new Map<string, SweTaskEvalResult>();
  const allResults: SweTaskEvalResult[] = [];
  const warnings: string[] = [];
  const existing = resume && checkpointFile ? loadCheckpointedResults(checkpointFile) : null;
  if (!existing) return { existing: null, completedMap, allResults, warnings };
  for (const row of existing.results) {
    completedMap.set(resultAttemptKey(row), row);
    allResults.push(row);
  }
  if (existing.duplicateDropped > 0) warnings.push(`Dropped ${existing.duplicateDropped} duplicate checkpoint entries.`);
  if (existing.corruptedLines > 0) warnings.push(`Skipped ${existing.corruptedLines} truncated checkpoint lines.`);
  if (existing.mismatchedRunLines > 0) warnings.push(`Skipped ${existing.mismatchedRunLines} mismatched runId checkpoint lines.`);
  return { existing, completedMap, allResults, warnings };
}

function checkLiveGuard(params: {
  modelRequested: string;
  modelUsed: string;
  allowFallback: boolean;
  spentCostUsd: number;
  costBudgetUsd: number | null;
  spentTokens: number;
  tokenBudget: number | null;
  pilotOnly: boolean;
  costReadable: boolean;
  tokensReadable: boolean;
  httpStatus?: number;
}) {
  return evaluateLiveStopCondition(params);
}

async function runTrials(options: {
  tasks: SweTaskSpec[];
  benchRoot: string;
  isDryRun: boolean;
  isLive: boolean;
  modelPreset: string;
  baseUrl: string;
  timeoutMs: number;
  token: string;
  repeat: number;
  outputPath: string | undefined;
  manifestOut: string | undefined;
  reportMdPath: string | undefined;
  resume: boolean;
  runId: string | undefined;
  pilotOnly: boolean;
  allowLive: boolean;
  allowFallback: boolean;
  costBudgetUsd: number | null;
  tokenBudget: number | null;
}): Promise<void> {
  const { tasks, benchRoot, isDryRun, isLive, modelPreset, baseUrl, timeoutMs, token, repeat, outputPath } = options;
  const checkpointFile = outputPath ? checkpointPathForOutput(outputPath) : undefined;
  const { existing, completedMap, allResults, warnings } = restoreCheckpointState(checkpointFile, options.resume);

  const currentManifest = buildEvalManifest({
    runId: options.runId,
    mode: isLive ? "live" : "dry-run",
    sourceGroup: "synthetic",
    tasks,
    timeoutMs,
    repeat,
    modelRequested: isLive ? modelPreset : null,
    allowFallback: options.allowFallback,
    costBudgetUsd: options.costBudgetUsd,
    tokenBudget: options.tokenBudget,
    pilotOnly: options.pilotOnly,
    liveApproved: isLive && options.allowLive,
  });

  if (existing?.manifest) {
    assertResumeCompatible(existing.manifest, currentManifest, options.runId);
  }
  const manifest = existing?.manifest ?? currentManifest;

  if (options.manifestOut) writeFileAtomic(options.manifestOut, `${JSON.stringify(manifest, null, 2)}\n`);
  if (checkpointFile) writeManifestCheckpoint(checkpointFile, manifest);

  let spentCostUsd = allResults.reduce((acc, r) => acc + (r.cost?.amount ?? 0), 0);
  let spentTokens = allResults.reduce((acc, r) => acc + (computeEffectiveTotalTokens(r.tokens) ?? 0), 0);
  let allPriorCostReadable = allResults.every((r) => typeof r.cost?.amount === "number");
  let allPriorTokensReadable = allResults.every((r) => computeEffectiveTotalTokens(r.tokens) !== null);
  let stoppedEarly = false;

  const allTasksLeftInTrial = (trial: number, taskIdx: number) =>
    trial < repeat || taskIdx < tasks.length - 1;

  for (let trial = 1; trial <= repeat && !stoppedEarly; trial++) {
    const trialResults: SweTaskEvalResult[] = [];
    const trialRoot = repeat === 1 ? benchRoot : path.join(benchRoot, `trial-${trial}`);
    console.log(`Trial ${trial}/${repeat}`);

    for (let taskIdx = 0; taskIdx < tasks.length; taskIdx++) {
      const task = tasks[taskIdx];
      const key = resultAttemptKey({ id: task.id, trial });
      const cached = completedMap.get(key);
      if (cached) {
        console.log(`SKIP [${task.id}] (trial ${trial}) restored from checkpoint`);
        trialResults.push(cached);
        continue;
      }

      if (isLive) {
        const preStop = checkLiveGuard({
          modelRequested: modelPreset,
          modelUsed: modelPreset,
          allowFallback: options.allowFallback,
          spentCostUsd,
          costBudgetUsd: options.costBudgetUsd,
          spentTokens,
          tokenBudget: options.tokenBudget,
          pilotOnly: options.pilotOnly,
          costReadable: allPriorCostReadable,
          tokensReadable: allPriorTokensReadable,
        });
        if (preStop.shouldStop) {
          warnings.push(preStop.reason ?? "Live run stopped before task by budget guard.");
          console.error(`STOP: ${preStop.reason}`);
          stoppedEarly = true;
          process.exitCode = 1;
          break;
        }
      }

      const res = await runSweBenchTask(task, {
        benchRoot: trialRoot,
        isDryRun,
        isLive,
        modelPreset,
        baseUrl,
        timeoutMs,
        token,
        runId: manifest.runId,
        trial,
      });

      trialResults.push(res);
      allResults.push(res);
      completedMap.set(key, res);
      if (checkpointFile) appendTaskCheckpoint(checkpointFile, manifest, res);

      if (isLive) {
        const costReadable = typeof res.cost?.amount === "number";
        const tokensUsed = computeEffectiveTotalTokens(res.tokens);
        const tokensReadable = tokensUsed !== null;
        allPriorCostReadable = allPriorCostReadable && costReadable;
        allPriorTokensReadable = allPriorTokensReadable && tokensReadable;
        spentCostUsd += res.cost?.amount ?? 0;
        spentTokens += tokensUsed ?? 0;
        const stop = checkLiveGuard({
          httpStatus: res.failureKind === "auth" ? 401 : undefined,
          modelRequested: modelPreset,
          modelUsed: res.modelUsed,
          allowFallback: options.allowFallback,
          spentCostUsd,
          costBudgetUsd: options.costBudgetUsd,
          spentTokens,
          tokenBudget: options.tokenBudget,
          pilotOnly: options.pilotOnly,
          costReadable,
          tokensReadable,
        });
        if (stop.shouldStop) {
          warnings.push(stop.reason ?? "Live run stopped by safety guard.");
          console.error(`STOP: ${stop.reason}`);
          stoppedEarly = true;
          const overCost = options.costBudgetUsd !== null && spentCostUsd > options.costBudgetUsd + 1e-12;
          const overTokens = options.tokenBudget !== null && spentTokens > options.tokenBudget;
          const hasHardFailure =
            res.failureKind === "auth" ||
            stop.failureKind === "auth" ||
            stop.failureKind === "model_drift" ||
            overCost ||
            overTokens ||
            (options.costBudgetUsd !== null && !costReadable) ||
            (options.tokenBudget !== null && !tokensReadable) ||
            allTasksLeftInTrial(trial, taskIdx);
          if (hasHardFailure) process.exitCode = 1;
          break;
        }
      }
    }

    if (!reportSweBench(trialResults, isLive, modelPreset)) process.exitCode = 1;
  }

  const versionReport = buildEvalVersionReport(manifest, allResults, warnings);
  if (outputPath) writeFileAtomic(outputPath, `${JSON.stringify(versionReport, null, 2)}\n`);
  if (options.reportMdPath) writeFileAtomic(options.reportMdPath, renderEvalReportMarkdown(versionReport));
}

async function main() {
  const args = process.argv.slice(2);
  const opts = parseRunOptions(args);
  if (opts.compareArg) {
    handleCompareMode(opts.compareArg, opts.reportMdPath, opts.outputPath);
    return;
  }

  const realTasksPath = getFlagValue(args, "real-tasks");
  if (realTasksPath) {
    const res = runRealRepoManifest({
      manifestPath: realTasksPath,
      applyReference: args.includes("--apply-reference"),
      outputPath: opts.outputPath,
      reportMdPath: opts.reportMdPath,
      timeoutMs: Number(getFlagValue(args, "timeout-ms") || 60_000),
    });
    if (!res.allPassed) process.exitCode = 1;
    return;
  }

  const isLive = args.includes("--live");
  const isDryRun = args.includes("--dry-run") || !isLive;
  const keepTmp = args.includes("--keep");
  const modelPreset = getFlagValue(args, "model") || "antigravity::gemini-4-hydrogen-high";
  const baseUrl = getFlagValue(args, "url") || "http://127.0.0.1:3000";
  const timeoutMs = Number(getFlagValue(args, "timeout-ms") || 300_000);

  const allTasks = buildMiniSweBenchTasks();
  const validation = validateSyntheticDataset(allTasks);
  if (!validation.valid) throw new Error(`Synthetic dataset validation failed: ${validation.errors.join("; ")}`);

  let tasks = filterTasksByOnlyArg(allTasks, getFlagValue(args, "only"));
  if (opts.pilotOnly && tasks.length > 2) tasks = tasks.slice(0, 2);
  if (tasks.length === 0) {
    console.error("No SWE-bench tasks matched filter.");
    process.exit(1);
  }

  let token = "";
  if (isLive) {
    if (opts.allowLive) {
      try {
        token = readLocalAuthToken();
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    }
    const preflight = checkLivePreflight({
      allowLive: opts.allowLive,
      token,
      modelPreset,
      baseUrl,
      costBudgetUsd: opts.costBudgetUsd,
      tokenBudget: opts.tokenBudget,
      allowFallback: opts.allowFallback,
    });
    if (!preflight.allowed) {
      console.error(preflight.reason);
      process.exit(1);
    }
  }

  const benchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-swebench-"));
  console.log(
    `\n=== Bitter AI — Local Mini SWE-bench (${isLive ? "LIVE" : "DRY-RUN"}) ===\n` +
    `Tasks: ${tasks.length} | Workspace: ${benchRoot}` +
    (isLive ? ` | Model: ${modelPreset} | Target: ${baseUrl}` : "") +
    (opts.pilotOnly ? " | PILOT (max 2 tasks)" : "") +
    "\n"
  );

  try {
    await runTrials({ tasks, benchRoot, isDryRun, isLive, modelPreset, baseUrl, timeoutMs, token, ...opts });
  } finally {
    if (!keepTmp) {
      try {
        fs.rmSync(benchRoot, { recursive: true, force: true });
      } catch {
        // Ignore Windows handle lag during cleanup
      }
    }
  }
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase().endsWith("eval-swebench.ts");
if (isDirectEntry) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
