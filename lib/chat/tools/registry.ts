import { handleAskUser, handlePresentUiReferences } from "./interaction-tools";
import { handlePresentPlan, handleUpdatePlan } from "./plan-tools";
import { handleDeepResearch, handleWebSearch, handleScrapeUrl, handleReverseImageSearch } from "./research-tools";
import { handleScheduleAutomation, handleManageDevServer, handleReadProjectDoc, handleManageSessionDoc, handleManageEngineeringTasks } from "./workspace-tools";
import { handleConvertPdfToEditablePptx } from "./document-tools";
import { handleInspectImage, handleGenerateImage } from "./image-tools";
import { handleInspectVideo } from "./video-tools";
import { handlePreviewWeb } from "./preview-tool";
import { handleListFiles, handleReadFile, handleSearchCode } from "./fs-read-tools";
import { handleFindSymbol, handleRepoMap, handleFindCallers, handleReadSymbol } from "./code-symbol-tools";
import { handleLspQuery, handleSemanticCodeSearch, handleGetDependencyGraph, handleLspDiagnostics } from "./code-intel-tools";
import { handleGitInspect, handleGitAction } from "./git-tools";
import { handleRunVerification, handleListCheckpoints, handleRollbackCheckpoint } from "./verification-tools";
import { handleBatchEditFiles, handleEditFile } from "./edit-file-tool";
import { handleWriteFile } from "./write-file-tool";
import { handleRunCommand } from "./shell-tools";
import { handleCaptureScreenshot } from "./screenshot-tool";
import { handleCompareScreenshots } from "./compare-screenshots-tool";
import { handleInspectAppUi, handleGetScreenActivity } from "./desktop-tools";
import { handleControlApp } from "./control-app-tool";
import {
  handleControlBrowser,
  handleControlInput,
  handleControlMedia,
  handleControlWindow,
} from "./desktop-split-shim";
import { handleSpawnSubagents, handleMessageSubagent, handleSolveWithTournament } from "./subagent-tools";
import { handleManageHabits, handleSaveMemory, handleManageMemory, handleLearnSkill, handleSessionSearch } from "./memory-tools";
import { handleReadSkill } from "./skill-tools";
import { handleLoadMcpTools, handleMcpTool, handleUnknownTool } from "./mcp-tools";
import type { ToolHandler } from "./context";

const handlers = new Map<string, ToolHandler>([
  ["ask_user", handleAskUser],
  ["present_ui_references", handlePresentUiReferences],
  ["present_plan", handlePresentPlan],
  ["update_plan", handleUpdatePlan],
  ["deep_research", handleDeepResearch],
  ["schedule_automation", handleScheduleAutomation],
  ["web_search", handleWebSearch],
  ["scrape_url", handleScrapeUrl],
  ["reverse_image_search", handleReverseImageSearch],
  ["convert_pdf_to_editable_pptx", handleConvertPdfToEditablePptx],
  ["inspect_image", handleInspectImage],
  ["inspect_video", handleInspectVideo],
  ["preview_web", handlePreviewWeb],
  ["generate_image", handleGenerateImage],
  ["manage_dev_server", handleManageDevServer],
  ["list_files", handleListFiles],
  ["read_file", handleReadFile],
  ["search_code", handleSearchCode],
  ["find_symbol", handleFindSymbol],
  ["repo_map", handleRepoMap],
  ["find_callers", handleFindCallers],
  ["read_symbol", handleReadSymbol],
  ["lsp_query", handleLspQuery],
  ["semantic_code_search", handleSemanticCodeSearch],
  ["get_dependency_graph", handleGetDependencyGraph],
  ["git_inspect", handleGitInspect],
  ["git_action", handleGitAction],
  ["run_verification", handleRunVerification],
  ["list_checkpoints", handleListCheckpoints],
  ["rollback_checkpoint", handleRollbackCheckpoint],
  ["edit_file", handleEditFile],
  ["batch_edit_files", handleBatchEditFiles],
  ["write_file", handleWriteFile],
  ["run_command", handleRunCommand],
  ["capture_screenshot", handleCaptureScreenshot],
  ["compare_screenshots", handleCompareScreenshots],
  ["inspect_app_ui", handleInspectAppUi],
  ["control_app", handleControlApp],
  ["control_browser", handleControlBrowser],
  ["control_window", handleControlWindow],
  ["control_input", handleControlInput],
  ["control_media", handleControlMedia],
  ["get_screen_activity", handleGetScreenActivity],
  ["spawn_subagents", handleSpawnSubagents],
  ["message_subagent", handleMessageSubagent],
  ["solve_with_tournament", handleSolveWithTournament],
  ["read_project_doc", handleReadProjectDoc],
  ["manage_session_doc", handleManageSessionDoc],
  ["manage_engineering_tasks", handleManageEngineeringTasks],
  ["manage_habits", handleManageHabits],
  ["save_memory", handleSaveMemory],
  ["manage_memory", handleManageMemory],
  ["learn_skill", handleLearnSkill],
  ["session_search", handleSessionSearch],
  ["lsp_diagnostics", handleLspDiagnostics],
  ["read_skill", handleReadSkill],
  ["load_mcp_tools", handleLoadMcpTools],
]);

export function resolveToolHandler(name: string, hasMcpBinding: boolean): ToolHandler {
  return handlers.get(name) ?? (hasMcpBinding ? handleMcpTool : handleUnknownTool);
}
