import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { computeEvalMetrics, NOT_AVAILABLE_LABEL, sanitizeForReport } from "./swebench-metrics";
import type { SweTaskEvalResult } from "./swebench-types";

export function reportSweBench(results: SweTaskEvalResult[], isLive: boolean, modelPreset: string): boolean {
  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const passPct = Math.round((passedCount / Math.max(1, totalCount)) * 100);
  const invalidCount = results.filter(
    (r) => Boolean(r.invalid) || r.failureKind === "environment" || r.failureKind === "dependency"
  ).length;

  if (isLive) {
    const metrics = computeEvalMetrics(results);
    const totalTools = results.reduce((acc, r) => acc + r.toolsCalled, 0);
    const totalToolErrors = results.reduce((acc, r) => acc + r.toolErrors, 0);
    const totalFailovers = results.reduce((acc, r) => acc + r.failovers, 0);
    const toolErrorPct =
      totalTools > 0 ? Math.round((totalToolErrors / totalTools) * 1000) / 10 : 0;

    console.log("\n--- Mini SWE-bench Live Scorecard ---");
    console.log(`  Pass@1:          ${metrics.taskSuccess.display} (${metrics.taskSuccess.numerator}/${metrics.taskSuccess.denominator})`);
    console.log(`  Invalid/Blocked: ${metrics.invalidAttempts} / ${metrics.blockedAttempts}`);
    console.log(`  Median / p95:    ${metrics.latency.medianMs !== null ? `${(metrics.latency.medianMs / 1000).toFixed(1)}s` : NOT_AVAILABLE_LABEL} / ${metrics.latency.p95Ms !== null ? `${(metrics.latency.p95Ms / 1000).toFixed(1)}s` : NOT_AVAILABLE_LABEL} (timeouts: ${metrics.latency.timeoutCount})`);
    console.log(`  Total tools:     ${totalTools} (error rate: ${toolErrorPct}%)`);
    console.log(`  Failovers:       ${totalFailovers} (fallback attempts: ${metrics.fallbackAttempts})`);
    console.log(`  Token eff.:      ${metrics.tokenEfficiency.display} (missing: ${metrics.totalTokensMissingCount})`);
    console.log(`  Cost/solution:   ${metrics.costPerSolution.value !== null ? `${metrics.costPerSolution.display} ${metrics.costCurrency ?? ""}` : NOT_AVAILABLE_LABEL} (missing: ${metrics.totalCostMissingCount})`);
    console.log(
      `  Repo rules auto: ${results.filter((r) => r.repoRulesLearned > 0).length}/${totalCount} repos learned`
    );

    try {
      const arenaDir = path.join(getBitterDataDir(), "arena");
      fs.mkdirSync(arenaDir, { recursive: true });
      const record = sanitizeForReport({
        timestamp: new Date().toISOString(),
        modelPreset,
        passed: passedCount,
        total: totalCount,
        invalid: invalidCount,
        passPct,
        medianDurationMs: metrics.latency.medianMs,
        p95DurationMs: metrics.latency.p95Ms,
        timeoutCount: metrics.latency.timeoutCount,
        totalTools,
        totalToolErrors,
        toolErrorPct,
        totalFailovers,
        totalTokensKnown: metrics.totalTokensKnown,
        totalCostKnown: metrics.totalCostKnown,
        costCurrency: metrics.costCurrency,
        tasks: results.map((r) => ({
          id: r.id,
          passed: r.passed,
          cheatedTestEdit: r.cheatedTestEdit,
          durationMs: r.durationMs,
          toolsCalled: r.toolsCalled,
          toolErrors: r.toolErrors,
          step2ToolsUsed: r.step2ToolsUsed,
          hashAnchoredEdits: r.hashAnchoredEdits,
          filesChanged: r.filesChanged,
          linesAdded: r.linesAdded,
          linesDeleted: r.linesDeleted,
          repoRulesLearned: r.repoRulesLearned,
          modelUsed: r.modelUsed,
          agentStatus: r.agentStatus ?? null,
          failureKind: r.failureKind ?? null,
          invalid: Boolean(r.invalid),
          tokens: r.tokens ?? null,
          cost: r.cost ?? null,
          ...(r.error ? { error: r.error } : {}),
        })),
      });
      fs.appendFileSync(
        path.join(arenaDir, "swebench-history.jsonl"),
        `${JSON.stringify(record)}\n`,
        "utf8"
      );
    } catch {
      // Non-fatal history write
    }
  } else {
    const suffix = invalidCount > 0 ? ` (${invalidCount} invalid environment/runtime)` : "";
    console.log(`\nDRY-RUN FIXTURE CHECK: ${passedCount}/${totalCount} (${passPct}%) confirmed failing pre-fix.${suffix}\n`);
  }
  return passedCount === totalCount && invalidCount === 0;
}
