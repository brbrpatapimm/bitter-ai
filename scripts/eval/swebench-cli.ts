import fs from "node:fs";
import { writeFileAtomic } from "./swebench-checkpoint";
import {
  compareEvalVersions,
  renderEvalComparisonMarkdown,
  sanitizeForReport,
} from "./swebench-metrics";
import type { EvalVersionReport } from "./swebench-types";

export function getFlagValue(args: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

export function parseNumberFlag(args: string[], name: string): number | null {
  const raw = getFlagValue(args, name);
  if (raw === undefined) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`--${name} must be a positive number.`);
  }
  return num;
}

export function parseRunOptions(args: string[]) {
  const repeatArg = getFlagValue(args, "repeat");
  const repeat = repeatArg === undefined ? 1 : Number(repeatArg);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) {
    throw new Error("--repeat must be an integer from 1 to 20.");
  }
  return {
    repeat,
    outputPath: getFlagValue(args, "output"),
    manifestOut: getFlagValue(args, "manifest-out"),
    reportMdPath: getFlagValue(args, "report-md"),
    compareArg: getFlagValue(args, "compare"),
    resume: args.includes("--resume"),
    runId: getFlagValue(args, "run-id"),
    pilotOnly: args.includes("--pilot"),
    allowLive: args.includes("--allow-live"),
    allowFallback: args.includes("--allow-fallback"),
    costBudgetUsd: parseNumberFlag(args, "max-cost-usd"),
    tokenBudget: parseNumberFlag(args, "max-tokens"),
  };
}

export function handleCompareMode(compareArg: string, reportMdPath?: string, outputPath?: string): void {
  const [basePath, candPath] = compareArg.split(",").map((s) => s.trim());
  if (!basePath || !candPath) {
    throw new Error("--compare requires two JSON paths: --compare=baseline.json,candidate.json");
  }
  const baseReport = JSON.parse(fs.readFileSync(basePath, "utf8")) as EvalVersionReport;
  const candReport = JSON.parse(fs.readFileSync(candPath, "utf8")) as EvalVersionReport;
  const comparison = sanitizeForReport(compareEvalVersions(baseReport, candReport));
  const markdown = renderEvalComparisonMarkdown(comparison);
  console.log(markdown);
  if (outputPath) writeFileAtomic(outputPath, `${JSON.stringify(comparison, null, 2)}\n`);
  if (reportMdPath) writeFileAtomic(reportMdPath, markdown);
  if (!comparison.comparable) process.exitCode = 1;
}
