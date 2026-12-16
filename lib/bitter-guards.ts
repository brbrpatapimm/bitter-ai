import fs from "node:fs";
import path from "node:path";
import { extractCodeSymbolManifest } from "@/lib/efficiency-engine";

/**
 * Prevents write_file from accidentally wiping or truncating an existing large file.
 */
export function validateDestructiveOverwrite(options: {
  targetPath: string;
  existingContent: string;
  proposedContent: string;
}): { allowed: boolean; reason?: string } {
  const { targetPath, existingContent, proposedContent } = options;
  if (!existingContent) {
    return { allowed: true };
  }
  const existingLines = existingContent.split(/\r?\n/).length;
  const existingChars = existingContent.length;
  if (existingContent.trim().length > 0 && proposedContent.trim().length === 0) {
    return {
      allowed: false,
      reason: `DESTRUCTIVE OVERWRITE BLOCKED: Cannot wipe existing file "${targetPath}" (${existingLines} lines) to empty. Use edit_file for surgical edits.`,
    };
  }
  if (existingLines < 40 && existingChars < 1200) {
    return { allowed: true };
  }
  if (proposedContent.length < existingChars * 0.35) {
    return {
      allowed: false,
      reason: `DESTRUCTIVE OVERWRITE BLOCKED: write_file would truncate "${targetPath}" from ${existingChars} chars to ${proposedContent.length} chars (>65% loss). Use edit_file for targeted changes.`,
    };
  }
  return { allowed: true };
}

/**
 * Prevents burning thousands of slow output tokens by rewriting large existing files
 * in full via `write_file` when surgical `edit_file` diffs should be used instead.
 */
export function validateFullFileRewriteGuard(options: {
  targetPath: string;
  existingContent: string;
  proposedContent: string;
  priorWritesToPath?: number;
  wasReadInTurn?: boolean;
}): { allowed: boolean; reason?: string } {
  const {
    targetPath,
    existingContent,
    priorWritesToPath = 0,
    wasReadInTurn,
  } = options;
  if (!existingContent) return { allowed: true };
  const existingLines = existingContent.split(/\r?\n/).length;
  const existingChars = existingContent.length;
  if (wasReadInTurn === false && (existingLines >= 40 || existingChars >= 1_200)) {
    return {
      allowed: false,
      reason: `READ BEFORE OVERWRITE: "${targetPath}" already exists (${existingLines} lines) and was not read in this turn. Call read_file("${targetPath}") first, then use edit_file for targeted updates instead of rewriting from memory.`,
    };
  }
  if (existingLines < 80 && existingChars < 3_500) {
    return { allowed: true };
  }
  if (existingLines >= 120 || (priorWritesToPath >= 1 && existingLines >= 80)) {
    return {
      allowed: false,
      reason: `SURGICAL EDIT REQUIRED (TOKEN & SPEED GUARD): "${targetPath}" already exists (${existingLines} lines). Do NOT rewrite the full file with write_file — use edit_file(path, edits=[{target, replacement}]) for targeted diffs (5x faster & 90% fewer output tokens).`,
    };
  }
  return { allowed: true };
}

