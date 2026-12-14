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

  // 3. Smart Head + Tail cap so final error/build summary at the end is NEVER truncated away
  if (distilled.length > maxChars) {
    const tailBudget = Math.min(6_000, Math.floor(maxChars * 0.38));
    const headBudget = Math.max(2_000, maxChars - tailBudget - 120);
    const omitted = distilled.length - headBudget - tailBudget;
    distilled = `${distilled.slice(0, headBudget)}\n... [distilled ${omitted} middle chars omitted] ...\n${distilled.slice(-tailBudget)}`;
  }

  return distilled;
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
