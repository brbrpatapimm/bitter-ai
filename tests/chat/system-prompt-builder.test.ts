import { expect, it } from "vitest";
import { buildSystemPrompt } from "@/lib/chat/system-prompt-builder";

it("orders system prompt into 3 cache-friendly zones and omits lazy project docs", () => {
  const tieredProjectDocs = {
    staticPrefixBlock: "\n<project-docs>stable</project-docs>",
    lazyDynamicBlock: "\n<project-docs>lazy</project-docs>",
  };
  const { systemPrompt, zones, prefixHash } = buildSystemPrompt({
    isLocalMode: false,
    localCwd: "",
    controlDeviceAuthorized: false,
    enabledSkills: [],
    agentPrefs: { autoSubagentsEnabled: false },
    workspaceFiles: [{ path: "src/index.ts", content: "file body" }],
    promptMasterBlock: "\n<prompt-master>turn</prompt-master>",
    skillsPromptBlock: "\n<skills>static</skills>",
    autoSkillsBlock: "\n<auto-skills>turn</auto-skills>",
    mcpPromptBlock: "\n<mcp>static</mcp>",
    workspaceStackBlock: "\n<stack>ts</stack>",
    deepCodingContextBlock: "",
    liveScreenContextBlock: "\n<live-screen>noise</live-screen>",
    liveBrowserContextBlock: "\n<live-browser>noise</live-browser>",
    desktopIntelligenceBlock: "",
    projectInstructions: { promptBlock: "\n<instructions>workspace</instructions>" },
    tieredProjectDocs,
    autoMemoryBlock: "\n<memory>auto</memory>",
    bitterMemoryBlock: "<memory>curated</memory>",
    episodicMemoryRecall: { block: "" },
    repoOperationalBrief: { block: "" },
    effortAndStyleBlock: "\n<style>concise</style>",
    bitterSelfHelpBlock: "\n<self-help>static</self-help>",
    slashCommandCliHintBlock: "",
    planModeBlock: "",
    noSecondInterviewBlock: "",
    message: "explain recursion briefly",
    sessionKey: "test-zones-1",
  });

  // Zone A (static prefix) precedes Zone B (session-stable) precedes Zone C (volatile tail)
  expect(systemPrompt).toBe(zones.staticPrefix + zones.sessionStable + zones.volatileTail);
  expect(zones.staticPrefix).toContain("<self-help>static</self-help>");
  expect(zones.staticPrefix).toContain("<project-docs>stable</project-docs>");
  expect(zones.staticPrefix).toContain("<instructions>workspace</instructions>");
  expect(zones.staticPrefix).toContain("<skills>static</skills>");
  expect(zones.staticPrefix).toContain("<mcp>static</mcp>");
  expect(zones.sessionStable).toContain("<stack>ts</stack>");
  expect(zones.sessionStable).toContain("<style>concise</style>");
  expect(zones.sessionStable).toContain("<memory>auto</memory>");
  expect(zones.sessionStable).toContain("<memory>curated</memory>");
  expect(zones.volatileTail).toContain("<prompt-master>turn</prompt-master>");
  expect(zones.volatileTail).toContain("<auto-skills>turn</auto-skills>");
  // Non-UI prompt gates out live screen & browser context
  expect(systemPrompt).not.toContain("<live-screen>noise</live-screen>");
  expect(systemPrompt).not.toContain("<live-browser>noise</live-browser>");
  expect(systemPrompt).not.toContain(tieredProjectDocs.lazyDynamicBlock);
  expect(systemPrompt).not.toContain("file body");
  expect(prefixHash).toMatch(/^[0-9a-f]{16}$/);
});
