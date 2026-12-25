export const STATIC_READONLY_DEDUPE_TOOLS = new Set([
  "read_file",
  "list_files",
  "search_code",
  "find_symbol",
  "repo_map",
  "find_callers",
  "read_symbol",
  "semantic_code_search",
  "web_search",
  "scrape_url",
]);

export const STATIC_MCP_EXPLORATION_RE =
  /^mcp__[^_]+__(?:get_script_content|get_data_by_code|get_game_info|get_descendants_tree|search_api|search_scripts|read_file|get_script_strings|get_instance_properties|recall_game_memory|script_grep|gc_scan|get_env|get_tagged)$/i;

export const ACTION_OR_MUTATION_TOOL_RE =
  /^(?:write_file|edit_file|run_verification|preview_web|control_app)$|^mcp__[^_]+__(?:write_file|edit_|create_|update_|delete_|execute|eval$|live_reload|fire_remote|send_input|click_|type_|set_)/i;

export const SHELL_READONLY_INSPECT_RE =
  /(?:^|[;(\s=])\s*(?:Get-ChildItem|gci|dir|ls|Get-Content|gc|cat|Select-String|sls|Get-Item|Get-FileHash|Get-Process|Get-CimInstance|Get-ScheduledTask|javap|reg\s+query|node\s+-v|npm\s+-v|npm\s+ls|npm\s+view)\b|\[System\.IO\.File\]::ReadAll(?:Text|Lines|Bytes)|\bnode\s+(?:-e|--eval)\b[\s\S]*?\b(?:readFileSync|readFile|readdirSync)\b|\bpython(?:3)?\s+-c\b[\s\S]*?\b(?:read_text|readlines|open\s*\()/i;

export const TEMP_OR_LOG_FILE_RE = /(?:\.(?:txt|log|out|dump)$|[\\/](?:temp|tmp|logs?)[\\/])/i;

export const READONLY_SHELL_DISCOVERY_RE =
  /(?:^|[;(\s=])\s*(?:Get-ChildItem|gci|dir|ls|Get-Content|gc|cat|Select-String|sls|node\s+-v|npm\s+-v|npm\s+ls|npm\s+view)\b|\[System\.IO\.File\]::ReadAll(?:Text|Lines|Bytes)|\bnode\s+(?:-e|--eval)\b[\s\S]*?\b(?:readFileSync|readFile|readdirSync)\b|\bpython(?:3)?\s+-c\b[\s\S]*?\b(?:read_text|readlines|open\s*\()/i;

export const SHELL_INLINE_SCRIPT_WRITE_RE =
  /\b(?:writeFileSync|writeFile|appendFileSync|unlinkSync|renameSync|mkdirSync|write_text|write_bytes|WriteAllText|WriteAllLines|WriteAllBytes)\b|open\s*\([^)]*,\s*['"][wa]/i;

export const NODE_MODULES_INSPECT_RE =
  /node_modules[\\/].*(?:Get-Content|Select-String|cat|head|tail|require\()/i;

export const SHELL_MUTATION_OR_TEST_RE =
  /\b(npm\s+(?:install|i|ci|test|run\s+(?:build|test|lint|typecheck|dev))|npx\s+(?:tsc|vitest|eslint|jest|next)|vitest|jest|cargo\s+(?:build|test|check)|pytest|git\s+(?:init|add|commit)|New-Item|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|mkdir|Start-Process|Stop-Process|taskkill)\b/i;

export const WEB_SEARCH_RESET_TOOLS = new Set(["deep_research", "write_file", "edit_file", "run_command"]);

export type LoopGuardMode = "edit" | "audit_readonly" | "research" | "debug";

const READONLY_EXPLICIT_RE =
  /\b(?:read-only|read\s+only|jangan\s+edit|tanpa\s+edit|don't\s+edit|do\s+not\s+edit|no\s+edits?|audit|tinjau|review|jelaskan|explain|analisa|analisis|analyze|summarize|ringkas)\b/i;

const EDIT_ACTION_HINT_RE =
  /\b(?:fix|edit|modify|update|patch|refactor|implement|create|write|add|remove|delete|rename|migrate|perbaiki|ubah|editkan|buatkan|tambahkan|hapus|implementasikan)\b/i;

const RESEARCH_INTENT_RE =
  /\b(?:research|riset|search|cari|compare|bandingkan|benchmark|dokumentasi|docs)\b/i;

const DEBUG_INTENT_RE =
  /\b(?:debug|diagnos|investigat|trace|crash|stack\s*trace|error|bug|flaky|timeout|hang)\b/i;

export function classifyLoopGuardMode(message?: string, isPlanMode?: boolean): LoopGuardMode {
  if (isPlanMode) return "audit_readonly";
  const text = (message || "").trim();
  if (!text) return "edit";
  const explicitReadOnly = /\b(?:read-only|read\s+only|jangan\s+edit|tanpa\s+edit|don't\s+edit|do\s+not\s+edit|no\s+edits?)\b/i.test(text);
  if (explicitReadOnly) return "audit_readonly";
  if (READONLY_EXPLICIT_RE.test(text) && !EDIT_ACTION_HINT_RE.test(text)) {
    return RESEARCH_INTENT_RE.test(text) ? "research" : "audit_readonly";
  }
  if (RESEARCH_INTENT_RE.test(text) && !EDIT_ACTION_HINT_RE.test(text)) return "research";
  if (DEBUG_INTENT_RE.test(text) && !EDIT_ACTION_HINT_RE.test(text)) return "debug";
  return "edit";
}

export interface GuardToolCallCheck {
  allowed: boolean;
  reason?:
    | "exact_repeat"
    | "file_churn"
    | "discovery_loop"
    | "media_loop"
    | "search_loop"
    | "web_budget"
    | "exploration_budget";
  message?: string;
}

export type ToolLoopLimits = [
  maxExactRepeats?: number,
  maxFileChurn?: number,
  maxConsecutiveDiscovery?: number,
  maxMediaHuntCalls?: number,
  maxConsecutiveWebSearches?: number,
  maxConsecutivePureReads?: number,
  maxTotalWebCalls?: number,
  maxReadsPerFile?: number,
];

export function extractTargetPathFromArgs(rawArgs: string): string {
  try {
    const parsed = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
    const rawP =
      parsed.path ?? parsed.filePath ?? parsed.file_path ?? parsed.filename ?? parsed.Path;
    return typeof rawP === "string" ? rawP.trim() : "";
  } catch {
    return "";
  }
}

export function extractShellCommandFromArgs(rawArgs: string): string {
  try {
    const parsed = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
    const rawCmd = parsed.command ?? parsed.CommandLine ?? parsed.cmd ?? parsed.script;
    return typeof rawCmd === "string" ? rawCmd.trim() : "";
  } catch {
    return rawArgs;
  }
}
