import { buildLocalReadTools } from "./definitions/local-read";
import { buildDesktopControlTools } from "./definitions/desktop-control";
import "server-only";
import type OpenAI from "openai";
import type { ActiveMcpToolBinding } from "@/lib/mcp-client";
import type { AgentExecutionMode } from "@/lib/types";
import {
  UPDATE_PLAN_TOOL,
  PRESENT_UI_REFERENCES_TOOL,
  PRESENT_PLAN_TOOL,
  ASK_USER_TOOL,
} from "./definitions/planning";
import {
  WEB_SEARCH_TOOL,
  SCRAPE_URL_TOOL,
  REVERSE_IMAGE_SEARCH_TOOL,
  CONVERT_PDF_TO_PPTX_TOOL,
  INSPECT_VIDEO_TOOL,
  PREVIEW_WEB_TOOL,
  GENERATE_IMAGE_TOOL,
  DEEP_RESEARCH_TOOL,
} from "./definitions/web";
import {
  MANAGE_DEV_SERVER_TOOL,
  LOAD_MCP_TOOLS_TOOL,
  READ_SKILL_TOOL,
  SPAWN_SUBAGENTS_TOOL,
  MESSAGE_SUBAGENT_TOOL,
  SOLVE_WITH_TOURNAMENT_TOOL,
  READ_PROJECT_DOC_TOOL,
  MANAGE_SESSION_DOC_TOOL,
  MANAGE_ENGINEERING_TASKS_TOOL,
  LSP_DIAGNOSTICS_TOOL,
  SCHEDULE_AUTOMATION_TOOL,
} from "./definitions/agents";
import {
  MANAGE_HABITS_TOOL,
  SAVE_MEMORY_TOOL,
  MANAGE_MEMORY_TOOL,
  LEARN_SKILL_TOOL,
  SESSION_SEARCH_TOOL,
} from "./definitions/memory";
import {
  buildDesktopCaptureTools,
  buildInspectImageTool,
} from "./definitions/desktop";
import {
  buildLocalGitTools,
  buildEditFileTool,
  buildVerificationTools,
  buildLocalWriteTools,
  buildRemoteWorkspaceTools,
} from "./definitions/workspace";

export interface ToolMetadata {
  category: "fs" | "shell" | "web" | "desktop" | "vision" | "memory" | "plan" | "mcp" | "other";
  readOnly: boolean;
  mutatesFiles: boolean;
  controlsDesktop: boolean;
}

const READ_ONLY_TOOL_NAMES = new Set([
  "read_file",
  "list_files",
  "grep_search",
  "glob_search",
  "search_code",
  "find_symbol",
  "get_dependency_graph",
  "repo_map",
  "find_callers",
  "read_symbol",
  "lsp_query",
  "semantic_code_search",
  "git_inspect",
  "lsp_diagnostics",
  "web_search",
  "scrape_url",
  "deep_research",
  "reverse_image_search",
  "inspect_image",
  "inspect_video",
  "capture_screenshot",
  "inspect_app_ui",
  "get_screen_activity",
  "session_search",
  "load_skill",
  "read_skill",
  "list_checkpoints",
  "preview_web",
  "compare_images",
]);

const FILE_MUTATING_TOOL_NAMES = new Set([
  "write_file",
  "edit_file",
  "rollback_checkpoint",
  "convert_pdf_to_editable_pptx",
  "solve_with_tournament",
]);

const DESKTOP_TOOL_NAMES = new Set([
  "control_app",
  "inspect_app_ui",
  "capture_screenshot",
  "get_screen_activity",
]);

export function getToolMetadata(name: string): ToolMetadata {
  if (name.startsWith("mcp__")) {
    return { category: "mcp", readOnly: false, mutatesFiles: false, controlsDesktop: false };
  }
  const readOnly = READ_ONLY_TOOL_NAMES.has(name);
  const mutatesFiles = FILE_MUTATING_TOOL_NAMES.has(name);
  const controlsDesktop = DESKTOP_TOOL_NAMES.has(name);
  const category: ToolMetadata["category"] =
    controlsDesktop ? "desktop"
    : name === "run_command" || name === "run_verification" || name === "git_action" || name === "start_dev_server" || name === "stop_dev_server" ? "shell"
    : name === "web_search" || name === "scrape_url" || name === "deep_research" || name === "reverse_image_search" ? "web"
    : name === "inspect_image" || name === "inspect_video" || name === "preview_web" || name === "compare_images" || name === "generate_image" ? "vision"
    : name === "manage_memory" || name === "session_search" || name === "distill_skill" || name === "load_skill" ? "memory"
    : name === "update_plan" || name === "ask_user" || name === "present_plan" ? "plan"
    : mutatesFiles ||
        name === "read_file" ||
        name === "list_files" ||
        name === "grep_search" ||
        name === "glob_search" ||
        name === "search_code" ||
        name === "find_symbol" ||
        name === "get_dependency_graph" ||
        name === "repo_map" ||
        name === "find_callers" ||
        name === "read_symbol" ||
        name === "lsp_query" ||
        name === "semantic_code_search" ||
        name === "lsp_diagnostics"
      ? "fs"
    : "other";
  return { category, readOnly, mutatesFiles, controlsDesktop };
}


