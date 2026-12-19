import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import type { ArenaRunResult } from "./arena-types";

export function reportArena({ results, byPillar }: ArenaRunResult, isLiveMode: boolean) {
  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const scorePct = Math.round((passedCount / Math.max(1, totalCount)) * 100);

  console.log("\n--- Arena Scorecard by Pillar ---");
  for (const [pillar, st] of byPillar.entries()) {
    const pct = Math.round((st.pass / Math.max(1, st.total)) * 100);
    console.log(`  ${pillar.padEnd(24)} ${st.pass}/${st.total} (${pct}%)`);
  }
  console.log(`\nOVERALL ARENA SCORE: ${passedCount}/${totalCount} (${scorePct}%)\n`);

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
