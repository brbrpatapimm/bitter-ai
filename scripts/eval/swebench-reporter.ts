import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import type { SweTaskEvalResult } from "./swebench-types";

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

export function reportSweBench(results: SweTaskEvalResult[], isLive: boolean, modelPreset: string): boolean {
  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const passPct = Math.round((passedCount / Math.max(1, totalCount)) * 100);

  if (isLive) {
    const durations = results.map((r) => r.durationMs);
    const totalTools = results.reduce((acc, r) => acc + r.toolsCalled, 0);
    const totalToolErrors = results.reduce((acc, r) => acc + r.toolErrors, 0);
    const totalFailovers = results.reduce((acc, r) => acc + r.failovers, 0);
    const toolErrorPct =
      totalTools > 0 ? Math.round((totalToolErrors / totalTools) * 1000) / 10 : 0;
    const medianDurationMs = median(durations);

    console.log("\n--- Mini SWE-bench Live Scorecard ---");
    console.log(`  Pass@1:          ${passedCount}/${totalCount} (${passPct}%)`);
    console.log(`  Median latency:  ${(medianDurationMs / 1000).toFixed(1)}s`);
    console.log(`  Total tools:     ${totalTools} (error rate: ${toolErrorPct}%)`);
    console.log(`  Failovers:       ${totalFailovers}`);
    console.log(
      `  Repo rules auto: ${results.filter((r) => r.repoRulesLearned > 0).length}/${totalCount} repos learned`
    );

    try {
      const arenaDir = path.join(getBitterDataDir(), "arena");
      fs.mkdirSync(arenaDir, { recursive: true });
      const record = {
        timestamp: new Date().toISOString(),
        modelPreset,
        passed: passedCount,
        total: totalCount,
        passPct,
        medianDurationMs,
        totalTools,
        totalToolErrors,
        toolErrorPct,
        totalFailovers,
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
          ...(r.error ? { error: r.error } : {}),
        })),
      };
      fs.appendFileSync(
        path.join(arenaDir, "swebench-history.jsonl"),
        `${JSON.stringify(record)}\n`,
        "utf8"
      );
    } catch {
      // Non-fatal history write
    }
  } else {
    console.log(`\nDRY-RUN FIXTURE CHECK: ${passedCount}/${totalCount} (${passPct}%) confirmed failing pre-fix.\n`);
  }
  return passedCount === totalCount;
}
