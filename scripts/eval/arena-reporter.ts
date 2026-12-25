import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { getJsonReportPath, writeStandardEvalReport } from "./eval-metrics";
import type { ArenaRunResult } from "./arena-types";

export function reportArena(
  { results, byPillar }: ArenaRunResult,
  isLiveMode: boolean,
  jsonReportPath?: string
) {
  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const passRate = totalCount > 0 ? Number((passedCount / totalCount).toFixed(4)) : 0;
  const scorePct = Math.round(passRate * 100);
  const avgLatencyMs =
    totalCount > 0
      ? Number((results.reduce((s, r) => s + (r.durationMs || 0), 0) / totalCount).toFixed(2))
      : 0;

  console.log("\n--- Arena Scorecard by Pillar ---");
  for (const [pillar, st] of byPillar.entries()) {
    const pct = Math.round((st.pass / Math.max(1, st.total)) * 100);
    console.log(`  ${pillar.padEnd(24)} ${st.pass}/${st.total} (${pct}%)`);
  }
  console.log(`\nOVERALL ARENA SCORE: ${passedCount}/${totalCount} (${scorePct}%)\n`);

  const jsonOut = jsonReportPath ?? getJsonReportPath(process.argv.slice(2));
  if (jsonOut) {
    writeStandardEvalReport(jsonOut, {
      suite: "arena",
      generatedAt: new Date().toISOString(),
      passed: passedCount,
      total: totalCount,
      metrics: {
        pass_rate: passRate,
        avg_tokens_in: 0,
        avg_tokens_out: 0,
        cache_hit_ratio: 0,
        avg_tool_calls: 0,
        avg_latency_ms: avgLatencyMs,
        false_loop_breaks: 0,
      },
    });
  }

  // Persist benchmark history & actionable failure diagnostics under ~/.bitter-ai/arena/
  try {
    const arenaDir = path.join(getBitterDataDir(), "arena");
    fs.mkdirSync(arenaDir, { recursive: true });
    const summary = {
      timestamp: new Date().toISOString(),
      mode: isLiveMode ? "live" : "deterministic",
      passed: passedCount,
      total: totalCount,
      scorePct,
      pillars: Object.fromEntries(byPillar.entries()),
    };
    fs.appendFileSync(path.join(arenaDir, "history.jsonl"), `${JSON.stringify(summary)}\n`, "utf8");

    const failures = results.filter((r) => !r.passed);
    fs.writeFileSync(
      path.join(arenaDir, "last-failures.json"),
      JSON.stringify({ timestamp: summary.timestamp, failureCount: failures.length, failures }, null, 2),
      "utf8"
    );
  } catch {
    // Non-fatal history write error
  }
  return passedCount === totalCount;
}
