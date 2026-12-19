import { expect, it } from "vitest";
import { buildSystemPrompt } from "@/lib/chat/system-prompt-builder";

it("puts stable project instructions in the system prompt and leaves lazy context out", () => {
  const tieredProjectDocs = {
    staticPrefixBlock: "\n<project-docs>stable</project-docs>",
    lazyDynamicBlock: "\n<project-docs>lazy</project-docs>",
  };
  const { systemPrompt } = buildSystemPrompt({
    isLocalMode: false,
    localCwd: "",
    controlDeviceAuthorized: false,
    enabledSkills: [],
    agentPrefs: { autoSubagentsEnabled: false },
    workspaceFiles: [{ path: "src/index.ts", content: "file body" }],
    promptMasterBlock: "",
    skillsPromptBlock: "",
    autoSkillsBlock: "",
    mcpPromptBlock: "",
    workspaceStackBlock: "",
    deepCodingContextBlock: "",
    liveScreenContextBlock: "",
    liveBrowserContextBlock: "",
    desktopIntelligenceBlock: "",
    projectInstructions: { promptBlock: "\n<instructions>workspace</instructions>" },
    tieredProjectDocs,
    autoMemoryBlock: "\n<memory>auto</memory>",
    bitterMemoryBlock: "<memory>curated</memory>",
    episodicMemoryRecall: { block: "" },
    repoOperationalBrief: { block: "" },
    effortAndStyleBlock: "",
    bitterSelfHelpBlock: "",
    slashCommandCliHintBlock: "",
    planModeBlock: "",
    noSecondInterviewBlock: "",
  });

  expect(systemPrompt).toContain(
    "Current workspace files (1): src/index.ts\n<instructions>workspace</instructions>" +
    "\n<project-docs>stable</project-docs>\n<memory>auto</memory>\n\n<memory>curated</memory>",
  );
  expect(systemPrompt).not.toContain(tieredProjectDocs.lazyDynamicBlock);
  expect(systemPrompt).not.toContain("file body");
});
