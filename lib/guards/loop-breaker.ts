import path from "node:path";
import {
  ACTION_OR_MUTATION_TOOL_RE,
  NODE_MODULES_INSPECT_RE,
  READONLY_SHELL_DISCOVERY_RE,
  SHELL_INLINE_SCRIPT_WRITE_RE,
  SHELL_MUTATION_OR_TEST_RE,
  SHELL_READONLY_INSPECT_RE,
  STATIC_MCP_EXPLORATION_RE,
  STATIC_READONLY_DEDUPE_TOOLS,
  TEMP_OR_LOG_FILE_RE,
  WEB_SEARCH_RESET_TOOLS,
  extractShellCommandFromArgs,
  extractTargetPathFromArgs,
  type GuardToolCallCheck,
  type LoopGuardMode,
  type ToolLoopLimits,
} from "@/lib/guards/loop-breaker-rules";

export type { GuardToolCallCheck, LoopGuardMode };

/**
 * Prevents repetitive identical tool invocations, excessive churn editing the same file,
 * or endless read-only shell discovery loops (`Get-ChildItem` / `Get-Content` spam).
 */
export class ToolLoopBreaker {
  private exactCounts = new Map<string, number>();
  private writeCounts = new Map<string, number>();
  private readsPerFile = new Map<string, number>();
  private visitedListTargets = new Set<string>();
  private visitedReadTargets = new Set<string>();
  private consecutiveShellDiscovery = 0;
  private consecutiveShellFileReads = 0;
  private consecutivePureReads = 0;
  private consecutiveListFiles = 0;
  private mediaHuntCalls = 0;
  private consecutiveWebSearches = 0;
  private totalWebCalls = 0;
  private falseLoopBreaks = 0;
  private mode: LoopGuardMode = "edit";
  private readonly maxExactRepeats: number;
  private readonly maxFileChurn: number;
  private readonly maxConsecutiveDiscovery: number;
  private readonly maxMediaHuntCalls: number;
  private readonly maxConsecutiveWebSearches: number;
  private readonly maxConsecutivePureReads: number;
  private readonly maxTotalWebCalls: number;
  private readonly maxReadsPerFile: number;

  constructor(...limits: ToolLoopLimits) {
    this.maxExactRepeats = limits[0] ?? 3;
    this.maxFileChurn = limits[1] ?? 12;
    this.maxConsecutiveDiscovery = limits[2] ?? 4;
    this.maxMediaHuntCalls = limits[3] ?? 6;
    this.maxConsecutiveWebSearches = limits[4] ?? 8;
    this.maxConsecutivePureReads = limits[5] ?? 14;
    this.maxTotalWebCalls = limits[6] ?? 14;
    this.maxReadsPerFile = limits[7] ?? 6;
  }

  getWebCallCount(): number {
    return this.totalWebCalls;
  }

  setMode(mode: LoopGuardMode): void {
    this.mode = mode;
  }

  getMode(): LoopGuardMode {
    return this.mode;
  }

  getFalseLoopBreakCount(): number {
    return this.falseLoopBreaks;
  }

  /**
   * Clears read/discovery dedupe caches after context compaction prunes tool outputs,
   * preventing self-inflicted `exact_repeat` loops when the model legitimately re-reads pruned files.
   */
  clearReadCaches(): void {
    this.resetVerificationRepeatCounts();
    this.readsPerFile.clear();
    this.visitedReadTargets.clear();
    this.visitedListTargets.clear();
  }

  /**
   * Resets per-segment exploration and repeat counters between autonomous `/goal` segments
   * so one segment hitting its exploration budget cannot immediately trip step 1 of the next segment.
   * Preserves `writeCounts` (file churn guard) and `totalWebCalls` (web budget guard).
   */
  resetSegmentCounters(): void {
    this.exactCounts.clear();
    this.readsPerFile.clear();
    this.visitedReadTargets.clear();
    this.visitedListTargets.clear();
    this.consecutiveShellDiscovery = 0;
    this.consecutiveShellFileReads = 0;
    this.consecutivePureReads = 0;
    this.consecutiveListFiles = 0;
  }

