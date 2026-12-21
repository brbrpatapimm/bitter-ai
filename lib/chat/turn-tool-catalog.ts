import { buildAgentTools } from "@/lib/chat/tool-definitions";
import { isDirectSimpleCommand } from "@/lib/prompt-master";
import { buildUnifiedStaticToolCatalog, LAZY_MCP_TOOL_THRESHOLD, measureToolCatalogChars, selectToolCatalogStrategy } from "@/lib/token-optimizer";
import { buildBitterSelfHelpBlock, buildSlashCommandCliHintBlock, matchSkillBySlashCommand } from "@/lib/complexity-router";
import {
  hasMultiRoundInterviewContext,
  isExplicitInterviewExit,
  isInteractiveQuestionSkill,
} from "@/lib/skills/runtime-bridge";

interface PrepareTurnCatalogInput {
  mcpBindings: import("@/lib/mcp-client").ActiveMcpToolBinding[];
  isLocalMode: boolean;
  localCwd: string;
  enabledSkills: import("@/lib/skills-store").InstalledSkill[];
  isPlanMode: boolean;
  agentPrefs: import("@/lib/agent-context").AgentPreferences;
  historyRows: ({ id: string; role: string; content: string; tool_calls: unknown; } | { role: string; content: string; tool_calls: null; })[];
  message: string;
  isDesktopControlTurn: boolean;
  controlDeviceAuthorized: boolean;
  modelChain: string[];
}

export function prepareTurnCatalog({
    mcpBindings,
    isLocalMode,
    localCwd,
    enabledSkills,
    isPlanMode,
    agentPrefs,
    historyRows,
    message,
    isDesktopControlTurn,
    controlDeviceAuthorized,
    modelChain,
   }: PrepareTurnCatalogInput) {
  const activeMcpBindings = mcpBindings;
  const useLazyMcpCatalog =
    isLocalMode && activeMcpBindings.length > LAZY_MCP_TOOL_THRESHOLD;

  const fullAgentTools = buildAgentTools(
    isLocalMode,
    localCwd,
    enabledSkills.length > 0,
    useLazyMcpCatalog ? [] : activeMcpBindings,
    isPlanMode ? "plan" : "auto",
    agentPrefs.autoMemoryEnabled,
    useLazyMcpCatalog
  );

  const CONTROL_DEVICE_GATED_TOOLS = new Set(["control_app", "inspect_app_ui"]);

  // Pre-detect direct `/<skill>` invocation so we don't bloat the system prompt with unrelated skills
  const preSlashMatch = /^\/([a-zA-Z0-9_:-]+)(?:\s+([\s\S]*))?$/.exec(message.trim());
  const preSlashCmd = preSlashMatch ? preSlashMatch[1].toLowerCase() : null;
  const directInvokedSkill =
    preSlashCmd &&
    preSlashCmd !== "review" &&
    preSlashCmd !== "research" &&
    preSlashCmd !== "plan" &&
    preSlashCmd !== "compact" &&
    preSlashCmd !== "control-device"
      ? matchSkillBySlashCommand(preSlashCmd, enabledSkills)
      : null;
  const slashCommandCliHintBlock = buildSlashCommandCliHintBlock(
    preSlashCmd,
    directInvokedSkill
  );
  const bitterSelfHelpBlock = buildBitterSelfHelpBlock(message);

  const lastAssistantHadAskUser = (historyRows ?? []).slice(0, 2).some((row) => {
    if (row.role !== "assistant") return false;
    const rawTools = (row as { tool_calls?: unknown }).tool_calls;
    if (!Array.isArray(rawTools)) return false;
    return rawTools.some(
      (t) => t && typeof t === "object" && (t as { kind?: string }).kind === "ask_user"
    );
  });
  const looksLikeQuestionAnswer =
    /^\s*1\.\s+[\s\S]*?(?:→|->)/m.test(message) ||
    /\b(?:approved\.\s*execute|lanjut eksekusi)\b/i.test(message);
  const isActiveInteractiveSkill =
    !isExplicitInterviewExit(message) &&
    (isInteractiveQuestionSkill(directInvokedSkill) ||
      hasMultiRoundInterviewContext(historyRows ?? [], enabledSkills));
  const lockSecondInterview =
    !isDesktopControlTurn &&
    !isActiveInteractiveSkill &&
    (looksLikeQuestionAnswer || lastAssistantHadAskUser);
  const noSecondInterviewBlock = lockSecondInterview
    ? "\n<no_second_interview>\nThe user ALREADY answered your clarifying questions above. DO NOT ask another round of questions — proceed IMMEDIATELY with execution (or output a concise bullet-only plan <=220 words if in Plan Mode).\n</no_second_interview>"
    : isActiveInteractiveSkill
      ? "\n<active_interview_mode>\nAn interactive interview/clarification skill is active. Ask **1 focused question at a time** by calling `ask_user` with 2-5 clickable options (recommended option first with `(Recommended)`) so the floating Question Dock opens. NEVER dump 3-5 questions in plain text at once; wait for the user's answer before moving to the next decision, and only implement once the user confirms.\n</active_interview_mode>"
      : "";

  const isSimpleDirectTurn = !isDesktopControlTurn && isDirectSimpleCommand(message);
  const authorizedFullTools = fullAgentTools.filter((t) => {
    if (t.type !== "function") return true;
    if (!controlDeviceAuthorized && CONTROL_DEVICE_GATED_TOOLS.has(t.function.name)) {
      return false;
    }
    if ((lockSecondInterview || isSimpleDirectTurn) && t.function.name === "ask_user") {
      return false;
    }
    return true;
  });

  // Unified Static Tool Catalog + Lazy MCP (v0.7.0 / v0.11.2):
  // Never hide core or enabled MCP tools via regexes so Bitter keeps 100% autonomous initiative
  // and maximum prefix KV-cache hits, while logging real `toolProfile` & schema telemetry on every turn.
  const agentTools = buildUnifiedStaticToolCatalog(authorizedFullTools, {
    localOnlyPrivacyMode: agentPrefs.localOnlyPrivacyMode,
  });
  const toolStrategy = selectToolCatalogStrategy(modelChain[0]);
  const sentCatalogChars = measureToolCatalogChars(agentTools);
  const lazyMcpDeferredCount = useLazyMcpCatalog ? activeMcpBindings.length : 0;
  // Lazy MCP defers full MCP tool schemas (~420 chars avg per MCP tool) behind `load_mcp_tools`
  const toolSchemaCharsSaved = lazyMcpDeferredCount * 420;
  const allowedAgentToolNames = new Set([
    ...agentTools
      .filter((t): t is Extract<typeof t, { type: "function" }> => t.type === "function")
      .map((t) => t.function.name),
    // Always allow invoking any connected lazy MCP tool directly as well as via `load_mcp_tools`
    ...(useLazyMcpCatalog ? activeMcpBindings.map((b) => b.functionName) : []),
  ]);

  return {
    directInvokedSkill,
    activeMcpBindings,
    useLazyMcpCatalog,
    bitterSelfHelpBlock,
    slashCommandCliHintBlock,
    noSecondInterviewBlock,
    toolStrategy,
    agentTools,
    lazyMcpDeferredCount,
    sentCatalogChars,
    toolSchemaCharsSaved,
    allowedAgentToolNames,
    lockSecondInterview,
   };
}
