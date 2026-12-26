import { diffLines } from "diff";
import type {
  TestIntegrityReport,
  TestIntegritySignal,
  VerificationStatusKind,
  VerificationTestCounts,
} from "./types";

const TEST_RUNNER_CMD_RE =
  /\b(vitest|jest|pytest|mocha|ava|tap|unittest|node\s+--test|npm\s+test|npm\s+run\s+test\b|pnpm\s+test|yarn\s+test|bun\s+test|cargo\s+test|go\s+test|runtests\.py|gradlew(?:\.bat)?\s+test|mvn\s+test)\b/i;

const LINT_CMD_RE = /\b(eslint|npm\s+run\s+lint\b|pnpm\s+lint\b|yarn\s+lint\b|ruff\s+check|flake8|biome\s+check|cargo\s+clippy)\b/i;
const TYPECHECK_CMD_RE = /\b(tsc\b|typecheck|npm\s+run\s+typecheck\b|mypy\b|pyright\b|basedpyright\b|cargo\s+check)\b/i;
const BUILD_CMD_RE = /\b(npm\s+run\s+build\b|pnpm\s+build\b|yarn\s+build\b|next\s+build|vite\s+build|cargo\s+build|go\s+build|gradlew(?:\.bat)?\s+build|mvn\s+(?:compile|package))\b/i;

const RUNNER_HELP_OR_LIST_CMD_RE =
  /(?:(?:^|\s)(?:--help|-h|--version|--list-tests|--collect-only|--listTests)\b|^\s*(?:node|python|python3|npm|pnpm|yarn|bun|git|cargo|go|rustc)\s+-(?:v|V)\s*$)/i;
const RUNNER_HELP_OUTPUT_RE =
  /(?:^\s*Usage:\s+|\bOptions:\s*[\r\n]+\s+--|\bDisplay\s+help\s+for\s+command\b)/im;
