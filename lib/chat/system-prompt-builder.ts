import { buildHighIqLocalSystemPrompt } from "@/lib/harness-iq";
import { computePrefixHash, recordPrefixCacheCheck } from "@/lib/metrics/prefix-cache";

const LIVE_UI_MENTION_RE =
  /\b(?:screen|window|desktop|browser|tab|chrome|brave|edge|firefox|screenshot|monitor|display|ui|layar|jendela|tampilan|klik|click|mouse|scroll|hotkey|keyboard)\b/i;

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
const DYNAMIC_BUDGET_RATIO = 0.25;

interface BuildSystemPromptInput {
  isLocalMode: boolean;
  localCwd: string;
  controlDeviceAuthorized: boolean;
  enabledSkills: import("@/lib/skills-store").InstalledSkill[];
  agentPrefs: Pick<import("@/lib/agent-context").AgentPreferences, "autoSubagentsEnabled">;
  workspaceFiles: { path: string; content: string }[];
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
  goalContractBlock?: string;
  /** Optional turn metadata used for live-context gating, budgeting, and prefix telemetry. */
  message?: string;
  isDesktopControlTurn?: boolean;
  isActiveDesktopContext?: boolean;
  sessionKey?: string;
  maxContextTokens?: number;
}

export interface BuildSystemPromptResult {
  systemPrompt: string;
  zones: {
    staticPrefix: string;
    sessionStable: string;
    volatileTail: string;
  };
  prefixHash: string;
  prefixCacheHit: boolean;
  estimatedTokens: number;
  trimmedBlocks: string[];
}

function estimateTokens(text: string): number {
  return text ? Math.ceil(text.length / 4) : 0;
}

function shouldIncludeLiveContext(input: {
  isDesktopControlTurn?: boolean;
  isActiveDesktopContext?: boolean;
  message?: string;
}): boolean {
  if (input.isDesktopControlTurn || input.isActiveDesktopContext) return true;
  return Boolean(input.message && LIVE_UI_MENTION_RE.test(input.message));
}

function withLeadingBlankLine(text: string): string {
  return text ? `\n\n${text}` : "";
}

interface BudgetedBlock {
  name: string;
  text: string;
  priority: number; // Higher priority is preserved longer when trimming
}

function trimBlocksToBudget(
  zoneB: BudgetedBlock[],
  zoneC: BudgetedBlock[],
  maxDynamicTokens: number
): { zoneBText: string; zoneCText: string; trimmedBlocks: string[] } {
  const activeB = zoneB.map((b) => ({ ...b }));
  const activeC = zoneC.map((b) => ({ ...b }));
  const trimmedBlocks: string[] = [];

  const totalTokens = () =>
    activeB.reduce((sum, b) => sum + estimateTokens(b.text), 0) +
    activeC.reduce((sum, b) => sum + estimateTokens(b.text), 0);

  if (totalTokens() > maxDynamicTokens) {
    // Deterministic priority order: drop volatile lower-priority blocks first (Zone C),
    // then session-stable secondary blocks (Zone B). Zone A is never mutated.
    const candidates = [
      ...activeC.filter((b) => b.text.length > 0),
      ...activeB.filter((b) => b.text.length > 0),
    ].sort((a, b) => a.priority - b.priority);

    for (const target of candidates) {
      if (totalTokens() <= maxDynamicTokens) break;
      const before = estimateTokens(target.text);
      const excess = totalTokens() - maxDynamicTokens;
      if (before <= excess || target.text.length < 160) {
        target.text = "";
        trimmedBlocks.push(target.name);
      } else {
        const keepChars = Math.max(0, (before - excess) * 4 - 24);
        target.text = keepChars > 80 ? `${target.text.slice(0, keepChars).trimEnd()}\n...[trimmed]` : "";
        trimmedBlocks.push(target.name);
      }
    }
  }

  return {
    zoneBText: activeB.map((b) => b.text).join(""),
    zoneCText: activeC.map((b) => b.text).join(""),
    trimmedBlocks,
  };
}

