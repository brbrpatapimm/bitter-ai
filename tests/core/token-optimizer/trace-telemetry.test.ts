import { test } from "vitest";
import assert from "node:assert/strict";

test("60. v0.11.2 Token Optimizer Real-World Classification, Hybrid Strategy & Trace Telemetry", async () => {
  const tokOpt = (await import(
    "@/lib/token-optimizer"
  )) as typeof import("@/lib/token-optimizer");
  const turnState = (await import(
    "@/lib/chat/turn-state"
  )) as typeof import("@/lib/chat/turn-state");

  const base = {
    recentContext: "Sudah perbaiki bug di app/api/chat/route.ts dan npx tsc --noEmit lulus.",
    isDesktopControlTurn: false,
    isActiveDesktopContext: false,
    isPlanMode: false,
    isDeepCoding: false,
    autoDeepResearch: false,
    hasAttachments: false,
    hasImageAttachments: false,
    hasDirectSkill: false,
    hasRelevantMcp: true,
  };

  // Standalone definition & creative prompts must stay `casual` even with MCP enabled & coding history
  assert.equal(tokOpt.classifyToolProfile({ ...base, message: "apa itu DNS?" }), "casual");
  assert.equal(tokOpt.classifyToolProfile({ ...base, message: "bikin puisi" }), "casual");
  assert.equal(tokOpt.classifyToolProfile({ ...base, message: "fix the type error" }), "coding");
  assert.equal(tokOpt.classifyToolProfile({ ...base, message: "oke lanjut" }), "coding");
  assert.equal(
    tokOpt.classifyToolProfile({ ...base, recentContext: "DNS adalah sistem penamaan domain.", message: "oke lanjut" }),
    "casual"
  );

  // Hybrid KV-cache vs stateless pruning
  assert.equal(tokOpt.selectToolCatalogStrategy("antigravity::gemini-4-neon-high"), "static-kv-cache");
  assert.equal(tokOpt.selectToolCatalogStrategy("openrouter::qwen/qwen3-coder:free"), "pruned-stateless");

  // TurnTraceRecorder must serialize toolProfile & schema savings telemetry
  const rec = new turnState.TurnTraceRecorder({
    turnId: "t-opt",
    conversationId: "c-opt",
    workspaceScope: "ws",
    turnMode: "general",
    userPrompt: "apa itu DNS?",
    modelPrimary: "openrouter::test:free",
  });
  rec.toolProfile = "casual";
  rec.toolStrategy = "pruned-stateless";
  rec.toolCount = 7;
  rec.prunedFromCount = 34;
  rec.toolSchemaChars = 2400;
  rec.toolSchemaCharsSaved = 14000;
  const finalized = rec.finalize({ outcome: "success", assistantChars: 120 });
  assert.equal(finalized.toolProfile, "casual");
  assert.equal(finalized.toolStrategy, "pruned-stateless");
  assert.equal(finalized.toolSchemaCharsSaved, 14000);
});
