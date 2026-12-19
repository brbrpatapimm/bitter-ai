import { test } from "vitest";
import assert from "node:assert/strict";

test("vane-search-engine: mode/source classifier, long-prompt distillation, RRF fusion, vendor skill guard & follow-ups", async () => {
  const vane = await import("@/lib/vane-search");
  const dr = await import("@/lib/deep-research");
  const wt = await import("@/lib/web-tools");
  const skills = await import("@/lib/skills-store");

  assert.equal(vane.isVaneSearchPrompt("/search Tauri v2 vs Electron"), true);
  assert.equal(vane.isVaneSearchPrompt("fix bug di route.ts"), false);

  const acadCls = vane.classifyVaneQuery("/search --speed --academic transformer attention paper");
  assert.equal(acadCls.mode, "speed");
  assert.deepEqual(acadCls.sources, ["academic"]);
  assert.equal(acadCls.cleanQuery, "transformer attention paper");
  assert.equal(acadCls.language, "en");

  const idCls = vane.classifyVaneQuery("/research bandingkan PostgreSQL vs Supabase terbaru 2026");
  assert.equal(idCls.mode, "quality");
  assert.ok(idCls.sources.includes("web"));
  assert.ok(idCls.sources.includes("code") || idCls.sources.includes("news"));
  assert.equal(idCls.language, "id");

  // Long 500+ char multi-way comparison distillation (must NEVER slice mid-word or exceed 95 chars)
  const nightmarePrompt =
    "/research Bandingkan secara mendalam arsitektur LLM inference engine lokal di 2026: llama.cpp vs vLLM vs SGLang vs Ollama untuk deployment single-GPU consumer (RTX 4090 / 5090 24GB-32GB VRAM). Sertakan data benchmark kuantitatif (tokens/sec, TTFT, throughput concurrent users, KV-cache memory overhead), temuan dari paper ilmiah terbaru (PagedAttention, RadixAttention, speculative decoding).";
  const entities = dr.extractComparisonEntities(nightmarePrompt);
  assert.deepEqual(entities, ["llama.cpp", "vLLM", "SGLang", "Ollama"]);
  const angles = dr.buildResearchAngles(nightmarePrompt);
  assert.ok(angles.length >= 4 && angles.length <= 5, "Must generate 4-5 concise sub-queries");
  for (const q of angles) {
    assert.ok(q.length <= 95, `Distilled query too long (${q.length}): ${q}`);
    assert.ok(!q.includes("Bandingkan secara mendalam"), "Must strip Indonesian prompt fluff");
  }

  // Vendor plugin skill guard: "KV-cache" + "deployment" must NOT trigger vercel-plugin skills
  const falseVercel = skills.matchAutoTriggeredSkills(nightmarePrompt, [
    {
      id: "ext_vercel_test",
      slug: "access-protected-vercel-deployment",
      name: "Access Protected Vercel Deployment",
      description: "Access protected Vercel deployments",
      enabled: true,
      removable: false,
      sourceKind: "external",
      sourceLabel: "Plugin: vercel-plugin",
      content: "",
      filePath: "",
    },
  ]);
  assert.equal(falseVercel.length, 0, "Vercel plugin skill must not trigger on GPU LLM deployment/KV-cache prompt");

  const followUpsId = vane.buildVaneFollowUpQuestions(nightmarePrompt, idCls.sources, "id");
  assert.equal(followUpsId.length, 3);
  assert.ok(!followUpsId[0].includes(":?"), "Follow-up question must strip trailing punctuation cleanly");

  // RRF cross-engine consensus boost & canonical URL dedup
  assert.equal(
    wt.canonicalizeSearchUrl("https://www.github.com/tauri-apps/tauri/?utm_source=test#readme"),
    "https://github.com/tauri-apps/tauri"
  );
  const fused = wt.fuseVaneSearchResults(
    [
      [
        { title: "Only Engine A #1", url: "https://example.com/only-a", snippet: "short", source: "ddg" },
        { title: "Consensus Doc", url: "https://docs.rs/tauri/?utm_source=ddg", snippet: "short", source: "ddg" },
      ],
      [
        { title: "Only Engine B #1", url: "https://example.com/only-b", snippet: "short", source: "github" },
        {
          title: "Consensus Doc",
          url: "https://docs.rs/tauri",
          snippet: "Much richer snippet from engine B for the same canonical URL.",
          source: "searxng:google",
        },
      ],
    ],
    5
  );
  assert.equal(wt.canonicalizeSearchUrl(fused[0].url), "https://docs.rs/tauri", "Cross-engine consensus URL must rank #1 via RRF");
  assert.ok(fused[0].snippet.includes("Much richer snippet"), "RRF must keep richest snippet across duplicate engines");
  assert.equal(fused.length, 3, "Duplicate canonical URLs must be merged");
});