export function sanitizeToolParameters(raw: unknown): OpenAI.FunctionParameters {
  const cleanNode = (node: unknown, depth = 0): unknown => {
    if (depth > 6 || !node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map((v) => cleanNode(v, depth + 1));
    const rec = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      // Strip JSON Schema meta-keywords that strict OpenAI-compat providers (OVH, Mistral, etc.) reject with 400
      if (
        k === "$schema" ||
        k === "$id" ||
        k === "$defs" ||
        k === "definitions" ||
        k === "additionalProperties" ||
        k === "examples" ||
        k === "title"
      ) {
        continue;
      }
      out[k] = cleanNode(v, depth + 1);
    }
    return out;
  };

  if (!raw || typeof raw !== "object") {
    return { type: "object", properties: {} };
  }
  const cleaned = cleanNode(raw, 0) as Record<string, unknown>;
  if (cleaned.type !== "object") cleaned.type = "object";
  if (!cleaned.properties || typeof cleaned.properties !== "object") {
    cleaned.properties = {};
  }
  return cleaned as OpenAI.FunctionParameters;
}

export function buildAgentTools(
  isLocalMode: boolean,
  localCwd: string,
  hasSkills: boolean,
  mcpBindings: ActiveMcpToolBinding[],
  executionMode: AgentExecutionMode,
  autoMemoryEnabled: boolean,
  hasLazyMcp = false
): OpenAI.Chat.Completions.ChatCompletionTool[] {
  const isPlanMode = executionMode === "plan";
  const mcpToolDefs: OpenAI.Chat.Completions.ChatCompletionTool[] = mcpBindings.map(
    (b) => ({
      type: "function",
      function: {
        name: b.functionName,
        description: `[MCP: ${b.server.name}] ${b.tool.description}`.slice(0, 500),
        parameters: sanitizeToolParameters(b.tool.inputSchema),
      },
    })
  );

  const filterForMode = (tools: OpenAI.Chat.Completions.ChatCompletionTool[]) =>
    isPlanMode
      ? tools.filter(
          (t) =>
            t.type === "function" &&
            t.function.name !== "write_file" &&
            t.function.name !== "edit_file" &&
            t.function.name !== "run_command" &&
            t.function.name !== "git_action" &&
            t.function.name !== "run_verification" &&
            t.function.name !== "rollback_checkpoint" &&
            t.function.name !== "solve_with_tournament" &&
            t.function.name !== "control_app"
        )
      : tools;

  if (isLocalMode) {
    return filterForMode([
      UPDATE_PLAN_TOOL,
      PRESENT_PLAN_TOOL,
      ASK_USER_TOOL,
      PRESENT_UI_REFERENCES_TOOL,
      ...(hasLazyMcp ? [LOAD_MCP_TOOLS_TOOL] : []),
      SPAWN_SUBAGENTS_TOOL,
      MESSAGE_SUBAGENT_TOOL,
      SOLVE_WITH_TOURNAMENT_TOOL,
      DEEP_RESEARCH_TOOL,
      SCHEDULE_AUTOMATION_TOOL,
      WEB_SEARCH_TOOL,
      SCRAPE_URL_TOOL,
      REVERSE_IMAGE_SEARCH_TOOL,
      CONVERT_PDF_TO_PPTX_TOOL,
      INSPECT_VIDEO_TOOL,
      PREVIEW_WEB_TOOL,
      GENERATE_IMAGE_TOOL,
      MANAGE_DEV_SERVER_TOOL,
      SESSION_SEARCH_TOOL,
      LSP_DIAGNOSTICS_TOOL,
      READ_PROJECT_DOC_TOOL,
      MANAGE_SESSION_DOC_TOOL,
      MANAGE_ENGINEERING_TASKS_TOOL,
      ...(autoMemoryEnabled
        ? [SAVE_MEMORY_TOOL, MANAGE_MEMORY_TOOL, MANAGE_HABITS_TOOL, LEARN_SKILL_TOOL]
        : []),
      ...buildDesktopCaptureTools(),
      ...(hasSkills ? [READ_SKILL_TOOL] : []),
      buildInspectImageTool(localCwd),
      ...buildLocalReadTools(localCwd),
      ...buildLocalGitTools(),
      buildEditFileTool(),
      ...buildVerificationTools(),
      ...buildDesktopControlTools(),
      ...buildLocalWriteTools(localCwd),
      // Place external MCP tool schemas AFTER core file/terminal tools so core tools are never truncated
      ...mcpToolDefs,
    ]);
  }

  return filterForMode([
    UPDATE_PLAN_TOOL,
    PRESENT_PLAN_TOOL,
    ASK_USER_TOOL,
    PRESENT_UI_REFERENCES_TOOL,
    SPAWN_SUBAGENTS_TOOL,
    MESSAGE_SUBAGENT_TOOL,
    DEEP_RESEARCH_TOOL,
    SCHEDULE_AUTOMATION_TOOL,
    WEB_SEARCH_TOOL,
    SCRAPE_URL_TOOL,
    REVERSE_IMAGE_SEARCH_TOOL,
    SESSION_SEARCH_TOOL,
    ...(autoMemoryEnabled
      ? [SAVE_MEMORY_TOOL, MANAGE_MEMORY_TOOL, LEARN_SKILL_TOOL]
      : []),
    ...(hasSkills ? [READ_SKILL_TOOL] : []),
    ...buildRemoteWorkspaceTools(),
    ...mcpToolDefs,
  ]);
}
