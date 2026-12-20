import { checkDeviceSafety } from "./device-safety-checks";
import { test } from "vitest";
import * as appAutomation from "@/lib/app-automation";
import * as backgroundJobs from "@/lib/background-jobs";
import * as checkpoints from "@/lib/checkpoints";
import * as cloudProviders from "@/lib/cloud-providers";
import * as models from "@/lib/models";
import * as skillsStore from "@/lib/skills-store";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("bitter-device-computer-use-and-control-device-gate", async () => {
  await checkDeviceSafety();
  assert.equal(
    cloudProviders.buildCustomProviderId("Sakelar AI", ["custom-sakelar-ai"]),
    "custom-sakelar-ai-2"
  );

  const customGwDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-custom-gw-"));
  try {
    const createdOpenAi = cloudProviders.saveCustomCloudProviderConfig(
      {
        name: "Sakelar AI",
        protocol: "openai",
        baseUrl: "https://api.sakelar.ai/v1/chat/completions",
        apiKey: "sk-sakelar-1234",
        manualModels: ["auto", "claude-sonnet-4-5"],
      },
      customGwDir
    );
    assert.equal(createdOpenAi.provider.id, "custom-sakelar-ai");
    assert.equal(createdOpenAi.provider.isCustom, true);
    assert.equal(createdOpenAi.provider.protocol, "openai");
    assert.equal(createdOpenAi.provider.baseUrl, "https://api.sakelar.ai/v1");
    assert.equal(createdOpenAi.provider.includeInAutoPool, false);
    assert.deepEqual(createdOpenAi.provider.manualModels, ["auto", "claude-sonnet-4-5"]);

    const updatedAnthropic = cloudProviders.saveCustomCloudProviderConfig(
      {
        id: "custom-sakelar-ai",
        name: "Sakelar Anthropic",
        protocol: "anthropic",
        baseUrl: "https://api.sakelar.ai/",
        manualModels: ["claude-sonnet-4-5"],
        customHeaders: { "X-Team": "bitter" },
      },
      customGwDir
    );
    assert.equal(updatedAnthropic.provider.protocol, "anthropic");
    assert.equal(updatedAnthropic.provider.hasKey, true);
    assert.equal(updatedAnthropic.provider.keyPreview, "••••1234");
    assert.deepEqual(updatedAnthropic.provider.customHeaders, { "X-Team": "bitter" });

    assert.deepEqual(
      cloudProviders.parseNamespacedModelId("custom-sakelar-ai::claude-sonnet-4-5"),
      { providerId: "custom-sakelar-ai", rawModelId: "claude-sonnet-4-5" }
    );
    assert.equal(
      models.stripProviderNamespace("custom-sakelar-ai::claude-sonnet-4-5"),
      "claude-sonnet-4-5"
    );

    cloudProviders.removeCloudProviderConfig("custom-sakelar-ai", customGwDir);
    assert.equal(
      cloudProviders.listCloudProviderPublicStatus(customGwDir).some((p) => p.id === "custom-sakelar-ai"),
      false
    );
  } finally {
    fs.rmSync(customGwDir, { recursive: true, force: true });
  }

  const catalogWithPaidCustom = [
    {
      id: "custom-sakelar-ai::claude-opus-4-6",
      name: "claude-opus-4-6",
      supportsTools: true,
      supportsReasoning: true,
      available: true,
      executionStatus: "ready",
      providerId: "custom-sakelar-ai",
      providerName: "Sakelar AI",
      excludeFromAutoPool: true,
    },
    {
      id: "qwen3.8-27b",
      name: "Qwen 3.8 27B",
      supportsTools: true,
      available: true,
      executionStatus: "ready",
      providerId: "freellmapi",
      providerName: "FreeLLMAPI",
    },
  ];
  assert.equal(models.pickSmartestModel(catalogWithPaidCustom)?.id, "qwen3.8-27b");
  const smartAutoChain = models.resolveModelChain("smartest", catalogWithPaidCustom);
  assert.equal(smartAutoChain.includes("custom-sakelar-ai::claude-opus-4-6"), false);
  const desktopFastChain = models.resolveDesktopFastModelChain(catalogWithPaidCustom, ["qwen3.8-27b"]);
  assert.equal(desktopFastChain.includes("custom-sakelar-ai::claude-opus-4-6"), false);
  const explicitPaidChain = models.resolveModelChain(
    "custom:custom-sakelar-ai::claude-opus-4-6",
    catalogWithPaidCustom
  );
  assert.equal(explicitPaidChain[0], "custom-sakelar-ai::claude-opus-4-6");

  const parsedDeepSeek = models.parseModelSelection(
    "custom:custom-sakelar-ai::deepseek/deepseek-v4.1-flash"
  );
  assert.equal(parsedDeepSeek.preset, "custom");
  assert.equal(
    parsedDeepSeek.customModel,
    "custom-sakelar-ai::deepseek/deepseek-v4.1-flash"
  );
  const catalogWithNemotron = [
    ...catalogWithPaidCustom,
    {
      id: "custom-sakelar-ai::deepseek/deepseek-v4.1-flash",
      name: "deepseek/deepseek-v4.1-flash",
      supportsTools: true,
      available: true,
      executionStatus: "ready",
      providerId: "custom-sakelar-ai",
      providerName: "Sakelar AI",
      excludeFromAutoPool: true,
    },
    {
      id: "nemotron-3.5-lightning",
      name: "Nemotron 3.5 Lightning",
      supportsTools: true,
      available: true,
      executionStatus: "ready",
      providerId: "freellmapi",
      providerName: "FreeLLMAPI",
    },
  ];
  const explicitDeepSeekChain = models.resolveModelChain(
    "custom:custom-sakelar-ai::deepseek/deepseek-v4.1-flash",
    catalogWithNemotron
  );
  assert.equal(explicitDeepSeekChain[0], "custom-sakelar-ai::deepseek/deepseek-v4.1-flash");

  // Non-Git checkpoint rollback roundtrip
  const nonGitWs = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-nongit-cp-"));
  const nonGitData = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-nongit-data-"));
  try {
    const existingFile = path.join(nonGitWs, "notes.txt");
    const createdFile = path.join(nonGitWs, "temp-qa.txt");
    fs.writeFileSync(existingFile, "line1\nline2\n", "utf8");

    await checkpoints.recordFileCheckpointSnapshot({
      checkpointId: "cp_nongit_1",
      cwd: nonGitWs,
      targetPath: existingFile,
      label: "Update notes",
      baseDataDir: nonGitData,
    });
    fs.writeFileSync(existingFile, "line1\nupdated\n", "utf8");
    await checkpoints.completeFileCheckpointSnapshot({
      checkpointId: "cp_nongit_1",
      cwd: nonGitWs,
      targetPath: existingFile,
      baseDataDir: nonGitData,
    });

    await checkpoints.recordFileCheckpointSnapshot({
      checkpointId: "cp_nongit_1",
      cwd: nonGitWs,
      targetPath: createdFile,
      label: "Create temp file",
      baseDataDir: nonGitData,
    });
    fs.writeFileSync(createdFile, "new file", "utf8");
    await checkpoints.completeFileCheckpointSnapshot({
      checkpointId: "cp_nongit_1",
      cwd: nonGitWs,
      targetPath: createdFile,
      baseDataDir: nonGitData,
    });

    const cps = await checkpoints.listWorkspaceCheckpoints(nonGitWs, nonGitData);
    assert.equal(cps.length, 1);
    assert.equal(cps[0].id, "cp_nongit_1");

    const rb = await checkpoints.rollbackToCheckpoint({
      cwd: nonGitWs,
      checkpointId: cps[0].id,
      baseDataDir: nonGitData,
    });
    assert.equal(rb.restored.length, 1);
    assert.equal(rb.deleted.length, 1);
    assert.equal(fs.readFileSync(existingFile, "utf8"), "line1\nline2\n");
    assert.equal(fs.existsSync(createdFile), false);
  } finally {
    fs.rmSync(nonGitWs, { recursive: true, force: true });
    fs.rmSync(nonGitData, { recursive: true, force: true });
  }

  // Concurrency & atomic batched skill state checks
  assert.equal(Number.isFinite(backgroundJobs.MAX_CONCURRENT_BACKGROUND_JOBS), false);
  const idA = "__test__:bundle:skill-a";
  const idB = "__test__:bundle:skill-b";
  try {
    const d1 = skillsStore.setSkillsEnabledBatch([{ id: idA, enabled: false }]);
    assert.equal(d1.includes(idA), true);
    const d2 = skillsStore.setSkillsEnabledBatch([{ id: idB, enabled: false }]);
    assert.equal(d2.includes(idA), true);
    assert.equal(d2.includes(idB), true);
    const d3 = skillsStore.setSkillsEnabledBatch([
      { id: idA, enabled: true },
      { id: idB, enabled: true },
    ]);
    assert.equal(d3.includes(idA), false);
    assert.equal(d3.includes(idB), false);
  } finally {
    skillsStore.setSkillsEnabledBatch([
      { id: idA, enabled: true },
      { id: idB, enabled: true },
    ]);
  }

  if (process.platform === "win32") {
    try {
      const livePos = await appAutomation.controlDesktopApp({
        action: "mouse_position",
      });
      assert.equal(livePos.ok, true, `Expected BitterAppControlV6 live mouse_position ok, got: ${livePos.error}`);
      assert.equal(typeof livePos.cursor?.x, "number");
      assert.equal(typeof livePos.cursor?.y, "number");
      assert.ok((livePos.screenBounds?.width ?? 0) > 0);
      assert.equal(typeof livePos.elapsedMs, "number");

      const workerCap = await appAutomation.captureWindowViaWorker({
        annotateGrid: true,
      });
      assert.equal(typeof workerCap, "object");
      assert.ok(Boolean(workerCap.id));
      if (!workerCap.error && workerCap.screenshotDataUrl) {
        assert.ok(workerCap.screenshotDataUrl.startsWith("data:image/jpeg;base64,"));
      }
    } finally {
      appAutomation.shutdownAppAutomationWorker();
    }
  }
});
