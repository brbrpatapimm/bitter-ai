import { test } from "vitest";
import * as agentBrain from "@/lib/agent-brain";
import * as marketplace from "@/lib/marketplace";
import * as skillsStore from "@/lib/skills-store";
import assert from "node:assert/strict";

test("bitter-cli: built-in proactive skill, bilingual triggers, marketplace entry & Python/cli-hub bootstrap hint", async () => {
  const allSkills = skillsStore.listAllSkills();
  const cliSkill = allSkills.find((s) => s.slug === "bitter-cli");
  assert.ok(cliSkill, "Built-in bitter-cli skill must be registered");
  assert.equal(cliSkill.name, "Bitter CLI");
  assert.equal(cliSkill.sourceLabel, "Bitter Built-in");
  assert.ok(cliSkill.content.includes("winget install --id Python.Python.3.12"));
  assert.ok(cliSkill.content.includes("cli-anything-hub"));

  const enabledBuiltin = allSkills.filter((s) => s.sourceLabel === "Bitter Built-in");
  const matchedGimp = skillsStore.matchAutoTriggeredSkills(
    "Tolong edit gambar logo.png pakai GIMP jadi grayscale",
    enabledBuiltin,
    3
  );
  assert.ok(
    matchedGimp.some((s) => s.slug === "bitter-cli"),
    "Indonesian GIMP prompt should auto-trigger bitter-cli skill"
  );

  const matchedObs = skillsStore.matchAutoTriggeredSkills(
    "Start recording my screen using OBS Studio via bitter-cli",
    enabledBuiltin,
    3
  );
  assert.ok(
    matchedObs.some((s) => s.slug === "bitter-cli"),
    "OBS/bitter-cli prompt should auto-trigger bitter-cli skill"
  );

  const unrelatedCode = skillsStore.matchAutoTriggeredSkills(
    "Fix TypeScript type error in app/api/chat/route.ts",
    enabledBuiltin,
    3
  );
  assert.equal(
    unrelatedCode.some((s) => s.slug === "bitter-cli"),
    false,
    "Unrelated TypeScript coding prompt should not auto-trigger bitter-cli"
  );

  const marketItem = marketplace.CURATED_MARKETPLACE_SKILLS.find(
    (item) => item.id === "bitter-cli-hub"
  );
  assert.ok(marketItem, "Bitter CLI Hub must be featured in curated Marketplace skills");
  assert.equal(marketItem.name, "Bitter CLI Hub");
  assert.equal(marketItem.repo, "HKUDS/CLI-Anything");
  assert.equal(marketItem.avatarUrl, "https://github.com/HKUDS.png?size=64");

  const tracker = new agentBrain.AdaptiveStrategyTracker();
  assert.equal(tracker.record("run_command", "cli-hub", false, "cli-hub : The term 'cli-hub' is not recognized"), null);
  const reflection = tracker.record(
    "run_command",
    "cli-hub",
    false,
    "python : The term 'python' is not recognized"
  );
  assert.ok(reflection && reflection.includes("Proactive Initiative"));
  assert.ok(reflection.includes("winget"));
});
