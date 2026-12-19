import { test } from "vitest";
import * as cloudProviders from "@/lib/cloud-providers";
import * as codeIntel from "@/lib/code-intel";
import * as localFs from "@/lib/local-fs";
import * as models from "@/lib/models";
import * as skillsStore from "@/lib/skills-store";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("cloud-pool-and-tier-fixes: 7-gateway smartest ranking, masked pool config, numbered read/edit & clean skill triggers", () => {
  const tempPoolDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-pool-"));
  const tempEditDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-linenum-"));
  try {
    // Cloud provider CRUD + key masking
    assert.deepEqual(cloudProviders.parseNamespacedModelId("gemini::gemini-2.5-pro"), {
      providerId: "gemini",
      rawModelId: "gemini-2.5-pro",
    });
    assert.equal(
      cloudProviders.formatNamespacedModelId("groq", "llama-3.3-70b-versatile"),
      "groq::llama-3.3-70b-versatile"
    );

    const savedStatuses = cloudProviders.saveCloudProviderConfig(
      { id: "gemini", apiKey: "AIzaSyExampleSecret9876", enabled: true },
      tempPoolDir
    );
    const gem = savedStatuses.find((s) => s.id === "gemini")!;
    assert.equal(gem.enabled, true);
    assert.equal(gem.hasKey, true);
    assert.ok(gem.keyPreview.endsWith("9876"));
    assert.equal(JSON.stringify(savedStatuses).includes("AIzaSyExampleSecret9876"), false);

    const afterRemove = cloudProviders.removeCloudProviderConfig("gemini", tempPoolDir);
    assert.equal(afterRemove.find((s) => s.id === "gemini")?.hasKey, false);

    // Cross-gateway 7-provider ranking: >=7B strictly above <7B, zero premature truncation
    const sevenGatewayModels: import("@/lib/models").AvailableModel[] = [
      { id: "Llama-3.2-3B-Instruct", name: "Llama 3.2 3B", available: true, executionStatus: "ready", supportsTools: true, providerId: "freellmapi" },
      { id: "nemotron-3-ultra-550b", name: "Nemotron 3 Ultra 550B", available: true, executionStatus: "ready", supportsTools: true, contextWindow: 800000, providerId: "freellmapi" },
      { id: "qwen3.5-397b", name: "Qwen 3.5 397B", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, contextWindow: 209715, providerId: "freellmapi" },
      { id: "gpt-oss-120b", name: "GPT OSS 120B", available: true, executionStatus: "ready", supportsTools: true, providerId: "freellmapi" },
      { id: "qwen3.8-27b", name: "Qwen 3.8 27B", available: true, executionStatus: "ready", supportsTools: true, providerId: "freellmapi" },
      { id: "gemini::gemini-2.5-pro", name: "Gemini 2.5 Pro", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, contextWindow: 1000000, providerId: "gemini" },
      { id: "gemini::gemini-2.5-flash", name: "Gemini 2.5 Flash", available: true, executionStatus: "ready", supportsTools: true, providerId: "gemini" },
      { id: "gemini::gemini-2.0-flash", name: "Gemini 2.0 Flash", available: true, executionStatus: "ready", supportsTools: true, providerId: "gemini" },
      { id: "openrouter::qwen/qwen3-coder:free", name: "Qwen3 Coder Free", available: true, executionStatus: "ready", supportsTools: true, providerId: "openrouter" },
      { id: "openrouter::deepseek/deepseek-r1-0528:free", name: "DeepSeek R1 Free", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, providerId: "openrouter" },
      { id: "openrouter::google/gemma-3-27b-it:free", name: "Gemma 3 27B", available: true, executionStatus: "ready", supportsTools: true, providerId: "openrouter" },
      { id: "nvidia::nvidia/llama-3.1-nemotron-ultra-253b-v1", name: "Nemotron Ultra 253B", available: true, executionStatus: "ready", supportsTools: true, providerId: "nvidia" },
      { id: "nvidia::deepseek-ai/deepseek-r1", name: "NVIDIA DeepSeek R1", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, providerId: "nvidia" },
      { id: "cerebras::qwen-3-235b-a22b-instruct-2507", name: "Cerebras Qwen3 235B", available: true, executionStatus: "ready", supportsTools: true, providerId: "cerebras" },
      { id: "cerebras::qwen-3-32b", name: "Cerebras Qwen3 32B", available: true, executionStatus: "ready", supportsTools: true, providerId: "cerebras" },
      { id: "github::openai/gpt-4.1", name: "GitHub GPT-4.1", available: true, executionStatus: "ready", supportsTools: true, providerId: "github" },
      { id: "github::deepseek/DeepSeek-R1", name: "GitHub DeepSeek R1", available: true, executionStatus: "ready", supportsTools: true, supportsReasoning: true, providerId: "github" },
      { id: "groq::llama-3.3-70b-versatile", name: "Groq Llama 3.3 70B", available: true, executionStatus: "ready", supportsTools: true, providerId: "groq" },
      { id: "groq::qwen/qwen3-32b", name: "Groq Qwen3 32B", available: true, executionStatus: "ready", supportsTools: true, providerId: "groq" },
      { id: "groq::llama-3.1-8b-instant", name: "Groq Llama 3.1 8B", available: true, executionStatus: "ready", supportsTools: true, providerId: "groq" },
    ];
    const smartChain = models.resolveModelChain("smartest", sevenGatewayModels);
    assert.ok(smartChain.length >= 20, `Expected >=20 models without 14-cap, got ${smartChain.length}`);
    const miniIdx = smartChain.indexOf("Llama-3.2-3B-Instruct");
    const routerIdx = smartChain.indexOf("auto");
    assert.ok(miniIdx > 0);
    assert.ok(routerIdx === -1 || miniIdx < routerIdx);
    for (const id of [
      "nemotron-3-ultra-550b",
      "gemini::gemini-2.5-pro",
      "openrouter::qwen/qwen3-coder:free",
      "nvidia::nvidia/llama-3.1-nemotron-ultra-253b-v1",
      "cerebras::qwen-3-235b-a22b-instruct-2507",
      "github::openai/gpt-4.1",
      "groq::llama-3.1-8b-instant",
    ]) {
      const idx = smartChain.indexOf(id);
      assert.ok(idx >= 0 && idx < miniIdx, `Expected ${id} (${idx}) ahead of 3B mini (${miniIdx})`);
    }

    // formatFileWithLineNumbers + numbered surgical edit stripping
    const numFile = path.join(tempEditDir, "sample.ts");
    fs.writeFileSync(numFile, "const a = 1;\nconst b = 2;\nconst c = 3;\n", "utf8");
    const numberedView = localFs.formatFileWithLineNumbers(fs.readFileSync(numFile, "utf8"), 2, 3);
    assert.equal(numberedView, "2: const b = 2;\n3: const c = 3;");
    const editWithNumbers = codeIntel.editLocalFileSurgical(
      "sample.ts",
      "2: const b = 2;\n3: const c = 3;",
      "2: const b = 20;\n3: const c = 30;",
      tempEditDir
    );
    assert.equal(editWithNumbers.ok, true);
    assert.ok(fs.readFileSync(numFile, "utf8").includes("const b = 20;"));

    // Skill false-trigger guard for external plugins
    const fakeSkills: import("@/lib/skills-store").InstalledSkill[] = [
      {
        id: "ext:auth0",
        slug: "auth0",
        name: "auth0",
        description: "Authentication login session tokens auth0 RBAC",
        sourceKind: "external",
        sourceLabel: "Plugin: auth0",
        filePath: "C:\\fake\\auth0\\SKILL.md",
        enabled: true,
        removable: false,
        content: "Auth0 guide",
      },
      {
        id: "ext:supabase",
        slug: "supabase",
        name: "supabase",
        description: "Postgres SQL database table auth supabase RLS",
        sourceKind: "external",
        sourceLabel: "Plugin: supabase",
        filePath: "C:\\fake\\supabase\\SKILL.md",
        enabled: true,
        removable: false,
        content: "Supabase guide",
      },
    ];
    const tier1Matches = skillsStore.matchAutoTriggeredSkills(
      "Jawab ringkas dalam bentuk tabel: File | Symbol Nyata | Baris",
      fakeSkills
    );
    assert.equal(tier1Matches.length, 0);

    const tier2Matches = skillsStore.matchAutoTriggeredSkills(
      "/plan Rancang fitur export percakapan validasi keamanan (auth & sanitasi nama file)",
      fakeSkills
    );
    assert.equal(tier2Matches.length, 0);

    const explicitAuthMatches = skillsStore.matchAutoTriggeredSkills(
      "Tolong setup auth0 login flow di Next.js",
      fakeSkills
    );
    assert.equal(explicitAuthMatches.some((s) => s.slug === "auth0"), true);
  } finally {
    fs.rmSync(tempPoolDir, { recursive: true, force: true });
    fs.rmSync(tempEditDir, { recursive: true, force: true });
  }
});
