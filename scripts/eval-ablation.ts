/**
 * Bitter AI — Paired Feature Ablation Report CLI (Stage 05)
 *
 * Modes:
 *   npm run eval:ablation -- --demo-local [--output=ablation.json] [--report-md=ablation.md]
 *   npm run eval:ablation -- --input=pairs.json [--mode=simulated|live] [--output=ablation.json] [--report-md=ablation.md]
 */

import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./eval/swebench-checkpoint";
import { sanitizeForReport } from "./eval/swebench-metrics";
import {
  evaluateAblationPairs,
  renderAblationReportMarkdown,
  STAGE05_FEATURES,
  type AblationPairInput,
} from "./eval/ablation";
import type { EvalRunMode, SweTaskEvalResult } from "./eval/swebench-types";

function getFlag(args: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return args.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

function makeDemoResult(id: string, category: string, passed: boolean, tokens: number, cost: number): SweTaskEvalResult {
  return {
    id,
    category,
    passed,
    preFixFailed: true,
    cheatedTestEdit: false,
    durationMs: 1000,
    testOutputSnippet: "",
    toolsCalled: 2,
    toolErrors: 0,
    step2ToolsUsed: [],
    hashAnchoredEdits: 0,
    failovers: 0,
    filesChanged: 1,
    linesAdded: 2,
    linesDeleted: 1,
    repoRulesLearned: 0,
    modelUsed: "simulated::local-demo",
    modelRequested: "simulated::local-demo",
    fallbackUsed: false,
    tokens: { inputTokens: tokens, outputTokens: 0, cachedTokens: null, cacheIncludedInInput: null, totalTokens: tokens },
    cost: { amount: cost, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "demo" },
  };
}

function buildDemoPairs(): AblationPairInput[] {
  const pairs: AblationPairInput[] = [];
  for (const { key } of STAGE05_FEATURES) {
    const taskId = `DEMO-${key.toUpperCase()}-01`;
    const armBase = {
      order: "AB" as const,
      modelRequested: "simulated::local-demo",
      evaluatorHash: "demo-eval-v1",
      promptHash: "demo-prompt-v1",
      budgetUsd: 1,
    };
    pairs.push({
      feature: key,
      taskId,
      category: "Bug fixing",
      off: { ...armBase, requestedEnabled: false, effectiveEnabled: false, result: makeDemoResult(taskId, "Bug fixing", false, 500, 0.05) },
      on: { ...armBase, requestedEnabled: true, effectiveEnabled: true, result: makeDemoResult(taskId, "Bug fixing", true, 550, 0.06) },
    });
  }
  return pairs;
}

function loadPairsInput(inputPath: string): { pairs: AblationPairInput[]; mode?: EvalRunMode } {
  const raw = JSON.parse(fs.readFileSync(inputPath, "utf8")) as unknown;
  if (Array.isArray(raw)) return { pairs: raw as AblationPairInput[] };
  if (raw && typeof raw === "object" && Array.isArray((raw as { pairs?: unknown }).pairs)) {
    const obj = raw as { pairs: AblationPairInput[]; mode?: EvalRunMode };
    return { pairs: obj.pairs, mode: obj.mode };
  }
  throw new Error("Input JSON must be an array of pairs or an object containing { pairs: [...] }.");
}

function main() {
  const args = process.argv.slice(2);
  const demoLocal = args.includes("--demo-local");
  const inputPath = getFlag(args, "input");
  const outputPath = getFlag(args, "output");
  const reportMdPath = getFlag(args, "report-md");
  const modeArg = getFlag(args, "mode") as EvalRunMode | undefined;

  if (!demoLocal && !inputPath) {
    throw new Error("Specify --demo-local or --input=<pairs.json>.");
  }

  let pairs: AblationPairInput[];
  let mode: EvalRunMode;
  if (demoLocal) {
    pairs = buildDemoPairs();
    mode = "simulated";
  } else {
    const loaded = loadPairsInput(inputPath!);
    pairs = loaded.pairs;
    mode = modeArg ?? loaded.mode ?? "simulated";
  }

  if (mode !== "dry-run" && mode !== "simulated" && mode !== "live") {
    throw new Error(`Invalid --mode value: ${String(mode)}.`);
  }

  const report = sanitizeForReport(evaluateAblationPairs(pairs, mode));
  const markdown = renderAblationReportMarkdown(report);
  console.log(markdown);
  if (outputPath) writeFileAtomic(outputPath, `${JSON.stringify(report, null, 2)}\n`);
  if (reportMdPath) writeFileAtomic(reportMdPath, markdown);
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase().endsWith("eval-ablation.ts");
if (isDirectEntry) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
