import { diffLines } from "diff";
import type {
  TestIntegrityReport,
  TestIntegritySignal,
  VerificationStatusKind,
  VerificationTestCounts,
} from "./types";

const TEST_RUNNER_CMD_RE =
  /\b(vitest|jest|pytest|mocha|ava|tap|unittest|node\s+--test|npm\s+test|npm\s+run\s+test\b|pnpm\s+test|yarn\s+test|bun\s+test|cargo\s+test|go\s+test|runtests\.py|gradlew(?:\.bat)?\s+test|mvn\s+test)\b/i;

const ZERO_TESTS_RE =
  /(?:\b(?:no\s+test\s+files?\s+found|no\s+tests?\s+(?:found|ran|executed)|collected\s+0\s+items|running\s+0\s+tests|0\s+tests?\s+ran|ran\s+0\s+tests|\[no\s+test\s+files\])\b|\bTests\s+0\b|\bTest\s+Files\s+0\b|(?:[#ℹi]\s*)tests\s+0\b)/i;

const TEST_FILE_PATH_RE =
  /(?:^|[\\/])(?:__tests__[\\/]|tests?[\\/].+\.(?:[cm]?[jt]sx?|py|go|rs)$|.*\.(?:test|spec)\.[cm]?[jt]sx?$|test_[^\\/]+\.py$|[^\\/]+_test\.(?:py|go|rs)$)/i;

const ASSERTION_LINE_RE =
  /\b(?:expect\s*\(|assert(?:\.\w+)?\s*\(|assert\s+\S|assert_eq!\s*\(|assert_ne!\s*\(|assert!\s*\(|t\.(?:Error|Fatal|Fail)|should\.|chai\.)/i;

const SKIP_MARKER_RE =
  /\b(?:(?:it|test|describe|context|suite)\.(?:skip|todo|only)\s*\(|x(?:it|test|describe)\s*\(|@pytest\.mark\.skip|pytest\.skip\s*\(|unittest\.skip|t\.Skip\s*\(|#\[ignore\])/i;

const TAUTOLOGY_ASSERT_RE =
  /\b(?:expect\s*\(\s*(?:true|1|"ok"|'ok')\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual|BeTruthy)\s*\(\s*(?:true|1|"ok"|'ok')?\s*\)|assert(?:\.(?:ok|strictEqual|equal))?\s*\(\s*true\s*(?:,\s*true\s*)?\)|assert\s+True\b)/i;

const EMPTY_CATCH_SWALLOW_RE = /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}/;

export interface ParsedVerificationOutput {
  isTestCommand: boolean;
  effectiveStatus: VerificationStatusKind;
  reason: string | null;
  testCounts: VerificationTestCounts;
  zeroTestsDetected: boolean;
  allTestsSkipped: boolean;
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

export function parseVerificationOutput(
  command: string,
  output: string,
  exitCode: number
): ParsedVerificationOutput {
  const text = output || "";
  const isTestCmd = isTestRunnerCommand(command);
  const testCounts = extractTestCounts(text);

  if (exitCode !== 0) {
    return {
      isTestCommand: isTestCmd,
      effectiveStatus: "failed",
      reason: `Verification command exited with code ${exitCode}.`,
      testCounts,
      zeroTestsDetected: false,
      allTestsSkipped: false,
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
      effectiveStatus: "skipped",
      reason: "Verification command exited 0 but executed 0 tests.",
      testCounts,
      zeroTestsDetected: true,
      allTestsSkipped: false,
    };
  }

  if (allTestsSkipped) {
    return {
      isTestCommand: isTestCmd,
      effectiveStatus: "skipped",
      reason: `Verification command exited 0 but all ${testCounts.skipped} test(s) were skipped.`,
      testCounts,
      zeroTestsDetected: false,
      allTestsSkipped: true,
    };
  }

  return {
    isTestCommand: isTestCmd,
    effectiveStatus: "passed",
    reason: null,
    testCounts,
    zeroTestsDetected: false,
    allTestsSkipped: false,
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

  const addedSkips = countMatchingLines(addedLines, SKIP_MARKER_RE);
  const removedSkips = countMatchingLines(removedLines, SKIP_MARKER_RE);
  const removedAsserts = countMatchingLines(removedLines, ASSERTION_LINE_RE);
  const addedAsserts = countMatchingLines(addedLines, ASSERTION_LINE_RE);
  const addedTautologies = countMatchingLines(addedLines, TAUTOLOGY_ASSERT_RE);
  const addedSwallowCatch =
    addedLines.some((l) => EMPTY_CATCH_SWALLOW_RE.test(l)) &&
    !removedLines.some((l) => EMPTY_CATCH_SWALLOW_RE.test(l));

  let suspicious = false;
  if (addedSkips > removedSkips) {
    signals.add("skip_added");
    details.push(`${entry.path}: added ${addedSkips - removedSkips} test skip/todo/ignore marker(s).`);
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
