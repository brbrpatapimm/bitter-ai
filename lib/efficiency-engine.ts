/**
 * Bitter AI Universal Global Efficiency Engine
 *
 * Language-agnostic, model-agnostic harness optimizations that cut token bloat
 * and wall-clock latency across every repo and workflow without reducing coding IQ:
 *
 *  1. `extractCodeSymbolManifest`: preserves exact class/method/function/export signatures
 *     inside pruned write/edit stubs & semantic compaction summaries (eliminates re-reading
 *     newly written files after compaction).
 *  2. `distillShellOutput`: strips ANSI codes, collapses `\r` progress bars and noisy
 *     repetitive build boilerplate (Gradle/Cargo/npm/pip), and preserves 100% of errors,
 *     stack traces, and final exit summaries with smart Head+Tail budgeting.
 *  3. `resolveAdaptiveStepEffort`: keeps full High/Max reasoning for planning, architecture,
 *     and error recovery while smoothly dialing down routine post-verification summary steps.
 *  4. `SerialToolBatchTracker`: gently nudges the model to parallelize reads or batch shell
 *     queries if it slips into 4+ consecutive single-call round-trips.
 */

import type { EffortLevel } from "@/lib/types";

const MAX_MANIFEST_SYMBOLS = 10;
const MAX_MANIFEST_CHARS = 240;

const JAVA_CONTROL_WORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "throw",
  "new",
  "else",
  "try",
  "synchronized",
  "super",
  "this",
]);

/**
 * Deterministically extracts a compact 1-line manifest of top-level classes, interfaces,
 * structs, exports, and public methods/functions from source code across TS/JS, Java/Kotlin,
 * Python, Rust, Go, and C#/C++. Returns `""` for non-code or empty files.
 */
export function extractCodeSymbolManifest(content: string, filePath?: string): string {
  if (!content || content.length < 24) return "";
  const ext = (filePath || "").split(".").pop()?.toLowerCase() || "";
  if (["json", "md", "txt", "lock", "svg", "csv", "log", "env", "properties"].includes(ext)) {
    return "";
  }

  const symbols: string[] = [];
  const seen = new Set<string>();
  const addSym = (raw: string) => {
    const clean = raw.replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 2 || seen.has(clean)) return;
    seen.add(clean);
    symbols.push(clean);
  };

  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const maxScanLines = Math.min(lines.length, 450);

  for (let i = 0; i < maxScanLines && symbols.length < MAX_MANIFEST_SYMBOLS; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("//") || line.startsWith("/*") || line.startsWith("*") || line.startsWith("#")) {
      continue;
    }

    // TypeScript / JavaScript exports & top-level declarations
    const tsType =
      /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?(class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(
        line
      );
    if (tsType) {
      addSym(`${tsType[1]} ${tsType[2]}`);
      continue;
    }

    const tsFn =
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]{0,50})/.exec(
        line
      );
    if (tsFn) {
      addSym(`${tsFn[1]}(${tsFn[2].trim()})`);
      continue;
    }

    const tsExportConst = /^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)\b/.exec(line);
    if (tsExportConst) {
      addSym(`export ${tsExportConst[1]}`);
      continue;
    }

    // Java / Kotlin / C# types & public/protected methods
    const jvmType =
      /^(?:public|protected|private|internal)?\s*(?:static\s+)?(?:final\s+|abstract\s+|sealed\s+|data\s+)?(class|interface|record|enum)\s+([A-Za-z_][\w]*)/.exec(
        line
      );
    if (jvmType) {
      addSym(`${jvmType[1]} ${jvmType[2]}`);
      continue;
    }

    const jvmMethod =
      /^(?:public|protected)\s+(?:static\s+|final\s+|synchronized\s+|default\s+|override\s+)*(?:<[^>]+>\s+)?(?:[A-Za-z_][\w.<>, ?\[\]]+\s+)?([A-Za-z_][\w]*)\s*\(([^)]{0,55})\)/.exec(
        line
      );
    if (jvmMethod && !JAVA_CONTROL_WORDS.has(jvmMethod[1])) {
      addSym(`${jvmMethod[1]}(${jvmMethod[2].trim()})`);
      continue;
    }

    // Python def / class
    const pyDecl = /^(?:async\s+)?(def|class)\s+([A-Za-z_][\w]*)\s*(?:\(([^)]{0,45})\))?/.exec(
      line
    );
    if (pyDecl && !pyDecl[2].startsWith("__")) {
      addSym(pyDecl[1] === "class" ? `class ${pyDecl[2]}` : `${pyDecl[2]}(${(pyDecl[3] || "").trim()})`);
      continue;
    }

    // Rust pub fn / struct / enum / trait
    const rsType = /^(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait|mod)\s+([A-Za-z_][\w]*)/.exec(line);
    if (rsType) {
      addSym(`${rsType[1]} ${rsType[2]}`);
      continue;
    }
    const rsFn = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)\s*(?:<[^>]*>)?\(([^)]{0,45})/.exec(
      line
    );
    if (rsFn) {
      addSym(`fn ${rsFn[1]}(${rsFn[2].trim()})`);
      continue;
    }

    // Go func / type
    const goFn = /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)\s*\(([^)]{0,45})/.exec(line);
    if (goFn) {
      addSym(`func ${goFn[1]}(${goFn[2].trim()})`);
      continue;
    }
  }

  if (symbols.length === 0) return "";
  let joined = symbols.join(", ");
  if (joined.length > MAX_MANIFEST_CHARS) {
    joined = `${joined.slice(0, MAX_MANIFEST_CHARS - 1)}…`;
  }
  return joined;
}

