import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("v0.6.0 Visual UI Reference Studio: present_ui_references tool, profile routing, sandboxed Preview & RightPanel tab", async () => {
  const toolDefSrc = fs.readFileSync(path.resolve(root, "lib/chat/definitions/planning.ts"), "utf8");
  assert.ok(toolDefSrc.includes('name: "present_ui_references"'), "present_ui_references tool schema must be defined");

  const tokOpt = (await import(
    "@/lib/token-optimizer"
  )) as typeof import("@/lib/token-optimizer");
  const mockTools = [
    { type: "function" as const, function: { name: "present_ui_references", description: "UI refs", parameters: {} } },
    { type: "function" as const, function: { name: "web_search", description: "Search", parameters: {} } },
  ];
  for (const profile of ["casual", "research", "coding", "full"] as const) {
    const kept = tokOpt.pruneToolsForProfile(mockTools, profile);
    assert.ok(
      kept.some((t) => t.type === "function" && t.function.name === "present_ui_references"),
      `present_ui_references must remain available in '${profile}' profile`
    );
  }

  const iqMod = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");
  const prompt = iqMod.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\demo",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(prompt.includes("present_ui_references"), "Core prompt must instruct Bitter AI to use present_ui_references");
  assert.ok(prompt.length < 2900, `Core prompt exceeded IQ-01 budget: ${prompt.length}`);

  const previewSrc = fs.readFileSync(path.resolve(root, "components/app/ui-reference-preview.tsx"), "utf8");
  assert.ok(previewSrc.includes('sandbox="allow-scripts"'), "UI reference previews must render inside a sandboxed iframe");
  assert.ok(previewSrc.includes("TablerCategoryIcon"), "Chat card must use official Tabler category icon");
  assert.ok(previewSrc.includes("Pilih Ini") && previewSrc.includes("Revisi"), "Preview panel must support 1-click Pick & Revise");

  const rightPanelSrc =
    fs.readFileSync(path.resolve(root, "components/app/right-panel.tsx"), "utf8") +
    "\n" +
    fs.readFileSync(path.resolve(root, "components/app/right-panel/tab-bar.tsx"), "utf8");
  assert.ok(rightPanelSrc.includes('id: "preview"') && rightPanelSrc.includes("UiReferencePreviewPanel"), "RightPanel must expose Side-by-Side Preview tab");
});
