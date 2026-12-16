import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildUnifiedStaticToolCatalog,
  classifyToolProfile,
  measureToolCatalogChars,
  pruneToolsForProfile,
  selectToolCatalogStrategy,
  type AgentToolProfile,
} from "../lib/token-optimizer";
import { buildAgentTools } from "../lib/chat/tool-definitions";

interface RawTraceLine {
  turnMode?: string;
  userPrompt?: string;
  modelPrimary?: string;
  modelUsed?: string;
  toolProfile?: AgentToolProfile;
  toolStrategy?: string;
  toolCount?: number;
  prunedFromCount?: number;
  toolSchemaChars?: number;
  toolSchemaCharsSaved?: number;
}

function main() {
  const tracesDir = path.join(os.homedir(), ".bitter-ai", "traces");
  if (!fs.existsSync(tracesDir)) {
    console.log(`No traces directory found at ${tracesDir}`);
    return;
  }

  const files = fs
    .readdirSync(tracesDir)
    .filter((f) => /^turns-.*\.jsonl$/i.test(f))
    .sort();

  const rawLocalTools = buildAgentTools(true, process.cwd(), true, [], "auto", true, true);
  const fullStatic = buildUnifiedStaticToolCatalog(rawLocalTools);
  const fullChars = measureToolCatalogChars(fullStatic);
  const charsByProfile: Record<AgentToolProfile, number> = {
    casual: measureToolCatalogChars(pruneToolsForProfile(fullStatic, "casual")),
    research: measureToolCatalogChars(pruneToolsForProfile(fullStatic, "research")),
    desktop: measureToolCatalogChars(pruneToolsForProfile(fullStatic, "desktop")),
    coding: measureToolCatalogChars(pruneToolsForProfile(fullStatic, "coding")),
    full: fullChars,
  };

  let total = 0;
  let liveLogged = 0;
  let totalLiveSavedChars = 0;
  let totalBacktestBaselineChars = 0;
  let totalBacktestPrunedChars = 0;

  const liveCounts: Record<AgentToolProfile, number> = {
    casual: 0,
    research: 0,
    desktop: 0,
    coding: 0,
    full: 0,
  };
  const backtestCounts: Record<AgentToolProfile, number> = {
    casual: 0,
    research: 0,
    desktop: 0,
    coding: 0,
    full: 0,
  };
  const strategyCounts: Record<string, number> = {};

  for (const file of files) {
    const lines = fs.readFileSync(path.join(tracesDir, file), "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      let rec: RawTraceLine;
      try {
        rec = JSON.parse(line) as RawTraceLine;
      } catch {
        continue;
      }
      total++;

      const strategy =
        rec.toolStrategy || selectToolCatalogStrategy(rec.modelPrimary || rec.modelUsed);
      strategyCounts[strategy] = (strategyCounts[strategy] || 0) + 1;

      if (rec.toolProfile && rec.toolProfile in liveCounts) {
        liveLogged++;
        liveCounts[rec.toolProfile]++;
        totalLiveSavedChars += rec.toolSchemaCharsSaved ?? 0;
      }

      const inferred = classifyToolProfile({
        message: rec.userPrompt || "",
        recentContext: "",
        isDesktopControlTurn: rec.turnMode === "desktop",
        isActiveDesktopContext: false,
        isPlanMode: false,
        isDeepCoding: rec.turnMode === "coding",
        autoDeepResearch: rec.turnMode === "research",
        hasAttachments: false,
        hasImageAttachments: false,
        hasDirectSkill: false,
        hasRelevantMcp: true,
      });
      backtestCounts[inferred]++;
      totalBacktestBaselineChars += fullChars;
      totalBacktestPrunedChars += charsByProfile[inferred];
    }
  }

  console.log(`=== Bitter AI — Production Tool Profile Distribution (${total} turns across ${files.length} files) ===`);
  console.log("\n1. Backtested Distribution (all historical prompts replayed through v0.11.2 classifier):");
  for (const p of ["casual", "coding", "research", "desktop", "full"] as AgentToolProfile[]) {
    const pct = total > 0 ? ((backtestCounts[p] / total) * 100).toFixed(1) : "0.0";
    const savePct = fullChars > 0 ? (((fullChars - charsByProfile[p]) / fullChars) * 100).toFixed(1) : "0.0";
    console.log(
      `   ${p.padEnd(9)}: ${String(backtestCounts[p]).padStart(4)} turns (${pct.padStart(5)}%) | schema saving when pruned: ${savePct}%`
    );
  }
  const weightedSavePct =
    totalBacktestBaselineChars > 0
      ? ((totalBacktestBaselineChars - totalBacktestPrunedChars) / totalBacktestBaselineChars) * 100
      : 0;
  console.log(`   -> Weighted average stateless schema saving across real history: ${weightedSavePct.toFixed(1)}%`);

  console.log("\n2. Provider Strategy Split:");
  for (const [k, v] of Object.entries(strategyCounts)) {
    const pct = total > 0 ? ((v / total) * 100).toFixed(1) : "0.0";
    console.log(`   ${k.padEnd(18)}: ${String(v).padStart(4)} turns (${pct.padStart(5)}%)`);
  }

  console.log(`\n3. Live Telemetry Logged (v0.11.2+ turns: ${liveLogged}):`);
  if (liveLogged > 0) {
    for (const p of ["casual", "coding", "research", "desktop", "full"] as AgentToolProfile[]) {
      const pct = ((liveCounts[p] / liveLogged) * 100).toFixed(1);
      console.log(`   ${p.padEnd(9)}: ${String(liveCounts[p]).padStart(4)} turns (${pct.padStart(5)}%)`);
    }
    console.log(`   Total live schema chars saved: ${totalLiveSavedChars.toLocaleString()} (~${Math.round(totalLiveSavedChars / 4).toLocaleString()} tokens)`);
  } else {
    console.log("   (New v0.11.2 turns will populate live telemetry automatically in turns-YYYY-MM-DD.jsonl)");
  }
}

main();