  private getEffectiveBudgets() {
    if (this.mode === "audit_readonly" || this.mode === "research") {
      return {
        maxConsecutiveListFiles: 10,
        maxConsecutivePureReads: Math.max(this.maxConsecutivePureReads, 35),
        maxConsecutiveDiscovery: Math.max(this.maxConsecutiveDiscovery, 10),
        maxConsecutiveShellFileReads: 8,
        isReadOnly: true,
      };
    }
    if (this.mode === "debug") {
      return {
        maxConsecutiveListFiles: 6,
        maxConsecutivePureReads: Math.max(this.maxConsecutivePureReads, 22),
        maxConsecutiveDiscovery: Math.max(this.maxConsecutiveDiscovery, 6),
        maxConsecutiveShellFileReads: 5,
        isReadOnly: false,
      };
    }
    return {
      maxConsecutiveListFiles: 3,
      maxConsecutivePureReads: this.maxConsecutivePureReads,
      maxConsecutiveDiscovery: this.maxConsecutiveDiscovery,
      maxConsecutiveShellFileReads: 2,
      isReadOnly: false,
    };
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

  private checkReadFileCap(rawArgs: string, resolvedTargetPath?: string): GuardToolCallCheck | null {
    const targetPath = resolvedTargetPath || extractTargetPathFromArgs(rawArgs);
    if (!targetPath) return null;
    const normReadPath = path.normalize(targetPath).toLowerCase();
    const perFileCap = TEMP_OR_LOG_FILE_RE.test(normReadPath)
      ? Math.min(this.maxReadsPerFile, 4)
      : this.maxReadsPerFile;
    const nextFileReads = (this.readsPerFile.get(normReadPath) ?? 0) + 1;
    if (nextFileReads > perFileCap) {
      return {
        allowed: false,
        reason: "exploration_budget",
        message: `FILE READ CAP REACHED: You already read "${targetPath}" ${perFileCap} times without editing it. Stop paging sequentially with read_file — use search_code(query=..., path="${targetPath}") to jump straight to the exact symbol/line, or immediately apply your edit/command now.`,
      };
    }
    this.readsPerFile.set(normReadPath, nextFileReads);
    return null;
  }

  private checkWebResearch(toolName: string): GuardToolCallCheck {
    if (toolName === "web_search" && this.consecutiveWebSearches + 1 > this.maxConsecutiveWebSearches) {
      return {
        allowed: false,
        reason: "search_loop",
        message: `LOOP BREAKER: You have run ${this.consecutiveWebSearches + 1} consecutive \`web_search\` queries without opening or reading any source page. Stop repeating search query tweaks — immediately call \`scrape_url\` on the best URL(s) already returned or synthesize your verified findings now.`,
      };
    }
    if (this.totalWebCalls + 1 > this.maxTotalWebCalls) {
      return {
        allowed: false,
        reason: "web_budget",
        message: `WEB RESEARCH BUDGET REACHED (${this.totalWebCalls}/${this.maxTotalWebCalls} web_search/scrape_url calls used in this turn). You already have ample verified web evidence in context — STOP searching or scraping more URLs and immediately write your concise, cited final answer now.`,
      };
    }
    this.totalWebCalls += 1;
    this.consecutiveWebSearches = toolName === "web_search" ? this.consecutiveWebSearches + 1 : 0;
    return { allowed: true };
  }

  private checkExplorationBudget(
    toolName: string,
    isStaticReadOnly: boolean,
    rawArgs: string,
    resolvedTargetPath?: string
  ): GuardToolCallCheck | null {
    if (ACTION_OR_MUTATION_TOOL_RE.test(toolName)) {
      this.consecutivePureReads = 0;
      this.consecutiveListFiles = 0;
      if (/^mcp__[^_]+__(?:write_file|edit_|execute|eval$|live_reload|fire_remote)/i.test(toolName)) {
        this.resetVerificationRepeatCounts();
      }
      return null;
    }
    const budgets = this.getEffectiveBudgets();
    if (toolName === "list_files") {
      const targetKey = (resolvedTargetPath || extractTargetPathFromArgs(rawArgs) || "__root__").toLowerCase();
      const isUniqueList = !this.visitedListTargets.has(targetKey);
      this.visitedListTargets.add(targetKey);
      this.consecutiveListFiles += 1;
      this.consecutivePureReads += 1;
      if (this.consecutiveListFiles > budgets.maxConsecutiveListFiles) {
        if (budgets.isReadOnly && isUniqueList) this.falseLoopBreaks += 1;
        return {
          allowed: false,
          reason: "exploration_budget",
          message: budgets.isReadOnly
            ? `EXPLORATION GUARD: You have called 'list_files' ${this.consecutiveListFiles} times in a row in ${this.mode} mode. Synthesize your findings from the directories already inspected and present your concise report.`
            : `EXPLORATION GUARD: You have called 'list_files' ${this.consecutiveListFiles} times in a row without taking action. You already know the workspace layout — immediately read the exact file, apply edit_file, or run verification.`,
        };
      }
      return null;
    }
    if (isStaticReadOnly) {
      const targetKey = (resolvedTargetPath || extractTargetPathFromArgs(rawArgs) || "").toLowerCase();
      const isUniqueRead = Boolean(targetKey && !this.visitedReadTargets.has(targetKey));
      if (targetKey) this.visitedReadTargets.add(targetKey);
      this.consecutivePureReads += 1;
      if (this.consecutivePureReads > budgets.maxConsecutivePureReads) {
        if (budgets.isReadOnly && isUniqueRead) this.falseLoopBreaks += 1;
        return {
          allowed: false,
          reason: "exploration_budget",
          message: budgets.isReadOnly
            ? `EXPLORATION BUDGET REACHED (${this.consecutivePureReads} consecutive read-only calls in ${this.mode} mode). Synthesize your evidence and deliver your concise findings now.`
            : `EXPLORATION BUDGET REACHED (${this.consecutivePureReads} consecutive read-only calls without any edit/eval/command). Stop reading more files/scripts right now — synthesize what you already found and immediately apply your edit, run eval/test, or report your findings.`,
        };
      }
    }
    return null;
  }

  private checkShellCommand(rawArgs: string): GuardToolCallCheck | null {
    const cmdStr = extractShellCommandFromArgs(rawArgs);
    const isNodeModulesInspect =
      NODE_MODULES_INSPECT_RE.test(cmdStr) ||
      (/node_modules[\\/]/i.test(cmdStr) && READONLY_SHELL_DISCOVERY_RE.test(cmdStr));
    const isPythonScriptRun =
      /\bpython(?:3)?\b/i.test(cmdStr) && !/\bpython(?:3)?\s+-c\b/i.test(cmdStr);
    const isMutatingCommand =
      SHELL_MUTATION_OR_TEST_RE.test(cmdStr) || SHELL_INLINE_SCRIPT_WRITE_RE.test(cmdStr) || isPythonScriptRun;
    const isReadOnlyInspectCmd =
      Boolean(cmdStr) && (SHELL_READONLY_INSPECT_RE.test(cmdStr) || isNodeModulesInspect) && !isMutatingCommand;

    const budgets = this.getEffectiveBudgets();
    if (isReadOnlyInspectCmd) {
      this.consecutivePureReads += 1;
      if (this.consecutivePureReads > budgets.maxConsecutivePureReads) {
        return {
          allowed: false,
          reason: "exploration_budget",
          message: budgets.isReadOnly
            ? `EXPLORATION BUDGET REACHED (${this.consecutivePureReads} consecutive read-only calls in ${this.mode} mode). Synthesize what you found and deliver your concise final report.`
            : `EXPLORATION BUDGET REACHED (${this.consecutivePureReads} consecutive read/inspection calls without editing or testing). Stop running more read-only inspections — synthesize your root cause and immediately apply your edit/fix or report your verified findings.`,
        };
      }
    } else {
      this.consecutivePureReads = 0;
      this.consecutiveListFiles = 0;
    }

    if (cmdStr && (READONLY_SHELL_DISCOVERY_RE.test(cmdStr) || isNodeModulesInspect) && !isMutatingCommand) {
      return this.recordShellDiscovery(cmdStr, isNodeModulesInspect);
    }
    this.consecutiveShellDiscovery = 0;
    this.consecutiveShellFileReads = 0;
    return null;
  }

  private recordShellDiscovery(cmdStr: string, isNodeModulesInspect: boolean): GuardToolCallCheck | null {
    const budgets = this.getEffectiveBudgets();
    this.consecutiveShellDiscovery += 1;
    const isReReadingFile =
      /\b(?:Get-Content|gc|cat|readFileSync|readFile|ReadAllText|ReadAllLines|read_text)\b|python(?:3)?\s+-c\b[\s\S]*?\bopen\s*\(/i.test(
        cmdStr
      );
    if (isReReadingFile && !isNodeModulesInspect) this.consecutiveShellFileReads += 1;
    const hitFileReadLimit =
      isReReadingFile && !isNodeModulesInspect && this.consecutiveShellFileReads > budgets.maxConsecutiveShellFileReads;
    const limit = isNodeModulesInspect ? 3 : budgets.maxConsecutiveDiscovery;
    if (!hitFileReadLimit && this.consecutiveShellDiscovery <= limit) return null;

    const countShown = hitFileReadLimit ? this.consecutiveShellFileReads : this.consecutiveShellDiscovery;
    return {
      allowed: false,
      reason: "discovery_loop",
      message: isNodeModulesInspect
        ? `LOOP BREAKER: You have inspected internal \`node_modules\` files ${this.consecutiveShellDiscovery} times in a row. Stop dissecting third-party internals — immediately fix this at the app/dependency-version layer (e.g. pin a proven stable LTS package version like \`next@15.5.12\` + \`typescript@5.8.3\`, or adjust project config) and re-run the build.`
        : isReReadingFile
          ? budgets.isReadOnly
            ? `LOOP BREAKER: You have run ${countShown} consecutive shell file-read commands in ${this.mode} mode. Prefer \`read_file(path, start_line, end_line)\` for any remaining file or synthesize your findings now.`
            : `LOOP BREAKER: You have run ${countShown} consecutive shell file-read commands (\`Get-Content\`/\`node -e readFileSync\`/\`python -c open\`/\`ReadAllText\`). Stop dumping files through the shell — use \`read_file(path, start_line, end_line)\` only if needed, and immediately apply your changes with batch \`edit_file(path, edits=[...])\` now.`
          : budgets.isReadOnly
            ? `LOOP BREAKER: You have executed ${this.consecutiveShellDiscovery} consecutive read-only shell listing commands in ${this.mode} mode. Synthesize your verified findings from the directories already inspected.`
            : `LOOP BREAKER: You have executed ${this.consecutiveShellDiscovery} consecutive read-only shell listing/inspection commands without making progress. You already know the workspace files — stop re-listing directories and immediately write/edit the missing files or run tests/build.`,
    };
  }

  private checkWriteOrMediaTool(toolName: string, resolvedTargetPath?: string): GuardToolCallCheck | null {
    if (toolName === "write_file" || toolName === "edit_file") {
      this.consecutiveShellDiscovery = 0;
      this.consecutiveShellFileReads = 0;
      this.mediaHuntCalls = Math.max(0, this.mediaHuntCalls - 3);
      if (resolvedTargetPath) this.readsPerFile.delete(path.normalize(resolvedTargetPath).toLowerCase());
      this.resetVerificationRepeatCounts();
      return null;
    }
    if (
      toolName === "preview_web" ||
      toolName === "run_verification" ||
      /^mcp__[^_]+__(?:execute(?:_file)?|live_reload|eval|start_job)$/.test(toolName)
    ) {
      for (const [p, count] of Array.from(this.writeCounts.entries())) {
        this.writeCounts.set(p, Math.max(0, count - 2));
      }
      return null;
    }
    if (toolName === "generate_image" || toolName === "inspect_image") {
      this.mediaHuntCalls += 1;
      if (this.mediaHuntCalls > this.maxMediaHuntCalls) {
        return {
          allowed: false,
          reason: "media_loop",
          message: `LOOP BREAKER: You have already run ${this.mediaHuntCalls} image generation/inspection calls in this turn. Stop hunting for more photos — use the best local visual assets you already have and immediately build/edit your code and verify with \`preview_web\`.`,
        };
      }
    }
    return null;
  }

  private checkFileChurn(toolName: string, resolvedTargetPath?: string): GuardToolCallCheck | null {
    if ((toolName !== "edit_file" && toolName !== "write_file") || !resolvedTargetPath) return null;
    const normPath = path.normalize(resolvedTargetPath).toLowerCase();
    const nextWrites = (this.writeCounts.get(normPath) ?? 0) + 1;
    this.writeCounts.set(normPath, nextWrites);
    if (nextWrites <= this.maxFileChurn) return null;
    return {
      allowed: false,
      reason: "file_churn",
      message: `LOOP BREAKER: '${resolvedTargetPath}' has been modified ${nextWrites} times in this turn. Combine remaining edits into ONE atomic batch \`edit_file(path, edits=[...])\` call or verify with \`preview_web\`.`,
    };
  }

  checkAndRecord(toolName: string, rawArgs: string, resolvedTargetPath?: string): GuardToolCallCheck {
    const exactKey = `${toolName}::${this.normalizeArgs(rawArgs)}`;
    const nextExact = (this.exactCounts.get(exactKey) ?? 0) + 1;
    this.exactCounts.set(exactKey, nextExact);

    const isStaticReadOnly =
      STATIC_READONLY_DEDUPE_TOOLS.has(toolName) || STATIC_MCP_EXPLORATION_RE.test(toolName);
    if (nextExact > (isStaticReadOnly ? 1 : this.maxExactRepeats)) {
      return {
        allowed: false,
        reason: "exact_repeat",
        message: isStaticReadOnly
          ? `ALREADY_IN_CONTEXT: '${toolName}' was already called with identical arguments in this turn. Reuse the earlier result already in context instead of wasting tokens re-fetching it — proceed to edit, eval, synthesize, or inspect a different target.`
          : `LOOP BREAKER: Tool '${toolName}' was called ${nextExact} times with identical arguments. Stop repeating the exact same call and inspect what already succeeded or switch strategy.`,
      };
    }

    if (toolName === "read_file") {
      const readCapErr = this.checkReadFileCap(rawArgs, resolvedTargetPath);
      if (readCapErr) return readCapErr;
    }
    if (toolName === "web_search" || toolName === "scrape_url") {
      return this.checkWebResearch(toolName);
    }

    const exploreErr = this.checkExplorationBudget(toolName, isStaticReadOnly, rawArgs, resolvedTargetPath);
    if (exploreErr) return exploreErr;
    if (WEB_SEARCH_RESET_TOOLS.has(toolName)) this.consecutiveWebSearches = 0;

    const branchErr =
      toolName === "run_command"
        ? this.checkShellCommand(rawArgs)
        : this.checkWriteOrMediaTool(toolName, resolvedTargetPath);
    if (branchErr) return branchErr;

    return this.checkFileChurn(toolName, resolvedTargetPath) ?? { allowed: true };
  }

  private normalizeArgs(rawArgs: string): string {
    const trimmed = rawArgs.trim();
    if (!trimmed) return "{}";
    try {
      return JSON.stringify(JSON.parse(trimmed) as unknown);
    } catch {
      return trimmed;
    }
  }
}
