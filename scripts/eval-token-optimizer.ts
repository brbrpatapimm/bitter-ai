import assert from "node:assert/strict";
import {
  buildUnifiedStaticToolCatalog,
  classifyToolProfile,
  measureToolCatalogChars,
  pruneToolsForProfile,
  selectToolCatalogStrategy,
  type AgentToolProfile,
  type ToolProfileInput,
} from "../lib/token-optimizer";
import { buildAgentTools } from "../lib/chat/tool-definitions";
import { getJsonReportPath, writeStandardEvalReport } from "./eval/eval-metrics";

interface ProfileCase {
  id: string;
  label: string;
  input: Partial<ToolProfileInput> & { message: string };
  expected: AgentToolProfile;
}

const CODING_CTX =
  "Sudah saya perbaiki bug TypeScript di components/app/workspace-shell.tsx dan menjalankan npx tsc --noEmit (0 errors).";
const CASUAL_CTX =
  "Tentu! DNS adalah sistem penamaan domain yang menerjemahkan nama situs menjadi alamat IP.";
const DESKTOP_CTX =
  "Brave sudah dibuka dan tab YouTube aktif di layar monitor utama.";

const BASE: Omit<ToolProfileInput, "message"> = {
  recentContext: "",
  isDesktopControlTurn: false,
  isActiveDesktopContext: false,
  isPlanMode: false,
  isDeepCoding: false,
  autoDeepResearch: false,
  hasAttachments: false,
  hasImageAttachments: false,
  hasDirectSkill: false,
  hasRelevantMcp: true, // Realistic desktop default: MCP servers connected!
};

const REAL_WORLD_CASES: ProfileCase[] = [
  // --- CASUAL (must NOT leak into coding even when MCP servers are enabled or after coding thread!) ---
  { id: "CAS-01", label: "Greeting polos + MCP aktif", input: { message: "halo" }, expected: "casual" },
  { id: "CAS-02", label: "'apa itu DNS?' setelah thread coding (no context leak!)", input: { message: "apa itu DNS?", recentContext: CODING_CTX }, expected: "casual" },
  { id: "CAS-03", label: "'what is OAuth?' setelah thread coding", input: { message: "what is OAuth?", recentContext: CODING_CTX }, expected: "casual" },
  { id: "CAS-04", label: "'bikin puisi' creative writing (not coding!)", input: { message: "bikin puisi tentang hujan sore" }, expected: "casual" },
  { id: "CAS-05", label: "'buatkan pantun' creative writing", input: { message: "buatkan pantun lucu buat teman" }, expected: "casual" },
  { id: "CAS-06", label: "General concept comparison", input: { message: "jelaskan bedanya TCP dan UDP secara singkat" }, expected: "casual" },
  { id: "CAS-07", label: "Short follow-up 'oke lanjut' after casual chat", input: { message: "oke lanjut", recentContext: CASUAL_CTX }, expected: "casual" },
  { id: "CAS-08", label: "Math/logic question", input: { message: "kalau 15% dari 240.000 berapa ya?" }, expected: "casual" },

  // --- CODING ---
  { id: "COD-01", label: "'fix the type error'", input: { message: "fix the type error" }, expected: "coding" },
  { id: "COD-02", label: "Specific file path edit", input: { message: "perbaiki bug di app/api/chat/route.ts" }, expected: "coding" },
  { id: "COD-03", label: "'oke lanjut' after coding thread inherits coding", input: { message: "oke lanjut", recentContext: CODING_CTX }, expected: "coding" },
  { id: "COD-04", label: "Short 'perbaiki itu' after coding thread", input: { message: "perbaiki itu", recentContext: CODING_CTX }, expected: "coding" },
  { id: "COD-05", label: "Run git/test workflow", input: { message: "jalankan npm test lalu git diff" }, expected: "coding" },
  { id: "COD-06", label: "UI/component design request", input: { message: "buatkan komponen tombol login dengan tailwind" }, expected: "coding" },
  { id: "COD-07", label: "Plan mode active", input: { message: "tampilkan rencana", isPlanMode: true }, expected: "coding" },
  { id: "COD-08", label: "Direct skill invocation", input: { message: "/security-audit", hasDirectSkill: true }, expected: "coding" },
  { id: "COD-09", label: "Non-image file attachment", input: { message: "tolong cek lampiran ini", hasAttachments: true, hasImageAttachments: false }, expected: "coding" },
  { id: "COD-10", label: "MCP intent explicit", input: { message: "cek mcp minecraft apakah berjalan normal" }, expected: "coding" },

  // --- RESEARCH ---
  { id: "RES-01", label: "Live news search", input: { message: "cari berita terbaru tentang harga emas hari ini" }, expected: "research" },
  { id: "RES-02", label: "URL scraping / reading", input: { message: "rangkum isi artikel https://nextjs.org/blog" }, expected: "research" },
  { id: "RES-03", label: "Image attachment reverse/visual lookup", input: { message: "cari foto yang mirip dengan ini", hasAttachments: true, hasImageAttachments: true }, expected: "research" },
  { id: "RES-04", label: "Comparison / latest info", input: { message: "bandingkan harga RTX 5070 vs RX 9070 terbaru" }, expected: "research" },
  { id: "RES-05", label: "Auto deep research flag", input: { message: "riset mendalam tren agentic AI 2026", autoDeepResearch: true }, expected: "research" },

  // --- DESKTOP ---
  { id: "DSK-01", label: "Open desktop app", input: { message: "buka brave lalu buka youtube" }, expected: "desktop" },
  { id: "DSK-02", label: "Close tray app", input: { message: "tutup discord" }, expected: "desktop" },
  { id: "DSK-03", label: "'oke lanjut' after desktop session", input: { message: "oke lanjut", recentContext: DESKTOP_CTX }, expected: "desktop" },

  // --- FULL (Mixed Coding + Desktop) ---
  { id: "FUL-01", label: "Browser + CSS bugfix", input: { message: "buka brave cek localhost:3000 lalu fix bug css di globals.css" }, expected: "full" },
  { id: "FUL-02", label: "Roblox + MCP rspy", input: { message: "buka roblox lalu pakai rspy dari mcp" }, expected: "full" },
];