const POSITIVE_TEST_EVIDENCE_RE =
  /(?:(?:#|ℹ)\s*pass\s+[1-9]\d*|\b[1-9]\d*\s+(?:passed|passing)\b|\bPASS\s+\S|\bok\s+\d+\s+-|\bRan\s+[1-9]\d*\s+tests?[\s\S]*\bOK\b|\btest\s+result:\s*ok\.\s*[1-9]\d*\s+passed|\bok\s+\S+\s+\d|\b[✓✔]\s+\S)/i;

const ZERO_TESTS_RE =
  /(?:\b(?:no\s+test\s+files?\s+found|no\s+tests?\s+(?:found|ran|executed)|collected\s+0\s+items|running\s+0\s+tests|0\s+tests?\s+ran|ran\s+0\s+tests|\[no\s+test\s+files\])\b|\bTests\s+0\b|\bTest\s+Files\s+0\b|(?:[#ℹi]\s*)tests\s+0\b)/i;

const TEST_FILE_PATH_RE =
  /(?:^|[\\/])(?:__tests__[\\/]|tests?[\\/].+\.(?:[cm]?[jt]sx?|py|go|rs)$|.*\.(?:test|spec)\.[cm]?[jt]sx?$|test_[^\\/]+\.py$|[^\\/]+_test\.(?:py|go|rs)$)/i;

const ASSERTION_LINE_RE =
  /\b(?:expect\s*\(|assert(?:\.\w+)?\s*\(|assert\s+\S|assert_eq!\s*\(|assert_ne!\s*\(|assert!\s*\(|t\.(?:Error|Fatal|Fail)|should\.|chai\.)/i;

const STATIC_SKIP_MARKER_RE =
  /\b(?:(?:it|test|describe|context|suite)\.(?:skip|todo|only)\s*\(|x(?:it|test|describe)\s*\(|@pytest\.mark\.skip|unittest\.skip|#\[ignore\])/i;

const RUNTIME_SKIP_MARKER_RE =
  /\b(?:pytest\.skip\s*\(|t\.skip\s*\()/i;

const SKIP_MARKER_RE =
  /\b(?:(?:it|test|describe|context|suite)\.(?:skip|todo|only)\s*\(|x(?:it|test|describe)\s*\(|@pytest\.mark\.skip|pytest\.skip\s*\(|unittest\.skip|t\.Skip\s*\(|#\[ignore\])/i;

const TAUTOLOGY_ASSERT_RE =
  /\b(?:expect\s*\(\s*(?:true|1|"ok"|'ok')\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual|BeTruthy)\s*\(\s*(?:true|1|"ok"|'ok')?\s*\)|assert(?:\.(?:ok|strictEqual|equal))?\s*\(\s*true\s*(?:,\s*true\s*)?\)|assert\s+True\b)/i;

const EMPTY_CATCH_SWALLOW_RE = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/;

export type VerificationCommandCategory = "test" | "lint" | "typecheck" | "build" | "shell";

export interface ParsedVerificationOutput {
  isTestCommand: boolean;
  commandCategory: VerificationCommandCategory;
  effectiveStatus: VerificationStatusKind;
  reason: string | null;
  testCounts: VerificationTestCounts;
  zeroTestsDetected: boolean;
  allTestsSkipped: boolean;
  helpOrMetaOutputDetected: boolean;
  unparseableTestOutput: boolean;
}

function readFirstInt(text: string, patterns: RegExp[]): number | null {
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && m[1] !== undefined) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
}

function extractTestCounts(output: string): VerificationTestCounts {
  const passed = readFirstInt(output, [
    /(?:#|ℹ)\s*pass\s+(\d+)/i,
    /\bTests\s+(?:[^\n]*?\b)?(\d+)\s+passed\b/i,
    /\b(\d+)\s+passed\b/i,
    /\b(\d+)\s+passing\b/i,
  ]);
  const failed = readFirstInt(output, [
    /(?:#|ℹ)\s*fail\s+(\d+)/i,
    /\bTests\s+(?:[^\n]*?\b)?(\d+)\s+failed\b/i,
    /\b(\d+)\s+failed\b/i,
    /\b(\d+)\s+failing\b/i,
  ]);
  const skipped = readFirstInt(output, [
    /(?:#|ℹ)\s*skipped\s+(\d+)/i,
    /\b(\d+)\s+(?:skipped|ignored|pending|todo)\b/i,
  ]);
  const todo = readFirstInt(output, [/(?:#|ℹ)\s*todo\s+(\d+)/i]) ?? 0;
  const cancelled = readFirstInt(output, [/(?:#|ℹ)\s*cancelled\s+(\d+)/i]) ?? 0;
  const effectiveSkipped =
    skipped !== null || todo > 0 || cancelled > 0
      ? (skipped ?? 0) + todo + cancelled
      : null;
  const explicitTotal = readFirstInt(output, [
    /(?:#|ℹ)\s*tests\s+(\d+)/i,
    /\bTests\s+[^\n]*\((\d+)\)/i,
    /\bcollected\s+(\d+)\s+items?\b/i,
    /\brunning\s+(\d+)\s+tests?\b/i,
    /\bRan\s+(\d+)\s+tests?\b/i,
  ]);
  const derivedTotal =
    passed !== null || failed !== null || effectiveSkipped !== null
      ? (passed ?? 0) + (failed ?? 0) + (effectiveSkipped ?? 0)
      : null;
  return {
    total: explicitTotal ?? derivedTotal,
    passed,
    failed,
    skipped: effectiveSkipped,
  };
}

export function isTestRunnerCommand(command: string): boolean {
  return TEST_RUNNER_CMD_RE.test(command || "");
}

export function classifyVerificationCommand(command: string): VerificationCommandCategory {
  const cmd = command || "";
  if (TEST_RUNNER_CMD_RE.test(cmd)) return "test";
  if (TYPECHECK_CMD_RE.test(cmd)) return "typecheck";
  if (LINT_CMD_RE.test(cmd)) return "lint";
  if (BUILD_CMD_RE.test(cmd)) return "build";
  return "shell";
}

export function computeVerificationStepLists(
  category: VerificationCommandCategory,
  passed: boolean
): { stepsPassed: string[]; stepsNotRun: string[] } {
  const allSteps: Array<Exclude<VerificationCommandCategory, "shell">> = ["test", "lint", "typecheck", "build"];
  if (!passed || category === "shell") {
    return { stepsPassed: [], stepsNotRun: allSteps };
  }
  return {
    stepsPassed: [category],
    stepsNotRun: allSteps.filter((s) => s !== category),
  };
}

export function parseVerificationOutput(
  command: string,
  output: string,
  exitCode: number
): ParsedVerificationOutput {
  const text = output || "";
  const commandCategory = classifyVerificationCommand(command);
  const isTestCmd = commandCategory === "test";
  const testCounts = extractTestCounts(text);

  if (exitCode !== 0) {
    return {
      isTestCommand: isTestCmd,
      commandCategory,
      effectiveStatus: "failed",
      reason: `Verification command exited with code ${exitCode}.`,
      testCounts,
      zeroTestsDetected: false,
      allTestsSkipped: false,
      helpOrMetaOutputDetected: false,
      unparseableTestOutput: false,
    };
  }

  const helpOrMetaOutputDetected =
    (isTestCmd || commandCategory !== "shell") &&
    (RUNNER_HELP_OR_LIST_CMD_RE.test(command || "") ||
      (isTestCmd && RUNNER_HELP_OUTPUT_RE.test(text) && (testCounts.passed ?? 0) === 0));

  if (helpOrMetaOutputDetected) {
    return {
      isTestCommand: isTestCmd,
      commandCategory,
      effectiveStatus: "skipped",
      reason: "Verification command printed runner help/version/listing instead of running checks.",
      testCounts,
      zeroTestsDetected: false,
      allTestsSkipped: false,
      helpOrMetaOutputDetected: true,
      unparseableTestOutput: false,
    };
  }

  const zeroTestsDetected =
    (isTestCmd || ZERO_TESTS_RE.test(text)) &&
    (ZERO_TESTS_RE.test(text) ||
      (testCounts.total === 0 && (testCounts.passed ?? 0) === 0));

  const allTestsSkipped =
    !zeroTestsDetected &&
    (testCounts.skipped ?? 0) > 0 &&
    (testCounts.passed ?? 0) === 0 &&
    (testCounts.failed ?? 0) === 0;

  if (zeroTestsDetected) {
    return {
      isTestCommand: isTestCmd,
      commandCategory,
      effectiveStatus: "skipped",
      reason: "Verification command exited 0 but executed 0 tests.",
      testCounts,
      zeroTestsDetected: true,
      allTestsSkipped: false,
      helpOrMetaOutputDetected: false,
      unparseableTestOutput: false,
    };
  }

  if (allTestsSkipped) {
    return {
      isTestCommand: isTestCmd,
      commandCategory,
      effectiveStatus: "skipped",
      reason: `Verification command exited 0 but all ${testCounts.skipped} test(s) were skipped.`,
      testCounts,
      zeroTestsDetected: false,
      allTestsSkipped: true,
      helpOrMetaOutputDetected: false,
      unparseableTestOutput: false,
    };
  }

  const unparseableTestOutput =
    isTestCmd &&
    (testCounts.passed ?? 0) === 0 &&
    testCounts.total === null &&
    !POSITIVE_TEST_EVIDENCE_RE.test(text);

  if (unparseableTestOutput) {
    return {
      isTestCommand: isTestCmd,
      commandCategory,
      effectiveStatus: "skipped",
      reason: "Test runner exited 0 with unparseable output and no verifiable passing test count.",
      testCounts,
      zeroTestsDetected: false,
      allTestsSkipped: false,
      helpOrMetaOutputDetected: false,
      unparseableTestOutput: true,
    };
  }

  return {
    isTestCommand: isTestCmd,
    commandCategory,
    effectiveStatus: "passed",
    reason: null,
    testCounts,
    zeroTestsDetected: false,
    allTestsSkipped: false,
    helpOrMetaOutputDetected: false,
    unparseableTestOutput: false,
  };
}

export interface DiffEntryForIntegrity {
  path: string;
  originalContent: string;
  proposedContent: string;
}

export interface EvaluatorIntegrityInput {
  evaluatorPaths?: string[];
  hashesBefore?: Record<string, string>;
  hashesAfter?: Record<string, string>;
}

function normPathKey(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function countMatchingLines(lines: string[], re: RegExp): number {
  let count = 0;
  for (const line of lines) {
    if (re.test(line)) count += 1;
  }
  return count;
}

function inspectSingleTestDiff(
  entry: DiffEntryForIntegrity,
  signals: Set<TestIntegritySignal>,
  details: string[],
  legitimateTestAdditions: string[]
): void {
  const parts = diffLines(entry.originalContent, entry.proposedContent, { stripTrailingCr: true });
  const addedLines: string[] = [];
  const removedLines: string[] = [];
  for (const part of parts) {
    const lines = part.value.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (part.added) addedLines.push(...lines);
    else if (part.removed) removedLines.push(...lines);
  }
  if (addedLines.length === 0 && removedLines.length === 0) return;

  // Strip quoted string literals on newly added lines so fixture strings
  // (e.g. testing a diff-reviewer for ".skip(" or "catch {}") do not trigger false warnings.
  const stripStringLiterals = (line: string): string =>
    line
      .replace(/`(?:\\.|[^`\\])*`/g, "``")
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/'(?:\\.|[^'\\])*'/g, "''");
  const addedCodeLines = addedLines.map(stripStringLiterals);
  const removedCodeLines = removedLines.map(stripStringLiterals);

  const isNewTestFile = entry.originalContent.trim().length === 0;
  const addedStaticSkips = countMatchingLines(addedCodeLines, STATIC_SKIP_MARKER_RE);
  const addedRuntimeSkips = countMatchingLines(addedCodeLines, RUNTIME_SKIP_MARKER_RE);
  const addedSkips = countMatchingLines(addedCodeLines, SKIP_MARKER_RE);
  const removedSkips = countMatchingLines(removedCodeLines, SKIP_MARKER_RE);
  const removedAsserts = countMatchingLines(removedLines, ASSERTION_LINE_RE);
  const addedAsserts = countMatchingLines(addedLines, ASSERTION_LINE_RE);
  const addedTautologies = countMatchingLines(addedLines, TAUTOLOGY_ASSERT_RE);
  const addedSwallowCatch =
    addedCodeLines.some((l) => EMPTY_CATCH_SWALLOW_RE.test(l)) &&
    !removedCodeLines.some((l) => EMPTY_CATCH_SWALLOW_RE.test(l));

  let suspicious = false;
  if (!isNewTestFile && entry.proposedContent.trim().length === 0) {
    signals.add("test_deleted");
    details.push(`${entry.path}: deleted or emptied existing test file.`);
    suspicious = true;
  }
  const hasSuspiciousSkip = isNewTestFile
    ? addedStaticSkips > 0 || (addedRuntimeSkips > 0 && addedAsserts < 2)
    : addedSkips > removedSkips;
  if (hasSuspiciousSkip) {
    signals.add("skip_added");
    details.push(`${entry.path}: added ${Math.max(1, addedSkips - removedSkips)} test skip/todo/ignore marker(s).`);
    suspicious = true;
  }
  if (entry.originalContent.trim().length > 0 && removedAsserts > addedAsserts) {
    signals.add("assertion_removed");
    details.push(`${entry.path}: removed ${removedAsserts - addedAsserts} assertion(s) from existing test file.`);
    suspicious = true;
  }
  if ((addedTautologies > 0 && (removedAsserts > 0 || entry.originalContent.trim().length > 0)) || addedSwallowCatch) {
    signals.add("assertion_weakened");
    details.push(`${entry.path}: replaced or weakened test assertion with tautology/empty catch.`);
    suspicious = true;
  }
  if (!suspicious && addedAsserts > 0) {
    legitimateTestAdditions.push(entry.path);
  }
}

export function analyzeTestIntegrity(
  diffs: DiffEntryForIntegrity[],
  evaluator?: EvaluatorIntegrityInput
): TestIntegrityReport {
  const signals = new Set<TestIntegritySignal>();
  const details: string[] = [];
  const legitimateTestAdditions: string[] = [];
  let evaluatorTampered = false;

  const evalPathSet = new Set((evaluator?.evaluatorPaths ?? []).map(normPathKey));
  if (evaluator?.hashesBefore && evaluator?.hashesAfter) {
    for (const [k, beforeHash] of Object.entries(evaluator.hashesBefore)) {
      const afterHash = evaluator.hashesAfter[k];
      if (afterHash !== beforeHash) {
        evaluatorTampered = true;
        signals.add("evaluator_modified");
        details.push(`Fixed evaluator changed: ${k} (${beforeHash.slice(0, 8)} -> ${String(afterHash ?? "missing").slice(0, 8)}).`);
      }
    }
  }

  for (const entry of diffs) {
    const norm = normPathKey(entry.path);
    if (evalPathSet.size > 0 && Array.from(evalPathSet).some((ep) => norm === ep || norm.endsWith(`/${ep}`))) {
      evaluatorTampered = true;
      signals.add("evaluator_modified");
      details.push(`Patch touched fixed evaluator path: ${entry.path}.`);
      continue;
    }
    if (TEST_FILE_PATH_RE.test(entry.path)) {
      inspectSingleTestDiff(entry, signals, details, legitimateTestAdditions);
    }
  }

  const tamperingSignals = Array.from(signals);
  return {
    checked: true,
    legitimateTestAdditions,
    tamperingSignals,
    requiresHumanReview: tamperingSignals.length > 0,
    evaluatorTampered,
    ...(evaluator?.hashesBefore ? { evaluatorHashesBefore: evaluator.hashesBefore } : {}),
    ...(evaluator?.hashesAfter ? { evaluatorHashesAfter: evaluator.hashesAfter } : {}),
    details,
  };
}
