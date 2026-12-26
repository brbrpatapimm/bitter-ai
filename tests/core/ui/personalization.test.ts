import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("55. v0.10.0 Personalization Combine Engine, Conflict Guard, Default Match Prompt & Settings UI", async () => {
  const pers = (await import(
    "@/lib/personalization"
  )) as typeof import("@/lib/personalization");

  // 1. Default language is strictly "auto" (Match prompt)
  assert.equal(pers.DEFAULT_PERSONALIZATION.language, "auto", "Default personalization language must be 'auto' (Match prompt)");
  assert.equal(pers.PERSONALIZATION_TRAITS.length, 10, "Style Swatch grid should have 10 balanced traits (2x5)");

  // 2. Multi-select combine: users can combine 2, 3, 5+ traits simultaneously
  let mix = pers.togglePersonalizationTrait([], "direct");
  mix = pers.togglePersonalizationTrait(mix, "critical");
  mix = pers.togglePersonalizationTrait(mix, "code_first");
  mix = pers.togglePersonalizationTrait(mix, "no_tables");
  mix = pers.togglePersonalizationTrait(mix, "no_emoji");
  assert.deepEqual(
    mix,
    ["direct", "critical", "code_first", "no_tables", "no_emoji"],
    "Combine engine must preserve multiple simultaneously selected traits"
  );

  // 3. Conflict guard: selecting "formal" swaps out "casual" automatically and vice-versa
  mix = pers.togglePersonalizationTrait(mix, "casual");
  assert.ok(mix.includes("casual"));
  mix = pers.togglePersonalizationTrait(mix, "formal");
  assert.ok(mix.includes("formal") && !mix.includes("casual"), "Selecting formal must swap out casual");
  mix = pers.togglePersonalizationTrait(mix, "casual");
  assert.ok(mix.includes("casual") && !mix.includes("formal"), "Selecting casual must swap out formal");

  // 4. Legacy migration preserves detailed/explanatory + customStylePrompt
  const migrated = pers.normalizePersonalizationConfig(undefined, {
    outputStyle: "explanatory",
    customStylePrompt: "Always cite file paths.",
  });
  assert.equal(migrated.responseLength, "detailed");
  assert.ok(migrated.traits.includes("mentor"));
  assert.equal(migrated.language, "auto");
  assert.equal(migrated.customInstructions, "Always cite file paths.");

  // 5. Prompt compiler renders compact directives for combined traits, Match prompt, liveUpdate, and custom instructions
  const compiled = pers.compilePersonalizationPrompt({
    traits: ["direct", "critical", "code_first", "no_tables"],
    responseLength: "short",
    language: "auto",
    liveUpdate: "off",
    customInstructions: "Reference exact line numbers.",
  });
  assert.ok(compiled.includes("Response length: SHORT"));
  assert.ok(compiled.includes("TABLE RULE: Do NOT use Markdown tables"), "no_tables must emit an unambiguous rule against reflexive Markdown tables");
  assert.ok(compiled.includes("Combined communication traits (direct, critical, code_first, no_tables)"));
  assert.ok(compiled.includes("Match the user's prompt language naturally."));
  assert.ok(compiled.includes("Live updates: OFF"));
  assert.ok(compiled.includes("Custom style instructions: Reference exact line numbers."));

  // 5b. ACP session reuse must sync updated <response_controls> and enforce no-tables recency reminder
  const cliCompatSrc = fs.readFileSync(path.resolve(root, "lib/cli-providers/acp-session.ts"), "utf8");
  assert.ok(cliCompatSrc.includes("lastResponseControls") && cliCompatSrc.includes("[Updated User Personalization"), "ACP session reuse must propagate Personalization updates mid-conversation");

  // 6. Settings UI, API persistence, and chat live_update gate are cleanly wired in English
  const settingsNavSrc = fs.readFileSync(path.resolve(root, "components/app/settings/settings-types.ts"), "utf8");
  const personalizationTabSrc = fs.readFileSync(path.resolve(root, "components/app/settings/personalization-tab.tsx"), "utf8");
  const memoryRouteSrc = fs.readFileSync(path.resolve(root, "app/api/memory/route.ts"), "utf8");
  const routeSrc = readChatSource("live-update-emitter.ts");
  assert.ok(settingsNavSrc.includes('id: "personalization"') && settingsNavSrc.includes('label: "Personalization"'), "Settings must expose Personalization nav tab");
  assert.ok(personalizationTabSrc.includes("Communication style") && personalizationTabSrc.includes("Match prompt"), "Personalization UI must be in English with Match prompt language option");
  assert.ok(memoryRouteSrc.includes("personalizationPatchSchema"), "POST /api/memory must validate and save personalization");
  assert.ok(routeSrc.includes('agentPrefs.personalization.liveUpdate === "off"'), "chat/route.ts must respect liveUpdate === 'off'");
});