/**
 * Builds the system prompt in 3 strictly ordered zones for maximum LLM prompt-prefix caching:
 *  - Zone A (Pure Static Prefix): core prompt, self-help, static docs, project instructions, skills/MCP catalogs
 *  - Zone B (Session-Stable): workspace stack, effort/style, auto/curated memory, repo operational brief
 *  - Zone C (Turn-Volatile Tail): prompt-master, auto-skills, deep coding context, episodic recall, gated live UI/browser, plan/interview flags
 */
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
  goalContractBlock = "",
  message,
  isDesktopControlTurn,
  isActiveDesktopContext,
  sessionKey,
  maxContextTokens,
}: BuildSystemPromptInput): BuildSystemPromptResult {
  const corePrompt = isLocalMode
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
      ].join("\n");

  // Zone A: Pure Static Prefix (identical hash across turns in the same session)
  const staticPrefix =
    corePrompt +
    bitterSelfHelpBlock +
    tieredProjectDocs.staticPrefixBlock +
    projectInstructions.promptBlock +
    skillsPromptBlock +
    mcpPromptBlock;

  const includeLiveUi = shouldIncludeLiveContext({
    isDesktopControlTurn,
    isActiveDesktopContext,
    message,
  });

  // Zone B: Session-Stable context
  const zoneBBlocks: BudgetedBlock[] = [
    { name: "workspaceStackBlock", text: workspaceStackBlock, priority: 80 },
    { name: "effortAndStyleBlock", text: effortAndStyleBlock, priority: 90 },
    { name: "autoMemoryBlock", text: autoMemoryBlock, priority: 60 },
    { name: "bitterMemoryBlock", text: withLeadingBlankLine(bitterMemoryBlock), priority: 55 },
    { name: "repoOperationalBrief", text: withLeadingBlankLine(repoOperationalBrief.block), priority: 70 },
  ];

  // Zone C: Turn-Volatile Tail (live screen/browser strictly gated to relevant turns)
  const zoneCBlocks: BudgetedBlock[] = [
    { name: "promptMasterBlock", text: promptMasterBlock, priority: 50 },
    { name: "autoSkillsBlock", text: autoSkillsBlock, priority: 65 },
    { name: "deepCodingContextBlock", text: deepCodingContextBlock, priority: 45 },
    { name: "episodicMemoryRecall", text: withLeadingBlankLine(episodicMemoryRecall.block), priority: 40 },
    { name: "liveScreenContextBlock", text: includeLiveUi ? liveScreenContextBlock : "", priority: 20 },
    { name: "liveBrowserContextBlock", text: includeLiveUi ? liveBrowserContextBlock : "", priority: 15 },
    { name: "desktopIntelligenceBlock", text: includeLiveUi ? desktopIntelligenceBlock : "", priority: 30 },
    { name: "slashCommandCliHintBlock", text: slashCommandCliHintBlock, priority: 75 },
    { name: "planModeBlock", text: planModeBlock, priority: 95 },
    { name: "noSecondInterviewBlock", text: noSecondInterviewBlock, priority: 100 },
    { name: "goalContractBlock", text: goalContractBlock, priority: 100 },
  ];

  const budgetTokens = Math.max(
    1_000,
    Math.floor((maxContextTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS) * DYNAMIC_BUDGET_RATIO)
  );
  const { zoneBText, zoneCText, trimmedBlocks } = trimBlocksToBudget(
    zoneBBlocks,
    zoneCBlocks,
    budgetTokens
  );

  const systemPrompt = staticPrefix + zoneBText + zoneCText;
  const cacheInfo = sessionKey
    ? recordPrefixCacheCheck(sessionKey, staticPrefix)
    : { hash: computePrefixHash(staticPrefix), hit: false, stabilityRatio: 1, totalChecks: 0 };

  return {
    systemPrompt,
    zones: {
      staticPrefix,
      sessionStable: zoneBText,
      volatileTail: zoneCText,
    },
    prefixHash: cacheInfo.hash,
    prefixCacheHit: cacheInfo.hit,
    estimatedTokens: estimateTokens(systemPrompt),
    trimmedBlocks,
  };
}