const STATIC_READONLY_DEDUPE_TOOLS = new Set([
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

const STATIC_MCP_EXPLORATION_RE =
  /^mcp__[^_]+__(?:get_script_content|get_data_by_code|get_game_info|get_descendants_tree|search_api|search_scripts|read_file|get_script_strings|get_instance_properties|recall_game_memory|script_grep|gc_scan|get_env|get_tagged)$/i;

const ACTION_OR_MUTATION_TOOL_RE =
  /^(?:write_file|edit_file|run_verification|preview_web|control_app)$|^mcp__[^_]+__(?:write_file|edit_|create_|update_|delete_|execute|eval$|live_reload|fire_remote|send_input|click_|type_|set_)/i;

const SHELL_READONLY_INSPECT_RE =
  /(?:^|[;(\s=])\s*(?:Get-ChildItem|gci|dir|ls|Get-Content|gc|cat|Select-String|sls|Get-Item|Get-FileHash|Get-Process|Get-CimInstance|Get-ScheduledTask|javap|reg\s+query|node\s+-v|npm\s+-v|npm\s+ls|npm\s+view)\b|\[System\.IO\.File\]::ReadAll(?:Text|Lines|Bytes)|\bnode\s+(?:-e|--eval)\b[\s\S]*?\b(?:readFileSync|readFile|readdirSync)\b|\bpython(?:3)?\s+-c\b[\s\S]*?\b(?:read_text|readlines|open\s*\()/i;

const TEMP_OR_LOG_FILE_RE =
  /(?:\.(?:txt|log|out|dump)$|[\\/](?:temp|tmp|logs?)[\\/])/i;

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

const READONLY_SHELL_DISCOVERY_RE =
  /(?:^|[;(\s=])\s*(?:Get-ChildItem|gci|dir|ls|Get-Content|gc|cat|Select-String|sls|node\s+-v|npm\s+-v|npm\s+ls|npm\s+view)\b|\[System\.IO\.File\]::ReadAll(?:Text|Lines|Bytes)|\bnode\s+(?:-e|--eval)\b[\s\S]*?\b(?:readFileSync|readFile|readdirSync)\b|\bpython(?:3)?\s+-c\b[\s\S]*?\b(?:read_text|readlines|open\s*\()/i;
const SHELL_INLINE_SCRIPT_WRITE_RE =
  /\b(?:writeFileSync|writeFile|appendFileSync|unlinkSync|renameSync|mkdirSync|write_text|write_bytes|WriteAllText|WriteAllLines|WriteAllBytes)\b|open\s*\([^)]*,\s*['"][wa]/i;
const NODE_MODULES_INSPECT_RE =
  /node_modules[\\/].*(?:Get-Content|Select-String|cat|head|tail|require\()/i;
const SHELL_MUTATION_OR_TEST_RE =
  /\b(npm\s+(?:install|i|ci|test|run\s+(?:build|test|lint|typecheck|dev))|npx\s+(?:tsc|vitest|eslint|jest|next)|vitest|jest|cargo\s+(?:build|test|check)|pytest|git\s+(?:init|add|commit)|New-Item|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|mkdir|Start-Process|Stop-Process|taskkill)\b/i;

/**
 * Prevents repetitive identical tool invocations, excessive churn editing the same file,
 * or endless read-only shell discovery loops (`Get-ChildItem` / `Get-Content` spam).
 */
export class ToolLoopBreaker {
  private exactCounts = new Map<string, number>();
  private writeCounts = new Map<string, number>();
  private readsPerFile = new Map<string, number>();
  private consecutiveShellDiscovery = 0;
  private consecutiveShellFileReads = 0;
  private consecutivePureReads = 0;
  private consecutiveListFiles = 0;
  private mediaHuntCalls = 0;
  private consecutiveWebSearches = 0;
  private totalWebCalls = 0;
  private readonly maxExactRepeats: number;
  private readonly maxFileChurn: number;
  private readonly maxConsecutiveDiscovery: number;
  private readonly maxMediaHuntCalls: number;
  private readonly maxConsecutiveWebSearches: number;
  private readonly maxConsecutivePureReads: number;
  private readonly maxTotalWebCalls: number;
  private readonly maxReadsPerFile: number;

  constructor(
    maxExactRepeats = 3,
    maxFileChurn = 12,
    maxConsecutiveDiscovery = 4,
    maxMediaHuntCalls = 6,
    maxConsecutiveWebSearches = 8,
    maxConsecutivePureReads = 14,
    maxTotalWebCalls = 14,
    maxReadsPerFile = 6
  ) {
    this.maxExactRepeats = maxExactRepeats;
    this.maxFileChurn = maxFileChurn;
    this.maxConsecutiveDiscovery = maxConsecutiveDiscovery;
    this.maxMediaHuntCalls = maxMediaHuntCalls;
    this.maxConsecutiveWebSearches = maxConsecutiveWebSearches;
    this.maxConsecutivePureReads = maxConsecutivePureReads;
    this.maxTotalWebCalls = maxTotalWebCalls;
    this.maxReadsPerFile = maxReadsPerFile;
  }

  getWebCallCount(): number {
    return this.totalWebCalls;
  }

  private resetVerificationRepeatCounts(): void {
    for (const key of Array.from(this.exactCounts.keys())) {
      if (
        key.startsWith("preview_web::") ||
        key.startsWith("run_verification::") ||
        key.startsWith("lsp_diagnostics::") ||
        key.startsWith("read_file::") ||
        key.startsWith("list_files::") ||
        key.startsWith("search_code::") ||
        /^mcp__[^_]+__(?:execute(?:_file)?|live_reload|get_console_output|dump_visible_ui|screenshot_window|get_script_content|get_data_by_code|read_file|get_descendants_tree)::/i.test(
          key
        )
      ) {
        this.exactCounts.delete(key);
      }
    }
  }

  checkAndRecord(toolName: string, rawArgs: string, resolvedTargetPath?: string): GuardToolCallCheck {
    const normalizedArgs = this.normalizeArgs(rawArgs);
    const exactKey = `${toolName}::${normalizedArgs}`;
    const nextExact = (this.exactCounts.get(exactKey) ?? 0) + 1;
    this.exactCounts.set(exactKey, nextExact);

    const isWebResearchTool = toolName === "web_search" || toolName === "scrape_url";
    const isStaticReadOnly =
      STATIC_READONLY_DEDUPE_TOOLS.has(toolName) || STATIC_MCP_EXPLORATION_RE.test(toolName);
    const effectiveExactLimit = isStaticReadOnly ? 1 : this.maxExactRepeats;

    if (nextExact > effectiveExactLimit) {
      return {
        allowed: false,
        reason: "exact_repeat",
        message: isStaticReadOnly
          ? `ALREADY_IN_CONTEXT: '${toolName}' was already called with identical arguments in this turn. Reuse the earlier result already in context instead of wasting tokens re-fetching it — proceed to edit, eval, synthesize, or inspect a different target.`
          : `LOOP BREAKER: Tool '${toolName}' was called ${nextExact} times with identical arguments. Stop repeating the exact same call and inspect what already succeeded or switch strategy.`,
      };
    }

    // Per-file total read_file cap (catches paging through the same file with different line ranges 20+ times)
    if (toolName === "read_file") {
      let targetPathForCap = resolvedTargetPath || "";
      if (!targetPathForCap) {
        try {
          const parsed = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
          const rawP =
            parsed.path ?? parsed.filePath ?? parsed.file_path ?? parsed.filename ?? parsed.Path;
          if (typeof rawP === "string") targetPathForCap = rawP.trim();
        } catch {
          // ignore
        }
      }
      if (targetPathForCap) {
        const normReadPath = path.normalize(targetPathForCap).toLowerCase();
        const perFileCap = TEMP_OR_LOG_FILE_RE.test(normReadPath)
          ? Math.min(this.maxReadsPerFile, 4)
          : this.maxReadsPerFile;
        const nextFileReads = (this.readsPerFile.get(normReadPath) ?? 0) + 1;
        if (nextFileReads > perFileCap) {
          return {
            allowed: false,
            reason: "exploration_budget",
            message: `FILE READ CAP REACHED: You already read "${targetPathForCap}" ${perFileCap} times without editing it. Stop paging sequentially with read_file — use search_code(query=..., path="${targetPathForCap}") to jump straight to the exact symbol/line, or immediately apply your edit/command now.`,
          };
        }
        this.readsPerFile.set(normReadPath, nextFileReads);
      }
    }

    // Web research pacing & total call cap (prevents 40-call web_search <-> scrape_url loops on Q&A)
    if (isWebResearchTool) {
      if (toolName === "web_search") {
        if (this.consecutiveWebSearches + 1 > this.maxConsecutiveWebSearches) {
          return {
            allowed: false,
            reason: "search_loop",
            message: `LOOP BREAKER: You have run ${this.consecutiveWebSearches + 1} consecutive \`web_search\` queries without opening or reading any source page. Stop repeating search query tweaks — immediately call \`scrape_url\` on the best URL(s) already returned or synthesize your verified findings now.`,
          };
        }
      }
      if (this.totalWebCalls + 1 > this.maxTotalWebCalls) {
        return {
          allowed: false,
          reason: "web_budget",
          message: `WEB RESEARCH BUDGET REACHED (${this.totalWebCalls}/${this.maxTotalWebCalls} web_search/scrape_url calls used in this turn). You already have ample verified web evidence in context — STOP searching or scraping more URLs and immediately write your concise, cited final answer now.`,
        };
      }
      this.totalWebCalls += 1;
      if (toolName === "web_search") {
        this.consecutiveWebSearches += 1;
      } else {
        this.consecutiveWebSearches = 0;
      }
      return { allowed: true };
    }

    if (ACTION_OR_MUTATION_TOOL_RE.test(toolName)) {
      this.consecutivePureReads = 0;
      this.consecutiveListFiles = 0;
      if (/^mcp__[^_]+__(?:write_file|edit_|execute|eval$|live_reload|fire_remote)/i.test(toolName)) {
        this.resetVerificationRepeatCounts();
      }
    } else if (toolName === "list_files") {
      this.consecutiveListFiles += 1;
      this.consecutivePureReads += 1;
      if (this.consecutiveListFiles > 3) {
        return {
          allowed: false,
          reason: "exploration_budget",
          message: `EXPLORATION GUARD: You have called 'list_files' ${this.consecutiveListFiles} times in a row without taking action. You already know the workspace layout — immediately read the exact file, apply edit_file, or run verification.`,
        };
      }
    } else if (isStaticReadOnly) {
      this.consecutivePureReads += 1;
      if (this.consecutivePureReads > this.maxConsecutivePureReads) {
        return {
          allowed: false,
          reason: "exploration_budget",
          message: `EXPLORATION BUDGET REACHED (${this.consecutivePureReads} consecutive read-only calls without any edit/eval/command). Stop reading more files/scripts right now — synthesize what you already found and immediately apply your edit, run eval/test, or report your findings.`,
        };
      }
    }

    if (
      toolName === "deep_research" ||
      toolName === "write_file" ||
      toolName === "edit_file" ||
      toolName === "run_command"
    ) {
      this.consecutiveWebSearches = 0;
    }

    if (toolName === "run_command") {
      let cmdStr = "";
      try {
        const parsed = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
        const rawCmd = parsed.command ?? parsed.CommandLine ?? parsed.cmd ?? parsed.script;
        cmdStr = typeof rawCmd === "string" ? rawCmd.trim() : "";
      } catch {
        cmdStr = rawArgs;
      }
      const isNodeModulesInspect =
        NODE_MODULES_INSPECT_RE.test(cmdStr) ||
        (/node_modules[\\/]/i.test(cmdStr) && READONLY_SHELL_DISCOVERY_RE.test(cmdStr));
      const isPythonScriptRun = /\bpython(?:3)?\b/i.test(cmdStr) && !/\bpython(?:3)?\s+-c\b/i.test(cmdStr);
      const isMutatingCommand =
        SHELL_MUTATION_OR_TEST_RE.test(cmdStr) ||
        SHELL_INLINE_SCRIPT_WRITE_RE.test(cmdStr) ||
        isPythonScriptRun;
      const isReadOnlyInspectCmd =
        Boolean(cmdStr) &&
        (SHELL_READONLY_INSPECT_RE.test(cmdStr) || isNodeModulesInspect) &&
        !isMutatingCommand;

      if (isReadOnlyInspectCmd) {
        this.consecutivePureReads += 1;
        if (this.consecutivePureReads > this.maxConsecutivePureReads) {
          return {
            allowed: false,
            reason: "exploration_budget",
            message: `EXPLORATION BUDGET REACHED (${this.consecutivePureReads} consecutive read/inspection calls without editing or testing). Stop running more read-only inspections — synthesize your root cause and immediately apply your edit/fix or report your verified findings.`,
          };
        }
      } else {
        this.consecutivePureReads = 0;
        this.consecutiveListFiles = 0;
      }

      if (
        cmdStr &&
        (READONLY_SHELL_DISCOVERY_RE.test(cmdStr) || isNodeModulesInspect) &&
        !isMutatingCommand
      ) {
        this.consecutiveShellDiscovery += 1;
        const isReReadingFile =
          /\b(?:Get-Content|gc|cat|readFileSync|readFile|ReadAllText|ReadAllLines|read_text)\b|python(?:3)?\s+-c\b[\s\S]*?\bopen\s*\(/i.test(
            cmdStr
          );
        if (isReReadingFile && !isNodeModulesInspect) {
          this.consecutiveShellFileReads += 1;
        }
        const hitFileReadLimit = isReReadingFile && !isNodeModulesInspect && this.consecutiveShellFileReads > 2;
        const limit = isNodeModulesInspect ? 3 : this.maxConsecutiveDiscovery;
        if (hitFileReadLimit || this.consecutiveShellDiscovery > limit) {
          const countShown = hitFileReadLimit
            ? this.consecutiveShellFileReads
            : this.consecutiveShellDiscovery;
          return {
            allowed: false,
            reason: "discovery_loop",
            message: isNodeModulesInspect
              ? `LOOP BREAKER: You have inspected internal \`node_modules\` files ${this.consecutiveShellDiscovery} times in a row. Stop dissecting third-party internals — immediately fix this at the app/dependency-version layer (e.g. pin a proven stable LTS package version like \`next@15.5.12\` + \`typescript@5.8.3\`, or adjust project config) and re-run the build.`
              : isReReadingFile
                ? `LOOP BREAKER: You have run ${countShown} consecutive shell file-read commands (\`Get-Content\`/\`node -e readFileSync\`/\`python -c open\`/\`ReadAllText\`). Stop dumping files through the shell — use \`read_file(path, start_line, end_line)\` only if needed, and immediately apply your changes with batch \`edit_file(path, edits=[...])\` now.`
                : `LOOP BREAKER: You have executed ${this.consecutiveShellDiscovery} consecutive read-only shell listing/inspection commands without making progress. You already know the workspace files — stop re-listing directories and immediately write/edit the missing files or run tests/build.`,
          };
        }
      } else {
        this.consecutiveShellDiscovery = 0;
        this.consecutiveShellFileReads = 0;
      }
    } else if (toolName === "write_file" || toolName === "edit_file") {
      this.consecutiveShellDiscovery = 0;
      this.consecutiveShellFileReads = 0;
      this.mediaHuntCalls = Math.max(0, this.mediaHuntCalls - 3);
      if (resolvedTargetPath) {
        this.readsPerFile.delete(path.normalize(resolvedTargetPath).toLowerCase());
      }
      this.resetVerificationRepeatCounts();
    } else if (
      toolName === "preview_web" ||
      toolName === "run_verification" ||
      /^mcp__[^_]+__(?:execute(?:_file)?|live_reload|eval|start_job)$/.test(toolName)
    ) {
      // Visual, build, or live runtime testing between edits represents real iterative polish, not blind churn
      for (const [p, count] of Array.from(this.writeCounts.entries())) {
        this.writeCounts.set(p, Math.max(0, count - 2));
      }
    } else if (toolName === "generate_image" || toolName === "inspect_image") {
      this.mediaHuntCalls += 1;
      if (this.mediaHuntCalls > this.maxMediaHuntCalls) {
        return {
          allowed: false,
          reason: "media_loop",
          message: `LOOP BREAKER: You have already run ${this.mediaHuntCalls} image generation/inspection calls in this turn. Stop hunting for more photos — use the best local visual assets you already have and immediately build/edit your code and verify with \`preview_web\`.`,
        };
      }
    }

    if ((toolName === "edit_file" || toolName === "write_file") && resolvedTargetPath) {
      const normPath = path.normalize(resolvedTargetPath).toLowerCase();
      const nextWrites = (this.writeCounts.get(normPath) ?? 0) + 1;
      this.writeCounts.set(normPath, nextWrites);

      if (nextWrites > this.maxFileChurn) {
        return {
          allowed: false,
          reason: "file_churn",
          message: `LOOP BREAKER: '${resolvedTargetPath}' has been modified ${nextWrites} times in this turn. Combine remaining edits into ONE atomic batch \`edit_file(path, edits=[...])\` call or verify with \`preview_web\`.`,
        };
      }
    }

    return { allowed: true };
  }

  private normalizeArgs(rawArgs: string): string {
    const trimmed = rawArgs.trim();
    if (!trimmed) return "{}";
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return JSON.stringify(parsed);
    } catch {
      return trimmed;
    }
  }
}

/**
 * Returns true when an agent step emitted a substantive visible answer alongside ONLY `update_plan`
 * tool call(s) (e.g. a complete audit report + marking plan steps done). Preserving this text prevents
 * infinite wipe -> rewrite loops.
 */
export function isSubstantiveReplyWithPlanOnly(
  calls: Array<{ name: string }>,
  visibleText: string
): boolean {
  if (calls.length === 0) return false;
  if (!calls.every((c) => c.name === "update_plan")) return false;
  return visibleText.trim().length >= 80;
}

/**
 * Computes a normalized prefix signature for long assistant drafts (>= 180 chars) so repeated
 * identical drafts emitted alongside tool calls across steps are detected and terminated immediately.
 */
export function computeDraftSignature(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim().toLowerCase();
  if (normalized.length < 180) return "";
  return normalized.slice(0, 180);
}

export interface FilePathVerificationResult {
  unverifiedPaths: string[];
  checkedCount: number;
}

const PLACEHOLDER_PATH_TOKENS = ["<", ">", "...", "*", "xxx", "foo", "bar", "example"];
const PROPOSED_LINE_PATTERN = /\b(will create|new file|create file|save as|would create|proposed|example path)\b/i;

const KNOWN_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".md",
  ".css",
  ".scss",
  ".html",
  ".rs",
  ".toml",
  ".yaml",
  ".yml",
  ".py",
  ".sh",
  ".ps1",
  ".sql",
  ".txt",
  ".env",
]);

function isLikelyFilePathCandidate(raw: string): boolean {
  const token = raw.trim().replace(/^["'`(]+|["'`),:;!?]+$/g, "");
  if (!token || token.length < 3 || token.length > 220) return false;
  if (token.startsWith("http://") || token.startsWith("https://") || token.startsWith("file://")) {
    return false;
  }
  const lower = token.toLowerCase();
  if (PLACEHOLDER_PATH_TOKENS.some((p) => lower.includes(p))) return false;
  if (!token.includes("/") && !token.includes("\\")) return false;
  if (token.startsWith("/") && !/^\/[a-zA-Z0-9._-]+\//.test(token)) return false;

  // Exclude package imports like @scope/pkg or react/jsx-runtime unless they have a real file extension
  const ext = path.extname(token).toLowerCase();
  const hasKnownExt = KNOWN_EXTENSIONS.has(ext);
  const looksWindowsAbs = /^[a-zA-Z]:[\\/]/.test(token);
  const looksRelWorkspacePath =
    /^(?:\.\.?[\\/])?(?:app|lib|components|scripts|src|src-tauri|public|docs|tests?|pages|api)[\\/]/.test(
      token
    );

  return hasKnownExt || looksWindowsAbs || looksRelWorkspacePath;
}

/**
 * Extracts file path references in backticks or explicit path tokens from a draft assistant response
 * and returns any non-placeholder paths that do not exist under localCwd.
 */
export function verifyResponseFilePaths(
  responseText: string,
  localCwd: string
): FilePathVerificationResult {
  if (!responseText.trim() || !localCwd.trim()) {
    return { unverifiedPaths: [], checkedCount: 0 };
  }

  const lines = responseText.split(/\r?\n/);
  const seen = new Set<string>();
  const unverifiedPaths: string[] = [];
  let inCodeBlock = false;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;
    if (PROPOSED_LINE_PATTERN.test(line)) continue;

    const candidates = new Set<string>();
    const backtickMatches = line.matchAll(/`([^`\r\n]+)`/g);
    for (const match of backtickMatches) {
      if (match[1]) candidates.add(match[1]);
    }

    const barePathMatches = line.matchAll(
      /(?:^|[\s(])((?:[a-zA-Z]:[\\/][^\s`'"()<>]+)|(?:(?:\.\.?[\\/])?(?:[a-zA-Z0-9._-]+[\\/])+[a-zA-Z0-9._-]+\.[a-zA-Z0-9]{1,8}))/g
    );
    for (const match of barePathMatches) {
      if (match[1]) candidates.add(match[1]);
    }

    let childDirsCache: string[] | null = null;
    const existsInWorkspaceOrChildRepo = (relOrAbs: string): boolean => {
      const direct = path.isAbsolute(relOrAbs)
        ? path.normalize(relOrAbs)
        : path.resolve(localCwd, relOrAbs);
      if (fs.existsSync(direct)) return true;
      if (path.isAbsolute(relOrAbs)) return false;

      // Also accept repo-relative paths inside a 1-level cloned project subfolder (e.g. Clone SMP 24/Website-SMPN24padang/src/...)
      if (childDirsCache === null) {
        try {
          childDirsCache = fs
            .readdirSync(localCwd, { withFileTypes: true })
            .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
            .slice(0, 12)
            .map((d) => path.join(localCwd, d.name));
        } catch {
          childDirsCache = [];
        }
      }
      for (const subDir of childDirsCache) {
        if (fs.existsSync(path.resolve(subDir, relOrAbs))) return true;
      }
      return false;
    };

    for (const candidate of candidates) {
      const cleaned = candidate.trim().replace(/^["'`(]+|["'`),:;!?]+$/g, "");
      if (!isLikelyFilePathCandidate(cleaned)) continue;
      if (seen.has(cleaned)) continue;
      seen.add(cleaned);

      if (!existsInWorkspaceOrChildRepo(cleaned)) {
        unverifiedPaths.push(cleaned);
      }
    }
  }

  return {
    unverifiedPaths,
    checkedCount: seen.size,
  };
}

export interface ChatCompressionMessage {
  role: string;
  content?: string | null;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  [key: string]: unknown;
}

function estimateMessageChars(msg: ChatCompressionMessage): number {
  let chars = typeof msg.content === "string" ? msg.content.length : 0;
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      chars += (tc.function?.name?.length ?? 0) + (tc.function?.arguments?.length ?? 0) + 24;
    }
  }
  return chars + 20;
}

export function totalConversationChars(messages: ChatCompressionMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageChars(m);
  }
  return total;
}

function compactToolCallArguments(name: string, rawArgs: string): string {
  if (!rawArgs || rawArgs.length <= 700) return rawArgs;
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return rawArgs;
    }
    const slim: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        typeof v === "string" &&
        v.length > 360 &&
        (k === "content" || k === "replacement" || k === "target" || k === "old_text" || k === "new_text")
      ) {
        const pathLabel = typeof parsed.path === "string" ? parsed.path : name;
        const symManifest =
          k === "content" || k === "replacement" || k === "new_text"
            ? extractCodeSymbolManifest(v, typeof parsed.path === "string" ? parsed.path : undefined)
            : "";
        slim[k] = symManifest
          ? `[pruned ${v.length} chars already applied to ${pathLabel} | symbols: ${symManifest}]`
          : `[pruned ${v.length} chars already applied to ${pathLabel}]`;
      } else if (typeof v === "string" && v.length > 600) {
        slim[k] = `${v.slice(0, 240)}... [pruned ${v.length - 240} chars]`;
      } else {
        slim[k] = v;
      }
    }
    const out = JSON.stringify(slim);
    return out.length < rawArgs.length ? out : rawArgs;
  } catch {
    return rawArgs;
  }
}

function summarizeToolCallForDigest(tc: {
  function?: { name?: string; arguments?: string };
}): string {
  const name = tc.function?.name ?? "tool";
  const rawArgs = tc.function?.arguments ?? "";
  try {
    const parsed = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
    const targetPath =
      typeof parsed.path === "string"
        ? parsed.path
        : typeof parsed.file === "string"
          ? parsed.file
          : "";
    if (targetPath) return `${name}(${targetPath})`;
    if (typeof parsed.command === "string" && parsed.command.trim()) {
      return `${name}(${parsed.command.replace(/\s+/g, " ").trim().slice(0, 48)})`;
    }
    if (typeof parsed.query === "string" && parsed.query.trim()) {
      return `${name}("${parsed.query.trim().slice(0, 40)}")`;
    }
  } catch {
    // Fall through to bare tool name
  }
  return name;
}

/**
 * Compresses conversation history in two phases without creating orphaned tool responses:
 * - Phase A: prune oversized older tool outputs (>1000 chars) AND oversized older write/edit
 *   tool-call arguments (>700 chars) while preserving exact file paths and the recent tail.
 * - Phase B: group middle assistant(tool_calls)+tool runs into an atomic digest note that
 *   retains an explicit manifest of created/edited file paths so the model never suffers amnesia.
 */
export function compressConversationHistory<T extends ChatCompressionMessage>(
  messages: T[],
  maxChars = 64_000
): T[] {
  if (messages.length === 0 || totalConversationChars(messages) <= maxChars) {
    return messages;
  }

  const working: T[] = messages.map((m) => ({ ...m }));
  const protectedTailStart = Math.max(1, working.length - 6);

  // Phase A: Prune older tool outputs (>1000 chars) AND older bulky write/edit tool_call args (>700 chars)
  for (let i = 1; i < protectedTailStart; i++) {
    const msg = working[i];
    if (msg.role === "tool" && typeof msg.content === "string" && msg.content.length > 1000) {
      const head = msg.content.slice(0, 420);
      const tail = msg.content.slice(-180);
      working[i] = {
        ...msg,
        content: `${head}\n... [truncated ${msg.content.length - 600} chars by context compressor] ...\n${tail}`,
      };
    } else if (msg.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      let changed = false;
      const compactedCalls = msg.tool_calls.map((tc) => {
        const origArgs = tc.function?.arguments ?? "";
        const nextArgs = compactToolCallArguments(tc.function?.name ?? "", origArgs);
        if (nextArgs !== origArgs) {
          changed = true;
          return {
            ...tc,
            function: {
              ...tc.function,
              arguments: nextArgs,
            },
          };
        }
        return tc;
      });
      if (changed) {
        working[i] = {
          ...msg,
          tool_calls: compactedCalls,
        };
      }
    }
  }

  if (totalConversationChars(working) <= maxChars) {
    return working;
  }

  // Phase B: Build atomic groups so an assistant(tool_calls) and its matching tool results move together
  const systemHead = working[0]?.role === "system" ? [working[0]] : [];
  const startIdx = systemHead.length;

  interface AtomicGroup {
    items: T[];
    chars: number;
  }

  const groups: AtomicGroup[] = [];
  let idx = startIdx;
  while (idx < working.length) {
    const cur = working[idx];
    if (cur.role === "assistant" && Array.isArray(cur.tool_calls) && cur.tool_calls.length > 0) {
      const callIds = new Set(cur.tool_calls.map((c) => c.id));
      const items: T[] = [cur];
      let j = idx + 1;
      while (j < working.length && working[j].role === "tool") {
        const tcId = working[j].tool_call_id;
        if (tcId && !callIds.has(tcId)) break;
        items.push(working[j]);
        j++;
      }
      groups.push({ items, chars: totalConversationChars(items) });
      idx = j;
    } else if (cur.role === "tool") {
      // Orphaned tool call from prior history gets absorbed cleanly
      groups.push({ items: [cur], chars: estimateMessageChars(cur) });
      idx++;
    } else {
      groups.push({ items: [cur], chars: estimateMessageChars(cur) });
      idx++;
    }
  }

  if (groups.length <= 2) {
    return working;
  }

  // Keep the most recent groups (tail) intact inside budget
  const systemChars = totalConversationChars(systemHead);
  const keptTail: AtomicGroup[] = [];
  let tailChars = 0;
  const tailBudget = Math.max(
    Math.min(2000, Math.floor(maxChars * 0.7)),
    maxChars - systemChars - 1200
  );

  for (let g = groups.length - 1; g >= 0; g--) {
    const grp = groups[g];
    if (keptTail.length >= 2 && tailChars + grp.chars > tailBudget) {
      break;
    }
    keptTail.unshift(grp);
    tailChars += grp.chars;
  }

  // Ensure the first retained group is not an orphaned tool response
  while (keptTail.length > 1 && keptTail[0].items[0]?.role === "tool") {
    keptTail.shift();
  }

  const droppedCount = groups.length - keptTail.length;
  if (droppedCount <= 0) {
    return working;
  }

  const droppedGroups = groups.slice(0, droppedCount);
  const summaryLines: string[] = [];
  const touchedFiles = new Set<string>();
  const generatedAssets = new Set<string>();
  const verificationOutcomes: string[] = [];
  const activeServers: string[] = [];
  let lastDroppedUserMsg: T | null = null;
  for (const grp of droppedGroups) {
    for (const item of grp.items) {
      if (item.role === "user" && typeof item.content === "string") {
        lastDroppedUserMsg = item;
        summaryLines.push(`- User: ${item.content.replace(/\s+/g, " ").slice(0, 180)}`);
      } else if (item.role === "assistant") {
        if (Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
          for (const tc of item.tool_calls) {
            if (tc.function?.name === "write_file" || tc.function?.name === "edit_file") {
              try {
                const parsed = JSON.parse(tc.function.arguments || "{}") as { path?: unknown };
                if (typeof parsed.path === "string" && parsed.path.trim()) {
                  touchedFiles.add(parsed.path.trim());
                }
              } catch {
                // Ignore malformed args
              }
            }
          }
          summaryLines.push(
            `- Tools called: ${item.tool_calls.map((c) => summarizeToolCallForDigest(c)).join(", ")}`
          );
        } else if (typeof item.content === "string" && item.content.trim()) {
          summaryLines.push(`- Assistant: ${item.content.replace(/\s+/g, " ").slice(0, 120)}`);
        }
      } else if (item.role === "tool" && typeof item.content === "string" && item.content.startsWith("{")) {
        try {
          const parsed = JSON.parse(item.content) as Record<string, unknown>;
          if (typeof parsed.relativePath === "string" && parsed.provider) {
            generatedAssets.add(`${parsed.relativePath} (${String(parsed.provider)})`);
          }
          if (typeof parsed.summary === "string" && Array.isArray(parsed.viewports)) {
            verificationOutcomes.push(`preview_web(${String(parsed.targetUrl ?? "")}): ${parsed.summary}`);
          } else if (typeof parsed.command === "string" && typeof parsed.exitCode === "number" && "ok" in parsed) {
            verificationOutcomes.push(
              `verify(${parsed.command}): exit=${parsed.exitCode}${parsed.ok ? " OK" : " FAIL"}`
            );
          }
          if (typeof parsed.serverId === "string" && parsed.running === true && typeof parsed.url === "string") {
            activeServers.push(`${parsed.serverId} @ ${parsed.url}`);
          }
        } catch {
          // Ignore non-JSON tool payloads
        }
      }
    }
  }

  const tailAlreadyHasUser = keptTail.some((grp) =>
    grp.items.some((item) => item.role === "user")
  );

  const manifestBlock =
    touchedFiles.size > 0
      ? `\nFiles ALREADY created/edited on disk (do NOT re-list or overwrite unless updating): ${Array.from(
          touchedFiles
        ).join(", ")}`
      : "";
  const assetsBlock =
    generatedAssets.size > 0
      ? `\nVisual assets ALREADY saved locally (reuse these, do NOT re-generate): ${Array.from(
          generatedAssets
        )
          .slice(-8)
          .join(", ")}`
      : "";
  const verifyBlock =
    verificationOutcomes.length > 0
      ? `\nRecent verification outcomes: ${verificationOutcomes.slice(-4).join(" | ")}`
      : "";
  const serversBlock =
    activeServers.length > 0
      ? `\nBackground dev servers started: ${activeServers.slice(-3).join(", ")}`
      : "";

  const digestMessage = {
    role: "system",
    content: `[Context Compressor Digest: compacted ${droppedCount} earlier step groups to fit context budget]${manifestBlock}${assetsBlock}${verifyBlock}${serversBlock}\n${summaryLines
      .slice(-16)
      .join("\n")}`,
  } as T;

  // NEVER lose the active user prompt when long multi-step tool chains trigger Phase B compression!
  const compressed: T[] = [...systemHead, digestMessage];
  if (!tailAlreadyHasUser && lastDroppedUserMsg) {
    compressed.push(lastDroppedUserMsg);
  }
  for (const grp of keptTail) {
    compressed.push(...grp.items);
  }
  return compressed;
}

/**
 * Builds a structured Semantic Continuation Checkpoint injected a few steps before the
 * step limit so the model finishes pending builds/verifications cleanly instead of stopping mid-task.
 */
export function buildSemanticContinuationNudge(opts: {
  remainingSteps: number;
  touchedFiles: string[];
  hadPreviewOrVerify: boolean;
  runningServerUrls: string[];
}): string {
  const parts: string[] = [
    `[Semantic Checkpoint — ${opts.remainingSteps} tool step(s) remaining in this turn]`,
  ];
  if (opts.touchedFiles.length > 0) {
    parts.push(`Files already written/edited: ${opts.touchedFiles.slice(-8).join(", ")}.`);
  }
  if (opts.runningServerUrls.length > 0) {
    parts.push(
      `Active background dev server(s): ${opts.runningServerUrls.join(", ")} (remember to stop them via manage_dev_server(action='stop') when done).`
    );
  }
  if (opts.touchedFiles.length > 0 && !opts.hadPreviewOrVerify) {
    parts.push(
      "PRIORITY: Stop all further exploration or image hunting now. Immediately run `preview_web` (for HTML/web pages) or `run_verification` now, fix any critical issue in ONE batch `edit_file(path, edits=[...])`, and deliver your final verified summary."
    );
  } else {
    parts.push(
      "PRIORITY: Stop broad exploration and finalize any remaining polish in ONE batch `edit_file` call, then deliver your complete, well-structured final response in the user's language."
    );
  }
  return parts.join(" ");
}
