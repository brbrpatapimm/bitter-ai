/**
 * Compares a candidate standardized eval report against docs/benchmarks/baseline.json.
 * Exits non-zero if pass_rate drops > 2 percentage points (0.02) or avg_tokens_in rises > 10%.
 *
 * Usage:
 *   npx tsx scripts/eval-compare.ts --baseline=docs/benchmarks/baseline.json --candidate=eval-report.json
 *   npx tsx scripts/eval-compare.ts --baseline=docs/benchmarks/baseline.json --suite=arena --candidate=arena.json
 */
import fs from "node:fs";
import path from "node:path";
import type { StandardizedEvalMetrics, StandardizedEvalReport } from "./eval/eval-metrics";

interface BaselineBundle {
  version: number;
  updatedAt: string;
  suites: Record<string, { metrics: StandardizedEvalMetrics; passed?: number; total?: number }>;
}

const MAX_PASS_RATE_DROP = 0.02;
const MAX_TOKENS_IN_RISE_RATIO = 0.10;

function readFlag(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.slice(2).find((a) => a.startsWith(prefix))?.slice(prefix.length).trim();
}

export function compareEvalMetrics(
  baseline: StandardizedEvalMetrics,
  candidate: StandardizedEvalMetrics
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const passDrop = baseline.pass_rate - candidate.pass_rate;
  if (passDrop > MAX_PASS_RATE_DROP) {
    reasons.push(
      `pass_rate regressed by ${(passDrop * 100).toFixed(2)}% (baseline ${(baseline.pass_rate * 100).toFixed(2)}%, candidate ${(candidate.pass_rate * 100).toFixed(2)}%, max drop 2.00%)`
    );
  }
  if (baseline.avg_tokens_in > 0) {
    const tokenRise = (candidate.avg_tokens_in - baseline.avg_tokens_in) / baseline.avg_tokens_in;
    if (tokenRise > MAX_TOKENS_IN_RISE_RATIO) {
      reasons.push(
        `avg_tokens_in increased by ${(tokenRise * 100).toFixed(2)}% (baseline ${baseline.avg_tokens_in}, candidate ${candidate.avg_tokens_in}, max rise 10.00%)`
      );
    }
  }
  return { ok: reasons.length === 0, reasons };
}

function main(): void {
  const baselinePath = path.resolve(readFlag("baseline") || "docs/benchmarks/baseline.json");
  const candidatePath = readFlag("candidate");
  if (!candidatePath) {
    console.error("Usage: npx tsx scripts/eval-compare.ts --baseline=<file> --candidate=<file> [--suite=<name>]");
    process.exit(2);
  }
  const resolvedCand = path.resolve(candidatePath);
  const rawBase = JSON.parse(fs.readFileSync(baselinePath, "utf8")) as BaselineBundle | StandardizedEvalReport;
  const candidate = JSON.parse(fs.readFileSync(resolvedCand, "utf8")) as StandardizedEvalReport;
  const suiteKey = readFlag("suite") || candidate.suite;

  const baseMetrics =
    "suites" in rawBase ? rawBase.suites[suiteKey]?.metrics : rawBase.metrics;
  if (!baseMetrics) {
    console.error(`No baseline metrics found for suite "${suiteKey}" in ${baselinePath}`);
    process.exit(2);
  }

  const verdict = compareEvalMetrics(baseMetrics, candidate.metrics);
  if (!verdict.ok) {
    console.error(`EVAL REGRESSION GATE FAILED [${suiteKey}]:`);
    for (const r of verdict.reasons) console.error(`  - ${r}`);
    process.exit(1);
  }
  console.log(
    `EVAL REGRESSION GATE PASSED [${suiteKey}]: pass_rate=${(candidate.metrics.pass_rate * 100).toFixed(1)}% (base ${(baseMetrics.pass_rate * 100).toFixed(1)}%), avg_tokens_in=${candidate.metrics.avg_tokens_in} (base ${baseMetrics.avg_tokens_in})`
  );
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]).toLowerCase().endsWith("eval-compare.ts");
if (isDirectEntry) {
  main();
}
