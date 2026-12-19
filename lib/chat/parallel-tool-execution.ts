import { createParallelToolResults } from "./parallel-tool-results";
import type { ParallelToolHandler } from "./parallel-tool-input";
import { scheduleWebSearch, scheduleScrapeUrl, scheduleGenerateImage, scheduleMcp } from "./parallel-web-tasks";
import { scheduleReadFile, scheduleListFiles, scheduleSearchCode, scheduleFindSymbol, scheduleGetDependencyGraph } from "./parallel-file-tasks";
import { scheduleRepoMap, scheduleFindCallers, scheduleReadSymbol, scheduleLspQuery, scheduleSemanticCodeSearch, scheduleGitInspect, scheduleLspDiagnostics } from "./parallel-intel-tasks";
import { collectSafeLeadingParallelCalls, runBoundedParallel } from "@/lib/chat/parallel-tools";
import { PRIVACY_BLOCKED_WEB_TOOLS } from "@/lib/token-optimizer";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

const parallelHandlers = new Map<string, { local: boolean; run: ParallelToolHandler }>([
  ["web_search", { local: false, run: scheduleWebSearch }],
  ["scrape_url", { local: false, run: scheduleScrapeUrl }],
  ["generate_image", { local: true, run: scheduleGenerateImage }],
  ["read_file", { local: true, run: scheduleReadFile }],
  ["list_files", { local: true, run: scheduleListFiles }],
  ["search_code", { local: true, run: scheduleSearchCode }],
  ["find_symbol", { local: true, run: scheduleFindSymbol }],
  ["get_dependency_graph", { local: true, run: scheduleGetDependencyGraph }],
  ["repo_map", { local: true, run: scheduleRepoMap }],
  ["find_callers", { local: true, run: scheduleFindCallers }],
  ["read_symbol", { local: true, run: scheduleReadSymbol }],
  ["lsp_query", { local: true, run: scheduleLspQuery }],
  ["semantic_code_search", { local: true, run: scheduleSemanticCodeSearch }],
  ["git_inspect", { local: true, run: scheduleGitInspect }],
  ["lsp_diagnostics", { local: true, run: scheduleLspDiagnostics }],
]);

interface PreExecuteParallelToolsInput {
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  allowedAgentToolNames: PreparedChatTurn["allowedAgentToolNames"];
  agentPrefs: PreparedChatTurn["agentPrefs"];
  mcpBindingMap: PreparedChatTurn["mcpBindingMap"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  request: Request;
}

export async function preExecuteParallelTools({
  calls,
  allowedAgentToolNames,
  agentPrefs,
  mcpBindingMap,
  canUseLocalFs,
  toolTurn,
  request,
}: PreExecuteParallelToolsInput) {
  const READONLY_MCP_TOOL_RE =
    /^mcp__[^_]+__(?:ping|list_|get_|read_|search_|recall_|find_|check_|script_grep|gc_scan|dump_|decode_)/i;
  const results = createParallelToolResults();

  const safeParallelCalls = collectSafeLeadingParallelCalls(
    calls.filter(
      (c) =>
        allowedAgentToolNames.has(c.name) &&
        (!agentPrefs.localOnlyPrivacyMode || !PRIVACY_BLOCKED_WEB_TOOLS.has(c.name))
    ),
    {
      isReadOnlyMcpTool: (name) =>
        mcpBindingMap.has(name) && READONLY_MCP_TOOL_RE.test(name),
    }
  );
  if (safeParallelCalls.length >= 2) {
    const seenImageSavePaths = new Set<string>();
    const parallelTasks: Array<() => Promise<void>> = [];
    for (const c of safeParallelCalls) {
      let cArgs: Record<string, unknown> = {};
      try {
        cArgs = c.arguments ? JSON.parse(c.arguments) : {};
      } catch {
        cArgs = {};
      }
      const handler = parallelHandlers.get(c.name);
      const input = { ...results, c, cArgs, parallelTasks, seenImageSavePaths, toolTurn, mcpBindingMap };
      if (handler && (!handler.local || canUseLocalFs)) {
        handler.run(input);
      } else if (mcpBindingMap.has(c.name) && READONLY_MCP_TOOL_RE.test(c.name)) {
        scheduleMcp(input);
      }
    }
    if (parallelTasks.length >= 2) {
      await runBoundedParallel(parallelTasks, 6, request.signal);
    }
  }

  return results;
}
