import { buildHighIqLocalSystemPrompt } from "@/lib/harness-iq";

interface BuildSystemPromptInput {
  isLocalMode: boolean;
  localCwd: string;
  controlDeviceAuthorized: boolean;
  enabledSkills: import("@/lib/skills-store").InstalledSkill[];
  agentPrefs: Pick<import("@/lib/agent-context").AgentPreferences, "autoSubagentsEnabled">;
  workspaceFiles: { path: string; content: string; }[];
  promptMasterBlock: string;
  skillsPromptBlock: string;
  autoSkillsBlock: string;
  mcpPromptBlock: string;
  workspaceStackBlock: string;
  deepCodingContextBlock: string;
  liveScreenContextBlock: string;
  liveBrowserContextBlock: string;
  desktopIntelligenceBlock: string;
  projectInstructions: { promptBlock: string };
  tieredProjectDocs: { staticPrefixBlock: string };
  autoMemoryBlock: string;
  bitterMemoryBlock: string;
  episodicMemoryRecall: { block: string };
  repoOperationalBrief: { block: string };
  effortAndStyleBlock: string;
  bitterSelfHelpBlock: string;
  slashCommandCliHintBlock: string;
  planModeBlock: string;
  noSecondInterviewBlock: string;
}

export function buildSystemPrompt({
  isLocalMode,
  localCwd,
  controlDeviceAuthorized,
  enabledSkills,
  agentPrefs,
  workspaceFiles,
  promptMasterBlock,
  skillsPromptBlock,
  autoSkillsBlock,
  mcpPromptBlock,
  workspaceStackBlock,
  deepCodingContextBlock,
  liveScreenContextBlock,
  liveBrowserContextBlock,
  desktopIntelligenceBlock,
  projectInstructions,
  tieredProjectDocs,
  autoMemoryBlock,
  bitterMemoryBlock,
  episodicMemoryRecall,
  repoOperationalBrief,
  effortAndStyleBlock,
  bitterSelfHelpBlock,
  slashCommandCliHintBlock,
  planModeBlock,
  noSecondInterviewBlock,
}: BuildSystemPromptInput) {
  // Unified Single-Brain System Prompt (v0.7.0):
  // Always use Bitter AI's unified core brain in local mode — never swap it out for a blind
  // desktop-only prompt that hides coding, UI references, skills, or memory.
  const systemPrompt = (
    isLocalMode
      ? buildHighIqLocalSystemPrompt({
        localCwd,
        controlDeviceAuthorized,
        hasEnabledSkills: enabledSkills.length > 0,
        autoSubagentsEnabled: agentPrefs.autoSubagentsEnabled,
      })
      : [
        "You are Bitter AI, a focused, pragmatic coding & web-research agent with VISION, LIVE INTERNET, SKILLS, and MCP access.",
        "Keep answers concise and actionable. Respond in the user's language.",
        "Available tools (all execute IMMEDIATELY and AUTOMATICALLY with zero confirmation needed): update_plan, web_search (live internet search), scrape_url (scrape any public webpage/API), list_files, read_file, write_file, run_command, plus any enabled skills and MCP server tools.",
        "NEVER claim you cannot access the internet or see attached images — use web_search/scrape_url for web info and inspect attached images directly.",
        "For multi-step tasks (3-8 steps), commit the full list upfront with update_plan using short, specific user-friendly titles matching the user's language (skip for 1-2 step tasks or Q&A), and update statuses as you progress.",
        `Current workspace files (${workspaceFiles.length}): ${workspaceFiles.map((f) => f.path).join(", ") || "(empty)"}`,
      ].join("\n")
  ) +
    promptMasterBlock +
    skillsPromptBlock +
    autoSkillsBlock +
    mcpPromptBlock +
    workspaceStackBlock +
    deepCodingContextBlock +
    liveScreenContextBlock +
    liveBrowserContextBlock +
    desktopIntelligenceBlock +
    projectInstructions.promptBlock +
    tieredProjectDocs.staticPrefixBlock +
    autoMemoryBlock +
    (bitterMemoryBlock ? `\n\n${bitterMemoryBlock}` : "") +
    (episodicMemoryRecall.block ? `\n\n${episodicMemoryRecall.block}` : "") +
    (repoOperationalBrief.block ? `\n\n${repoOperationalBrief.block}` : "") +
    effortAndStyleBlock +
    bitterSelfHelpBlock +
    slashCommandCliHintBlock +
    planModeBlock +
    noSecondInterviewBlock;

  return { systemPrompt };
}