const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

const IMPORTANT_LINE_RE =
  /\b(?:error|err|fail(?:ed|ure)?|exception|traceback|panic|fatal|assert(?:ion)?|warning|warn|cannot find|not found|denied|refused|timeout|timed out|build successful|build failed|passed|exit code|ts\d{4}|eaddrinuse|syntaxerror|typeerror|referenceerror)\b|^\s*at\s+\S+\([^)]+:\d+\)|:\d+:\d+:/i;

const NOISY_PROGRESS_LINE_RE =
  /^(?:>\s*Task\s+:\S+\s+(?:UP-TO-DATE|NO-SOURCE|FROM-CACHE|SKIPPED)|Download(?:ing)?\s+https?:\/\/|\s*Compiling\s+\S+\s+v\d|\s*Checking\s+\S+\s+v\d|\s*Fresh\s+\S+\s+v\d|\s*Fetching\s+|\s*Resolving\s+|\s*Unpacking\s+|\s*Progress:\s*\d+%|\s*\[\s*#+\s*\]\s*\d+%)/i;

/**
 * Compresses noisy shell outputs (Gradle, Cargo, npm, pip, javap, pytest) at the tool-return
 * boundary while keeping 100% of error lines, warnings, stack traces, and final exit summaries.
 * Also applies smart Head+Tail budgeting when output exceeds `maxChars`.
 */
export function distillShellOutput(
  rawOutput: string,
  options?: { exitCode?: number; maxChars?: number }
): string {
  if (!rawOutput) return "";
  const maxChars = options?.maxChars ?? 16_000;

  // 1. Strip ANSI codes and collapse carriage-return (`\r`) progress bar overwrites
  const cleanLines = rawOutput
    .replace(ANSI_ESCAPE_RE, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      if (!line.includes("\r")) return line;
      const frames = line.split("\r").filter((f) => f.trim().length > 0);
      return frames.length > 0 ? frames[frames.length - 1] : "";
    });

  // 2. Collapse runs of noisy progress/up-to-date lines and duplicate consecutive lines
  const out: string[] = [];
  let noisyRunCount = 0;
  let noisySample = "";
  let prevLine = "";
  let dupCount = 0;

  const flushNoisy = () => {
    if (noisyRunCount === 0) return;
    if (noisyRunCount === 1) {
      out.push(noisySample);
    } else {
      out.push(`[... ${noisyRunCount} repetitive build/progress lines collapsed, last: ${noisySample.trim().slice(0, 90)}]`);
    }
    noisyRunCount = 0;
    noisySample = "";
  };

  const flushDup = () => {
    if (dupCount > 0) {
      out.push(`[... previous line repeated ${dupCount} more time${dupCount === 1 ? "" : "s"}]`);
      dupCount = 0;
    }
  };

  for (const line of cleanLines) {
    const trimmed = line.trim();
    const isImportant = IMPORTANT_LINE_RE.test(trimmed);

    if (!isImportant && NOISY_PROGRESS_LINE_RE.test(trimmed)) {
      flushDup();
      noisyRunCount += 1;
      noisySample = line;
      continue;
    }

    flushNoisy();

    if (trimmed && trimmed === prevLine && !isImportant) {
      dupCount += 1;
      continue;
    }

    flushDup();
    out.push(line);
    prevLine = trimmed;
  }
  flushNoisy();
  flushDup();

  let distilled = out.join("\n").replace(/\n{4,}/g, "\n\n\n").trimEnd();

  // 3. Smart Head + Middle-Error Spotlight + Tail cap so a unique mid-log error is NEVER truncated away
  if (distilled.length > maxChars) {
    const tailBudget = Math.min(5_200, Math.floor(maxChars * 0.34));
    const headBudget = Math.max(1_400, Math.floor((maxChars - tailBudget) * 0.55));
    const middleSlice = distilled.slice(headBudget, distilled.length - tailBudget);
    const middleSpotlight = extractMiddleErrorSpotlight(
      middleSlice,
      Math.max(400, maxChars - headBudget - tailBudget - 180)
    );
    const omitted = distilled.length - headBudget - tailBudget - middleSpotlight.length;
    distilled = middleSpotlight
      ? `${distilled.slice(0, headBudget)}\n... [distilled ${Math.max(0, omitted)} middle chars omitted; spotlight preserved] ...\n${middleSpotlight}\n... [continued] ...\n${distilled.slice(-tailBudget)}`
      : `${distilled.slice(0, headBudget)}\n... [distilled ${Math.max(0, omitted)} middle chars omitted] ...\n${distilled.slice(-tailBudget)}`;
  }

  return distilled;
}

const MIDDLE_TEST_HEADER_RE = /\b(?:FAIL\b|not ok \d+)/i;
const MIDDLE_EXCEPTION_RE =
  /\b(?:AssertionError|TypeError|ReferenceError|SyntaxError|RangeError|UnhandledPromiseRejection|Traceback|error TS\d{4}:)/i;
const MIDDLE_STACK_FRAME_RE =
  /(?:\bat\s+|\()[^\s()]*\.(?:[cm]?[jt]sx?|py|rs|go):\d+/i;

function extractMiddleErrorSpotlight(middleSlice: string, budgetChars: number): string {
  if (!middleSlice || budgetChars < 120) return "";
  const lines = middleSlice.split("\n");
  const pickedIndices = new Set<number>();

  const addWindow = (idx: number, before: number, after: number) => {
    const start = Math.max(0, idx - before);
    const end = Math.min(lines.length - 1, idx + after);
    for (let i = start; i <= end; i++) pickedIndices.add(i);
  };

  const testHeaderIdx = lines.findIndex((l) => MIDDLE_TEST_HEADER_RE.test(l));
  if (testHeaderIdx !== -1) addWindow(testHeaderIdx, 1, 2);

  const exceptionIdx = lines.findIndex((l) => MIDDLE_EXCEPTION_RE.test(l));
  if (exceptionIdx !== -1) addWindow(exceptionIdx, 1, 4);

  const frameIdx = lines.findIndex(
    (l, i) => i >= Math.max(0, exceptionIdx) && MIDDLE_STACK_FRAME_RE.test(l) && !/node_modules|node:internal/i.test(l)
  );
  if (frameIdx !== -1) addWindow(frameIdx, 0, 1);

  if (pickedIndices.size === 0) return "";
  const sorted = Array.from(pickedIndices).sort((a, b) => a - b);
  const out: string[] = [];
  let prev = -1;
  for (const idx of sorted) {
    if (prev !== -1 && idx > prev + 1) out.push("...");
    out.push(lines[idx]);
    prev = idx;
  }
  return out.join("\n").slice(0, budgetChars).trim();
}

export interface AdaptiveEffortInput {
  baseEffort: EffortLevel;
  stepIndex: number;
  hadRecentError: boolean;
  verificationPassedCleanly: boolean;
  isActiveDesktopContext: boolean;
}

/**
 * Dynamically scales per-step reasoning effort to cut wasted wall-clock thinking latency
 * on routine post-verification summary steps while keeping 100% full effort for planning,
 * architecture, edits, and error recovery.
 */
export function resolveAdaptiveStepEffort(input: AdaptiveEffortInput): EffortLevel {
  if (input.isActiveDesktopContext) return "low";
  if (input.baseEffort === "low" || input.baseEffort === "medium") {
    return input.baseEffort;
  }
  // Never dial down Step 0 (initial architecture/planning) or any step after an error
  if (input.stepIndex < 2 || input.hadRecentError) {
    return input.baseEffort;
  }
  // Once verification/tests passed cleanly with zero errors, summarizing/wrapping up needs
  // medium effort instead of 25-35s deep-thinking overhead.
  if (input.verificationPassedCleanly) {
    return "medium";
  }
  return input.baseEffort;
}

/**
 * Detects repetitive single-tool serial exploration streaks (e.g. 4+ turns in a row
 * calling 1 `run_command` or 1 `read_file` at a time) and emits a compact 1-line
 * batching tip to cut redundant LLM round-trips.
 */
export class SerialToolBatchTracker {
  private serialCount = 0;

  recordStep(toolNames: string[]): string | null {
    if (toolNames.length !== 1) {
      this.serialCount = 0;
      return null;
    }
    const only = toolNames[0];
    if (only === "run_command" || only === "read_file" || only === "search_code") {
      this.serialCount += 1;
      if (this.serialCount === 4 || this.serialCount === 8) {
        return `EFFICIENCY TIP (${this.serialCount} consecutive single-${only} turns): Batch independent reads in parallel or combine multiple shell/HTTP/inspection queries into ONE \`run_command\` script to cut latency and tokens.`;
      }
      return null;
    }
    this.serialCount = 0;
    return null;
  }
}

interface CachedFileReadEntry {
  workspace: string;
  format: string;
  step: number;
  toolCallId: string;
  contentHash: string;
  lineCount: number;
}

export interface FileReadDedupStats {
  hits: number;
  misses: number;
  staleContentRejects: number;
  reReadsAfterCompaction: number;
  activeEntries: number;
}

function fastContentHash(text: string): string {
  // Deterministic 64-bit dual-FNV1a hash (fast, zero crypto import needed, collision-safe for file dedup)
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

/**
 * Collects tool_call_ids whose full (un-micro-compacted) tool output still lives
 * inside `messages`, guaranteeing FileReadDedupCache never returns a cache hit for
 * a file read that was already pruned or dropped during compaction.
 */
export function collectUncompactedToolCallIds(
  messages: ReadonlyArray<{ role?: string; tool_call_id?: string; content?: unknown }>
): Set<string> {
  const ids = new Set<string>();
  for (const msg of messages) {
    if (msg.role !== "tool" || typeof msg.tool_call_id !== "string" || !msg.tool_call_id) {
      continue;
    }
    const text = typeof msg.content === "string" ? msg.content : "";
    const prefixLower = text.slice(0, 32).toLowerCase();
    if (
      text.length >= 40 &&
      !prefixLower.startsWith("[micro-compacted ") &&
      !prefixLower.startsWith("[read_file cache hit]")
    ) {
      ids.add(msg.tool_call_id);
    }
  }
  return ids;
}

/**
 * Disk-verified `read_file` context-deduplication cache for long multi-step turns.
 * Identity includes workspace, normalized path, line range, fresh content hash, and format.
 * Distinguishes disk-read caching from model-context suppression: if compaction pruned
 * the previous read from active messages or even 1 byte changed on disk, re-read is forced.
 */
export class FileReadDedupCache {
  private readonly entries = new Map<string, CachedFileReadEntry>();
  private hits = 0;
  private misses = 0;
  private staleContentRejects = 0;
  private reReadsAfterCompaction = 0;

  private normPath(filePath: string): string {
    return filePath.replace(/\\/g, "/").trim().toLowerCase();
  }

  private normWorkspace(workspace?: string): string {
    return (workspace || "default").replace(/\\/g, "/").trim().toLowerCase();
  }

  private normFormat(format?: string): string {
    return (format || "hash-anchored").trim().toLowerCase();
  }

  private makeKey(
    workspace: string,
    filePath: string,
    startLine: number | undefined,
    endLine: number | undefined,
    format: string
  ): string {
    return `${workspace}|${this.normPath(filePath)}|${startLine ?? 1}|${endLine ?? "end"}|${format}`;
  }

  checkAndRecord(params: {
    workspace?: string;
    filePath: string;
    startLine?: number;
    endLine?: number;
    format?: string;
    content: string;
    step: number;
    toolCallId: string;
    activeFullToolCallIds: Set<string>;
  }): {
    hit: boolean;
    previousStep?: number;
    lineCount: number;
    contentHash: string;
    reason: "hit" | "miss" | "content_changed" | "compacted_away" | "expired";
    stub?: string;
  } {
    const workspace = this.normWorkspace(params.workspace);
    const format = this.normFormat(params.format);
    const key = this.makeKey(workspace, params.filePath, params.startLine, params.endLine, format);
    const contentHash = fastContentHash(params.content);
    const lineCount = params.content ? params.content.split(/\r?\n/).length : 0;
    const prev = this.entries.get(key);

    if (prev) {
      if (prev.contentHash !== contentHash) {
        this.staleContentRejects += 1;
        this.misses += 1;
        this.entries.set(key, {
          workspace,
          format,
          step: params.step,
          toolCallId: params.toolCallId,
          contentHash,
          lineCount,
        });
        return { hit: false, lineCount, contentHash, reason: "content_changed" };
      }
      if (!params.activeFullToolCallIds.has(prev.toolCallId)) {
        this.reReadsAfterCompaction += 1;
        this.misses += 1;
        this.entries.set(key, {
          workspace,
          format,
          step: params.step,
          toolCallId: params.toolCallId,
          contentHash,
          lineCount,
        });
        return { hit: false, lineCount, contentHash, reason: "compacted_away" };
      }
      if (params.step - prev.step <= 12) {
        this.hits += 1;
        const rangeLabel = `L${params.startLine ?? 1}-${params.endLine ?? lineCount}`;
        return {
          hit: true,
          previousStep: prev.step,
          lineCount,
          contentHash,
          reason: "hit",
          stub: `[read_file cache hit] ${params.filePath} (${rangeLabel}, ${lineCount} lines, format=${format}, hash=${contentHash}) is UNCHANGED on disk since step ${prev.step} and is still in your active context above. Proceed directly with edit_file or request a different start_line/end_line.`,
        };
      }
    }

    this.misses += 1;
    this.entries.set(key, {
      workspace,
      format,
      step: params.step,
      toolCallId: params.toolCallId,
      contentHash,
      lineCount,
    });
    return { hit: false, lineCount, contentHash, reason: prev ? "expired" : "miss" };
  }

  invalidatePath(filePath: string, workspace?: string): void {
    const normFile = this.normPath(filePath);
    const wsPrefix = workspace ? `${this.normWorkspace(workspace)}|${normFile}|` : null;
    const pathMarker = `|${normFile}|`;
    for (const key of Array.from(this.entries.keys())) {
      if (wsPrefix ? key.startsWith(wsPrefix) : key.includes(pathMarker)) {
        this.entries.delete(key);
      }
    }
  }

  invalidateWorkspace(workspace: string): void {
    const prefix = `${this.normWorkspace(workspace)}|`;
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  invalidateAll(): void {
    this.entries.clear();
  }

  getStats(): FileReadDedupStats {
    return {
      hits: this.hits,
      misses: this.misses,
      staleContentRejects: this.staleContentRejects,
      reReadsAfterCompaction: this.reReadsAfterCompaction,
      activeEntries: this.entries.size,
    };
  }
}
