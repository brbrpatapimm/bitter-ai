import { test } from "vitest";
import * as cloudProviders from "@/lib/cloud-providers";
import * as models from "@/lib/models";
import * as providerQueue from "@/lib/provider-queue";
import * as secretCrypto from "@/lib/secret-crypto";
import * as secretMask from "@/lib/secret-mask";
import * as streamGuard from "@/lib/stream-guard";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("gateways-dsml-security-queue-and-auto-order", async () => {
  // A) DSML StreamSanitizer (both fullwidth ｜ and spaced | |) chunked 3 chars at a time
  const dsmlSamples = [
    'Done.<｜DSML｜calls><｜DSML｜invoke name="run_command"><｜DSML｜parameter name="command" string="true">Get-ChildItem C:\\work</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜calls>',
    'Checking< | | DSML | | calls> < | | DSML | | invoke name="run_command">< | | DSML | | parameter name="command" string="true">Get-ChildItem "$env:APPDATA\\9router"</ | | DSML | | parameter></ | | DSML | | invoke></ | | DSML | | calls>OK',
  ];
  for (const sample of dsmlSamples) {
    const san = new streamGuard.StreamSanitizer();
    let visible = "";
    for (let i = 0;i < sample.length;i += 3) {
      visible += san.push(sample.slice(i, i + 3));
    }
    visible += san.flush();
    assert.equal(visible.includes("DSML"), false, "DSML leaked into visible output");
    assert.equal(visible.includes("invoke"), false);
    assert.equal(visible.includes("Get-ChildItem"), false);
    const recovered = streamGuard.extractFallbackToolCalls(san.rawText);
    assert.equal(recovered.length, 1);
    assert.equal(recovered[0].name, "run_command");
    const parsedArgs = JSON.parse(recovered[0].arguments) as { command?: string };
    assert.ok(parsedArgs.command?.includes("Get-ChildItem"));
  }

  // B) Secret masking in command step rows & error strings
  const sampleKey = "sk-51fe26102e73cf67fsmuha83e999";
  const stepFormatted = streamGuard.formatAutoStepForTool("run_command", {
    command: `$key='${sampleKey}'; Invoke-RestMethod`,
  });
  assert.equal(stepFormatted.title.includes(sampleKey), false);
  assert.ok(stepFormatted.title.includes("••••e999"));
  assert.equal(secretMask.maskApiKey(sampleKey), "••••e999");

  // C) Secret encryption round-trip & legacy plaintext compatibility
  const encrypted = secretCrypto.encryptSecret(sampleKey);
  assert.notEqual(encrypted, sampleKey);
  assert.equal(secretCrypto.decryptSecret(encrypted), sampleKey);
  assert.equal(secretCrypto.decryptSecret("legacy-plain-key"), "legacy-plain-key");

  // D) HTTPS validation (allow http only for localhost/127.0.0.1)
  assert.equal(
    cloudProviders.validateGatewayBaseUrl("http://localhost:20128/v1"),
    "http://localhost:20128/v1"
  );
  assert.equal(
    cloudProviders.validateGatewayBaseUrl("http://127.0.0.1:11434/v1"),
    "http://127.0.0.1:11434/v1"
  );
  assert.equal(
    cloudProviders.validateGatewayBaseUrl("https://api.groq.com/openai/v1"),
    "https://api.groq.com/openai/v1"
  );
  assert.throws(() => {
    cloudProviders.validateGatewayBaseUrl("http://api.groq.com/openai/v1");
  });

  // E) Per-provider + per-key rate-limit isolation & Retry-After parsing
  providerQueue.recordProviderRateLimit("groq", "gsk_alpha_111111", 12_000);
  assert.equal(
    providerQueue.getProviderRateLimitState("groq", "gsk_alpha_111111").limited,
    true
  );
  assert.equal(
    providerQueue.getProviderRateLimitState("groq", "gsk_beta_222222").limited,
    false
  );
  assert.equal(
    providerQueue.getProviderRateLimitState("openrouter", "gsk_alpha_111111").limited,
    false
  );
  assert.equal(
    providerQueue.parseRetryAfterMs({ headers: { get: () => "7" } }),
    7_000
  );
  providerQueue.clearProviderRateLimit("groq", "gsk_alpha_111111");

  // F) Shared concurrency queue FIFO + abort cleanup across 5 concurrent callers
  let waitedCount = 0;
  let maxConcurrentObserved = 0;
  let currentConcurrent = 0;
  const tasks = Array.from({ length: 5 }, (_, idx) =>
    providerQueue
      .acquireProviderSlot("groq-queue-test", {
        maxConcurrency: 2,
        onWait: () => {
          waitedCount += 1;
        },
      })
      .then(async (release) => {
        currentConcurrent += 1;
        maxConcurrentObserved = Math.max(maxConcurrentObserved, currentConcurrent);
        await new Promise((r) => setTimeout(r, 25 + idx * 5));
        currentConcurrent -= 1;
        release();
      })
  );
  await Promise.all(tasks);
  assert.equal(maxConcurrentObserved, 2);
  assert.equal(waitedCount, 3);
  assert.equal(providerQueue.getProviderQueueSnapshot("groq-queue-test").active, 0);

  // G) Auto-mode local-first ordering & strict paid exclusion
  const mixedCatalog = [
    {
      id: "deepseek::deepseek-chat",
      name: "DeepSeek Paid",
      supportsTools: true,
      available: true,
      executionStatus: "ready",
      providerId: "deepseek",
      providerTier: "paid" as const,
      excludeFromAutoPool: true,
    },
    {
      id: "groq::llama-3.3-70b-versatile",
      name: "Groq Free",
      supportsTools: true,
      available: true,
      executionStatus: "ready",
      providerId: "groq",
      providerTier: "free" as const,
      autoOrderIndex: 1,
    },
    {
      id: "ollama::qwen3:8b",
      name: "Ollama Local",
      supportsTools: true,
      available: true,
      executionStatus: "ready",
      providerId: "ollama",
      providerTier: "local" as const,
      autoOrderIndex: 0,
    },
  ];
  const rankedAuto = models.rankSmartestModels(mixedCatalog);
  assert.equal(rankedAuto.ready[0].id, "ollama::qwen3:8b");
  assert.equal(rankedAuto.ready[1].id, "groq::llama-3.3-70b-versatile");
  assert.equal(
    rankedAuto.ready.some((m) => m.id === "deepseek::deepseek-chat"),
    false
  );

  // H) Atomic preset save & paid auto-pool lock
  const gwTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-gw-preset-"));
  try {
    const localSaved = cloudProviders.savePresetProviderConfig(
      { id: "ollama", enabled: true },
      gwTempDir
    );
    assert.equal(localSaved.provider.connected, true);
    assert.equal(localSaved.provider.includeInAutoPool, true);

    const paidSaved = cloudProviders.savePresetProviderConfig(
      { id: "deepseek", apiKey: "sk-paid-9999", includeInAutoPool: true },
      gwTempDir
    );
    assert.equal(paidSaved.provider.includeInAutoPool, false);
    assert.equal(paidSaved.provider.keyPreview, "••••9999");
  } finally {
    fs.rmSync(gwTempDir, { recursive: true, force: true });
  }
});