function main() {
  console.log(`=== Bitter AI — Token Optimizer Real-World Profile Suite (${REAL_WORLD_CASES.length} cases) ===`);
  let passed = 0;
  const counts: Record<AgentToolProfile, number> = {
    casual: 0,
    research: 0,
    desktop: 0,
    coding: 0,
    full: 0,
  };

  for (const tc of REAL_WORLD_CASES) {
    const actual = classifyToolProfile({ ...BASE, ...tc.input });
    counts[actual]++;
    assert.equal(
      actual,
      tc.expected,
      `[${tc.id}] "${tc.input.message}" (${tc.label}): expected "${tc.expected}", got "${actual}"`
    );
    passed++;
    console.log(`PASS [${tc.id}] -> ${actual.padEnd(8)} | ${tc.label}`);
  }

  // Hybrid KV-cache vs Stateless strategy checks
  assert.equal(selectToolCatalogStrategy("antigravity::gemini-4-neon-high"), "static-kv-cache");
  assert.equal(selectToolCatalogStrategy("anthropic::claude-sonnet-4-5"), "static-kv-cache");
  assert.equal(selectToolCatalogStrategy("openai::gpt-5"), "static-kv-cache");
  assert.equal(selectToolCatalogStrategy("openrouter::nvidia/nemotron-3-ultra:free"), "pruned-stateless");
  assert.equal(selectToolCatalogStrategy("groq::llama-3.3-70b-versatile"), "pruned-stateless");
  assert.equal(selectToolCatalogStrategy("ollama::qwen2.5-coder:14b"), "pruned-stateless");
  console.log("PASS [HYB-01] Hybrid strategy routes KV-cached/ACP -> static-kv-cache and stateless/free-pool -> pruned-stateless");

  // Measure real schema savings on full local Bitter AI toolset
  const rawLocalTools = buildAgentTools(true, process.cwd(), true, [], "auto", true, true);
  const fullStatic = buildUnifiedStaticToolCatalog(rawLocalTools);
  const fullChars = measureToolCatalogChars(fullStatic);

  const startedAt = Date.now();
  let totalProfileChars = 0;
  console.log("\n--- Real Schema Size by Profile (Stateless Pruning) ---");
  const profiles: AgentToolProfile[] = ["casual", "desktop", "research", "coding", "full"];
  for (const p of profiles) {
    const pruned = pruneToolsForProfile(fullStatic, p);
    const chars = measureToolCatalogChars(pruned);
    totalProfileChars += chars;
    const savedPct = fullChars > 0 ? ((fullChars - chars) / fullChars) * 100 : 0;
    console.log(
      `  ${p.padEnd(9)} | tools: ${String(pruned.length).padStart(2)}/${fullStatic.length} | chars: ${String(chars).padStart(6)} | saved: ${savedPct.toFixed(1)}%`
    );
    if (p === "casual") {
      assert.ok(savedPct >= 65, `Expected casual profile to save >=65% schema chars, got ${savedPct.toFixed(1)}%`);
    }
    if (p === "research") {
      assert.ok(savedPct >= 45, `Expected research profile to save >=45% schema chars, got ${savedPct.toFixed(1)}%`);
    }
    if (p === "desktop") {
      assert.ok(savedPct >= 55, `Expected desktop profile to save >=55% schema chars, got ${savedPct.toFixed(1)}%`);
    }
  }

  const avgTokensIn = Math.round(totalProfileChars / profiles.length / 4);
  const jsonOut = getJsonReportPath(process.argv.slice(2));
  if (jsonOut) {
    writeStandardEvalReport(jsonOut, {
      suite: "optimizer",
      generatedAt: new Date().toISOString(),
      passed,
      total: REAL_WORLD_CASES.length,
      metrics: {
        pass_rate: Number((passed / REAL_WORLD_CASES.length).toFixed(4)),
        avg_tokens_in: avgTokensIn,
        avg_tokens_out: 0,
        cache_hit_ratio: 1,
        avg_tool_calls: 0,
        avg_latency_ms: Date.now() - startedAt,
        false_loop_breaks: 0,
      },
    });
  }

  console.log(`\nALL ${passed}/${REAL_WORLD_CASES.length} REAL-WORLD TOKEN OPTIMIZER CASES PASSED.`);
}

main();
