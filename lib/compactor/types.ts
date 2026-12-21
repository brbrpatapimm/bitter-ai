import {
  totalConversationChars,
  type ChatCompressionMessage,
} from "@/lib/bitter-guards";

export interface DeadEndEntry {
  tool: string;
  target: string;
  reason: string;
}

export interface MicroCompactResult<T extends ChatCompressionMessage> {
  messages: T[];
  compactedCount: number;
  beforeChars: number;
  afterChars: number;
  savedPct: number;
}

export interface SemanticCompactLayerSizes {
  systemHeadChars: number;
  activeStateChars: number;
  summaryChars: number;
  recentTailChars: number;
}

export interface SemanticCompactTelemetry {
  layerSizes: SemanticCompactLayerSizes;
  costTokensEst: number;
  llmDurationMs: number;
  fallbackReason: string | null;
  skippedNoReduction: boolean;
  activeFactsCount: number;
  runningJobsCount: number;
  checkpointsCount: number;
}

export interface SemanticCompactResult<T extends ChatCompressionMessage> {
  messages: T[];
  compacted: boolean;
  usedLlm: boolean;
  droppedGroups: number;
  beforeChars: number;
  afterChars: number;
  savedPct: number;
  deadEndsCount: number;
  summaryBlock: string;
  telemetry?: SemanticCompactTelemetry;
}

export interface ContextBudgetStats {
  usedChars: number;
  maxChars: number;
  estTokens: number;
  maxTokens: number;
  usagePct: number;
  level: "ok" | "warm" | "critical";
}

const MICRO_COMPACTABLE_READ_TOOLS = new Set([
  "read_file", "search_code", "list_files", "find_symbol", "repo_map",
  "find_callers", "read_symbol", "semantic_code_search", "lsp_query",
  "web_search", "scrape_url", "get_dependency_graph", "git_inspect",
]);

const MCP_READONLY_MICRO_COMPACT_RE =
  /^mcp__[a-z0-9_-]+?__(?:get_|list_|read_|search_|find_|dump_|inspect_|check_|recall_|query_|script_grep|gc_scan|describe_|fetch_|browse_|view_|show_|preview_|ping$)/i;

const MCP_MUTATING_EXCLUDE_RE =
  /^mcp__[a-z0-9_-]+?__(?:write_|edit_|create_|update_|delete_|remove_|execute|eval$|live_reload|fire_remote|send_input|click_|type_|set_|inject|launch_)/i;

export function isMicroCompactableReadTool(toolName: string): boolean {
  if (!toolName) return false;
  if (MICRO_COMPACTABLE_READ_TOOLS.has(toolName)) return true;
  return MCP_READONLY_MICRO_COMPACT_RE.test(toolName) && !MCP_MUTATING_EXCLUDE_RE.test(toolName);
}

export function getMsgName(msg: unknown): string {
  if (!msg || typeof msg !== "object") return "";
  const val = (msg as Record<string, unknown>).name;
  return typeof val === "string" ? val : "";
}

export function extractContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part && typeof part === "object" && "text" in part) {
        return typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

const TARGET_ARG_KEYS = [
  "path", "filePath", "file_path", "script", "instance",
  "target", "name", "code", "query", "pattern", "symbol", "command",
] as const;

function extractTargetFromToolArgs(rawArgs: string): string {
  try {
    const parsed = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
    let target = "";
    for (const key of TARGET_ARG_KEYS) {
      const candidate = parsed[key];
      if (typeof candidate === "string" && candidate.trim()) {
        target = candidate.trim().replace(/\s+/g, " ").slice(0, 90);
        break;
      }
    }
    const s = parsed.start_line ?? parsed.startLine;
    const e = parsed.end_line ?? parsed.endLine;
    if (s || e) target = `${target} L${s ?? 1}-${e ?? "end"}`.trim();
    return target;
  } catch {
    return "";
  }
}

export function buildToolCallMetaMap<T extends ChatCompressionMessage>(
  messages: T[]
): Map<string, { name: string; target: string }> {
  const map = new Map<string, { name: string; target: string }>();
  for (const msg of messages) {
    if (msg.role !== "assistant" || !Array.isArray(msg.tool_calls)) continue;
    for (const tc of msg.tool_calls) {
      const id = tc.id;
      const name = tc.function?.name ?? "";
      if (!id || !name) continue;
      map.set(id, { name, target: extractTargetFromToolArgs(tc.function?.arguments || "{}") });
    }
  }
  return map;
}

export function computeContextBudgetStats<T extends ChatCompressionMessage>(
  messages: T[],
  maxChars: number
): ContextBudgetStats {
  const usedChars = totalConversationChars(messages);
  const safeMax = Math.max(8_000, maxChars);
  const usagePct = Math.min(100, Math.round((usedChars / safeMax) * 100));
  const estTokens = Math.round(usedChars / 4);
  const maxTokens = Math.round(safeMax / 4);
  const level: ContextBudgetStats["level"] =
    usagePct >= 82 ? "critical" : usagePct >= 60 ? "warm" : "ok";
  return { usedChars, maxChars: safeMax, estTokens, maxTokens, usagePct, level };
}
