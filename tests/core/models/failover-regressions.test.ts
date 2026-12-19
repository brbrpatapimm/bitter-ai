import { test } from "vitest";
import * as cloudProviders from "@/lib/cloud-providers";
import * as modelFailover from "@/lib/model-failover";
import * as models from "@/lib/models";
import * as skillsStore from "@/lib/skills-store";
import assert from "node:assert/strict";

test("fast-failover-gateways-and-retest-fixes: no fast preset, roleplay block, skill whole-word guard, 10 gateways & hedged failover", () => {
  // 1) `fast` preset removed + backward compatibility
  assert.equal("fast" in models.MODEL_PRESETS, false);
  assert.deepEqual(Object.keys(models.MODEL_PRESETS).sort(), ["balanced", "smartest"]);
  assert.deepEqual(models.parseModelSelection("fast"), {
    preset: "balanced",
    customModel: null,
  });

  // 2) Non-agent / roleplay model rejection (KoboldCPP / Stheno / guard)
  assert.equal(
    models.isNonAgentOrLowQualityModel("koboldcpp/L3-8B-Stheno-v3.2-Q5_K_M"),
    true
  );
  assert.equal(models.isNonAgentOrLowQualityModel("Qwen3Guard"), true);
  assert.equal(models.isNonAgentOrLowQualityModel("qwen3.5-397b"), false);
  assert.equal(models.isNonAgentOrLowQualityModel("deepseek::deepseek-v4-pro"), false);

  // 3) External skill false-trigger guard (Retest 2 auth & Retest 3 run_verification)
  const externalAndBuiltinSkills: import("@/lib/skills-store").InstalledSkill[] = [
    {
      id: "ext:auth",
      slug: "auth",
      name: "auth",
      description: "Authentication Clerk Better Auth sign-in flows",
      sourceKind: "external",
      sourceLabel: "Plugin: vercel-plugin",
      filePath: "C:\\fake\\auth\\SKILL.md",
      enabled: true,
      removable: false,
      content: "Auth guide",
    },
    {
      id: "ext:verification",
      slug: "verification",
      name: "verification",
      description: "Full-story verification browser API",
      sourceKind: "external",
      sourceLabel: "Plugin: vercel-plugin",
      filePath: "C:\\fake\\verification\\SKILL.md",
      enabled: true,
      removable: false,
      content: "Verification guide",
    },
    {
      id: "ext:auth0",
      slug: "auth0",
      name: "auth0",
      description: "Auth0 tenant setup login flow",
      sourceKind: "external",
      sourceLabel: "Plugin: auth0",
      filePath: "C:\\fake\\auth0\\SKILL.md",
      enabled: true,
      removable: false,
      content: "Auth0 guide",
    },
  ];
  const retest2SkillMatches = skillsStore.matchAutoTriggeredSkills(
    "/plan Rancang fitur export percakapan: validasi keamanan (auth & sanitasi nama file)",
    externalAndBuiltinSkills
  );
  assert.equal(
    retest2SkillMatches.some((s) => s.slug === "auth"),
    false,
    "Generic auth plugin must not hijack export planning prompt"
  );

  const retest3SkillMatches = skillsStore.matchAutoTriggeredSkills(
    "Preset verifier: jalankan `run_verification` secara read-only dan laporkan status exact typecheck/lint/test.",
    externalAndBuiltinSkills
  );
  assert.equal(
    retest3SkillMatches.some((s) => s.slug === "verification"),
    false,
    "`run_verification` must not false-trigger vercel-plugin verification skill"
  );

  const explicitAuth0Matches = skillsStore.matchAutoTriggeredSkills(
    "Tolong setup auth0 login flow di Next.js",
    externalAndBuiltinSkills
  );
  assert.equal(
    explicitAuth0Matches.some((s) => s.slug === "auth0"),
    true
  );

  // 4) Verified Free/Local Routers + Legacy Cloud Gateways catalog
  const catalogIds = cloudProviders.CLOUD_PROVIDER_CATALOG.map((p) => p.id);
  for (const expectedId of [
    "9router",
    "ollama",
    "lmstudio",
    "openrouter",
    "groq",
    "gemini",
    "nvidia",
    "mistral",
    "cloudflare",
  ] as const) {
    assert.ok(catalogIds.includes(expectedId), `Missing gateway ${expectedId}`);
  }
  assert.equal((catalogIds as readonly string[]).includes("github"), false);
  assert.equal((catalogIds as readonly string[]).includes("huggingface"), false);

  assert.deepEqual(cloudProviders.parseNamespacedModelId("deepseek::deepseek-v4-pro"), {
    providerId: "deepseek",
    rawModelId: "deepseek-v4-pro",
  });
  assert.deepEqual(cloudProviders.parseNamespacedModelId("zai::glm-5.3"), {
    providerId: "zai",
    rawModelId: "glm-5.3",
  });
  assert.deepEqual(cloudProviders.parseNamespacedModelId("mimo::mimo-v2.6-pro"), {
    providerId: "mimo",
    rawModelId: "mimo-v2.6-pro",
  });
  assert.deepEqual(cloudProviders.parseNamespacedModelId("minimax::MiniMax-M3"), {
    providerId: "minimax",
    rawModelId: "MiniMax-M3",
  });
  assert.equal(models.stripProviderNamespace("zai::glm-5.3"), "glm-5.3");

  const gatewaySmartChain = models.resolveModelChain("smartest", [
    { id: "Llama-3.2-3B-Instruct", name: "Llama 3.2 3B", available: true, executionStatus: "ready", supportsTools: true, providerId: "freellmapi" },
    { id: "deepseek::deepseek-v4-pro", name: "DeepSeek V4 Pro", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, providerId: "deepseek" },
    { id: "zai::glm-5.3", name: "GLM 5.3", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, providerId: "zai" },
    { id: "mimo::mimo-v2.6-pro", name: "MiMo v2.6 Pro", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, providerId: "mimo" },
    { id: "minimax::MiniMax-M3", name: "MiniMax M3", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, providerId: "minimax" },
  ]);
  const tinyIdx = gatewaySmartChain.indexOf("Llama-3.2-3B-Instruct");
  assert.ok(tinyIdx > 0);
  for (const gwId of [
    "deepseek::deepseek-v4-pro",
    "zai::glm-5.3",
    "mimo::mimo-v2.6-pro",
    "minimax::MiniMax-M3",
  ]) {
    const idx = gatewaySmartChain.indexOf(gwId);
    assert.ok(idx >= 0 && idx < tinyIdx, `${gwId} must outrank 3B fallback`);
  }

  // 5) Fast Failover helpers & partial progress persistence
  assert.equal(modelFailover.getFirstTokenTimeoutMs(0, true), 11_000);
  assert.equal(modelFailover.getFirstTokenTimeoutMs(1, true), 7_500);
  assert.equal(modelFailover.getFirstTokenTimeoutMs(2, true), 6_000);
  assert.equal(modelFailover.getFirstTokenTimeoutMs(0, false), 8_000);
  assert.equal(modelFailover.getFirstTokenTimeoutMs(1, false), 6_000);

  const prioritized = modelFailover.prioritizeFailoverCandidates(
    ["m1", "m2", "m3", "m2"],
    {
      stickyModel: "m3",
      isOnCooldown: (id) => id === "m1",
    }
  );
  assert.deepEqual(prioritized, ["m3", "m2", "m1"]);

  assert.equal(
    modelFailover.shouldLaunchHedgedBackup({
      attemptIndex: 0,
      hasNextCandidate: true,
      nextOnCooldown: false,
      hasReceivedFirstChunk: false,
    }),
    true
  );
  assert.equal(
    modelFailover.shouldLaunchHedgedBackup({
      attemptIndex: 1,
      hasNextCandidate: true,
      nextOnCooldown: false,
      hasReceivedFirstChunk: false,
    }),
    false
  );

  const partialWithText = modelFailover.buildPartialAssistantContent(
    "Step 1 completed.",
    [{ kind: "read_file", name: "read_file", path: "lib/models.ts", status: "done" }],
    "Rate limit reached"
  );
  assert.ok(partialWithText.includes("Step 1 completed."));
  assert.ok(partialWithText.includes("1 step(s) completed"));
  assert.ok(partialWithText.includes("Rate limit reached"));

  const partialToolsOnly = modelFailover.buildPartialAssistantContent(
    "",
    [{ kind: "edit_file", name: "edit_file", path: "app/api/chat/route.ts", status: "done" }],
    "Gateway timeout"
  );
  assert.ok(partialToolsOnly.includes("edit_file"));
  assert.ok(partialToolsOnly.includes("app/api/chat/route.ts"));
  assert.equal(modelFailover.buildPartialAssistantContent("", [], "err"), "");

  // Metadata-only items (`skills_used`, `plan`, etc.) must NOT count as substantive progress
  assert.equal(
    modelFailover.hasSubstantiveProgress("", [
      { kind: "skills_used" },
      { kind: "plan" },
    ]),
    false
  );
  assert.equal(
    modelFailover.hasSubstantiveProgress("", [
      { kind: "skills_used" },
      { kind: "write_file", name: "write_file" },
    ]),
    true
  );
  assert.equal(
    modelFailover.buildPartialAssistantContent(
      "",
      [{ kind: "skills_used", name: "skills_used" }],
      "Rate limit"
    ),
    ""
  );
});
