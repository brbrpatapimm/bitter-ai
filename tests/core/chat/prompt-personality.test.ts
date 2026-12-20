import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("v0.4.10 concise personality: no reflexive table habit, judgment-driven table usage & lean core prompt", async () => {
  const skillsSrc = fs.readFileSync(path.resolve(root, "lib/skills/builtins.ts"), "utf8");
  assert.ok(!skillsSrc.includes("1 compact table + short bullets"), "bitter-concise must NOT force a default table on every Q&A");
  assert.ok(skillsSrc.includes("Decide by your own judgment"), "bitter-concise must defer table usage to Bitter AI's own judgment");

  const iqMod = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");
  const prompt = iqMod.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\demo",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(prompt.length < 2900, `Core prompt exceeded IQ-01 budget: ${prompt.length}`);
  assert.ok(/never by habit/i.test(prompt), "Core prompt must discourage habitual tables while allowing judgment-based tables");
});
