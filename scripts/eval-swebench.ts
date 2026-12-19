/**
 * Bitter AI — Local Mini SWE-bench Empirical Benchmark Harness
 *
 * Permanent, repeatable 100-task real-Git-repository bug-fixing & refactoring benchmark
 * covering giant 250-file monorepos, async concurrency races, Python AST/closure regressions,
 * 8-caller cross-file API refactors, SQLi/cursor-pagination boundaries, and HTML/JS web apps.
 *
 * Modes:
 *   npm run eval:swebench -- --dry-run
 *     Generates all 100 Git repos in a temp workspace, verifies EVERY task starts FAILING
 *     (proving zero broken/pre-passing fixtures), and cleans up.
 *
 *   npm run eval:swebench -- --live [--only=SWE-01,SWE-04] [--model=antigravity::gemini-4-hydrogen-high] [--url=http://127.0.0.1:3000]
 *     Sends each repo to a live Bitter AI server (`/api/chat` SSE), runs the frozen test suite
 *     independently, enforces zero test-file tampering, inspects `git diff --numstat`, tracks
 *     Step 2 tool adoption (`repo_map`, `find_callers`, `read_symbol`, hash anchors) + Step 4
 *     repo operational self-learning, and appends trend telemetry to:
 *       `~/.bitter-ai/arena/swebench-history.jsonl`
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildMiniSweBenchTasks } from "./eval/swebench-cases";
import { readLocalAuthToken } from "./eval/swebench-live";
import { reportSweBench } from "./eval/swebench-reporter";
import { runSweBenchTask } from "./eval/swebench-run-task";
import type { SweTaskEvalResult, SweTaskSpec } from "./eval/swebench-types";

export { buildMiniSweBenchTasks } from "./eval/swebench-cases";
export type { SweTaskEvalResult, SweTaskSpec } from "./eval/swebench-types";

function parseRunOptions(args: string[]): { repeat: number; outputPath: string | undefined } {
  const repeatArg = args.find((arg) => arg.startsWith("--repeat="))?.slice("--repeat=".length);
  const repeat = repeatArg === undefined ? 1 : Number(repeatArg);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) {
    throw new Error("--repeat must be an integer from 1 to 20.");
  }
  const outputPath = args.find((arg) => arg.startsWith("--output="))?.slice("--output=".length);
  return { repeat, outputPath };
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
}): Promise<void> {
  const { tasks, benchRoot, isDryRun, isLive, modelPreset, baseUrl, timeoutMs, token, repeat, outputPath } = options;
  const startedAt = new Date().toISOString();
  const trials: SweTaskEvalResult[][] = [];
  for (let trial = 1; trial <= repeat; trial++) {
    const results: SweTaskEvalResult[] = [];
    const trialRoot = repeat === 1 ? benchRoot : path.join(benchRoot, `trial-${trial}`);
    console.log(`Trial ${trial}/${repeat}`);
    for (const task of tasks) {
      results.push(await runSweBenchTask(task, { benchRoot: trialRoot, isDryRun, isLive, modelPreset, baseUrl, timeoutMs, token }));
    }
    trials.push(results);
    if (!reportSweBench(results, isLive, modelPreset)) process.exitCode = 1;
    if (outputPath) {
      fs.writeFileSync(outputPath, JSON.stringify({
        mode: isLive ? "live" : "dry-run",
        modelPreset: isLive ? modelPreset : null,
        startedAt: startedAt,
        completedTrials: trials.length,
        trials,
      }, null, 2) + "\n", "utf8");
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes("--dry-run") || !args.includes("--live");
  const isLive = args.includes("--live");
  const keepTmp = args.includes("--keep");
  const { repeat, outputPath } = parseRunOptions(args);
  const onlyArg = args.find((a) => a.startsWith("--only="))?.slice("--only=".length);
  const onlyIds = onlyArg
    ? new Set(onlyArg.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean))
    : null;
  const modelPreset =
    args.find((a) => a.startsWith("--model="))?.slice("--model=".length) ||
    "antigravity::gemini-4-hydrogen-high";
  const baseUrl =
    args.find((a) => a.startsWith("--url="))?.slice("--url=".length) || "http://127.0.0.1:3000";
  const timeoutMs = Number(
    args.find((a) => a.startsWith("--timeout-ms="))?.slice("--timeout-ms=".length) || 300_000
  );

  const allTasks = buildMiniSweBenchTasks();
  const tasks = onlyIds
    ? allTasks.filter((t) =>
      Array.from(onlyIds).some((needle) => t.id.toLowerCase().includes(needle))
    )
    : allTasks;

  if (tasks.length === 0) {
    console.error("No SWE-bench tasks matched filter.");
    process.exit(1);
  }

  const benchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-swebench-"));
  console.log(
    `\n=== Bitter AI — Local Mini SWE-bench (${isLive ? "LIVE" : "DRY-RUN"}) ===\n` +
    `Tasks: ${tasks.length} | Workspace: ${benchRoot}` +
    (isLive ? ` | Model: ${modelPreset} | Target: ${baseUrl}` : "") +
    "\n"
  );

  let token = "";
  if (isLive) {
    token = readLocalAuthToken();
  }

  try {
    await runTrials({ tasks, benchRoot, isDryRun, isLive, modelPreset, baseUrl, timeoutMs, token, repeat, outputPath });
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
