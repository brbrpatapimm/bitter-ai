/**
 * Bitter AI — Automated Training & Benchmark Arena (`npm run eval:arena`)
 *
 * Continuously grades Bitter AI's routing, guardrails, ACP bridge, SQLite FTS5 memory,
 * closed-loop self-learning/skill distillation, and Boss 1-10 hardening across 24+ cases.
 * Pass `--live` to also benchmark live keyless web search endpoints.
 *
 * Persists trend history to `~/.bitter-ai/arena/history.jsonl` and actionable failure
 * diagnostics to `~/.bitter-ai/arena/last-failures.json` for automated self-optimization loops.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeMemoryIndexDb } from "@/lib/memory-index";
import { buildArenaCases } from "./eval/arena-cases";
import { reportArena } from "./eval/arena-reporter";
import { runArenaCases } from "./eval/arena-runner";

const isLiveMode = process.argv.includes("--live");

async function main() {
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-arena-"));
  const tmpSkillsDir = path.join(tmpDataDir, "skills");
  fs.mkdirSync(tmpSkillsDir, { recursive: true });

  try {
    const cases = buildArenaCases({ tmpDataDir, tmpSkillsDir }, isLiveMode);
    console.log(`\n=== Bitter AI — Automated Training & Benchmark Arena (${isLiveMode ? "LIVE + DETERMINISTIC" : "DETERMINISTIC"}) ===\n`);
    if (!reportArena(await runArenaCases(cases), isLiveMode)) process.exitCode = 1;
  } finally {
    closeMemoryIndexDb(tmpDataDir);
    try {
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    } catch {
      // Ignore temp cleanup
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
