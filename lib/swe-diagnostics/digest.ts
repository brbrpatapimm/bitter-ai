import path from "node:path";

export interface TestFailureDigest {
  framework: "pytest" | "django-unittest" | "node-test" | "vitest-jest" | "tsc" | "cargo" | "generic";
  passedCount: number | null;
  failedCount: number;
  errorCount: number;
  failingTests: string[];
  assertionSnippets: string[];
  stackHotspots: string[];
}

export interface RegressionDelta {
  previousFailures: number;
  currentFailures: number;
  fixedTests: string[];
  newRegressions: string[];
  persistingFailures: string[];
  trend: "improved" | "regressed" | "stalled" | "initial";
}

export interface StuckDetectionSignal {
  stuck: boolean;
  kind?: "oscillation_ab_loop" | "no_progress_test_stall" | "regression_spiral" | "blind_re_read_loop";
  severity?: "pivot" | "escalate_tournament";
  reason?: string;
  directive?: string;
}

const NOISE_PATH_RE =
  /(?:site-packages|dist-packages|node_modules|\.venv|Python3\d+\\Lib|\/usr\/lib\/python|<frozen |internal\/modules)/i;

function detectTestFramework(command: string, text: string): TestFailureDigest["framework"] {
  if (/pytest/i.test(command) || /={3,}\s*short test summary info\s*={3,}/i.test(text)) return "pytest";
  if (/runtests\.py|unittest/i.test(command) || /^Ran \d+ tests? in /m.test(text)) return "django-unittest";
  if (/node\s+--test/i.test(command) || /^# fail \d+/m.test(text)) return "node-test";
  if (/vitest|jest/i.test(command)) return "vitest-jest";
  if (/\btsc\b/i.test(command) || /error TS\d{4}:/.test(text)) return "tsc";
  if (/cargo\s+(?:test|check)/i.test(command)) return "cargo";
  return "generic";
}

function extractTestCounts(text: string): { passedCount: number | null; failedCount: number; errorCount: number } {
  let passedCount: number | null = null;
  let failedCount = 0;
  let errorCount = 0;

  const pytestFailed = /\b(\d+)[ \t]+failed\b/i.exec(text);
  const pytestPassed = /\b(\d+)[ \t]+passed\b/i.exec(text);
  const pytestErrors = /\b(\d+)[ \t]+errors?\b/i.exec(text);
  if (pytestFailed) failedCount = Math.max(failedCount, Number(pytestFailed[1]) || 0);
  if (pytestPassed) passedCount = Number(pytestPassed[1]) || 0;
  if (pytestErrors) errorCount = Math.max(errorCount, Number(pytestErrors[1]) || 0);

  const uniRan = /Ran\s+(\d+)\s+tests?\s+in/i.exec(text);
  const uniFail = /FAILED\s*\(([^)]+)\)/i.exec(text);
  if (uniFail) {
    const fMatch = /failures=(\d+)/i.exec(uniFail[1]);
    const eMatch = /errors=(\d+)/i.exec(uniFail[1]);
    if (fMatch) failedCount = Math.max(failedCount, Number(fMatch[1]) || 0);
    if (eMatch) errorCount = Math.max(errorCount, Number(eMatch[1]) || 0);
  }
  if (uniRan && passedCount === null) {
    passedCount = Math.max(0, (Number(uniRan[1]) || 0) - failedCount - errorCount);
  }

  const nodePass = /^#\s+pass\s+(\d+)/m.exec(text);
  const nodeFail = /^#\s+fail\s+(\d+)/m.exec(text);
  if (nodePass) passedCount = Number(nodePass[1]) || 0;
  if (nodeFail) failedCount = Math.max(failedCount, Number(nodeFail[1]) || 0);
  return { passedCount, failedCount, errorCount };
}

function collectLineSignals(
  trimmed: string,
  cwd: string | undefined,
  failingTests: Set<string>,
  assertionSnippets: string[],
  stackHotspots: Set<string>
): void {
  const pyFailedLine = /^FAILED\s+([^\s]+)(?:\s+-\s+(.+))?$/.exec(trimmed);
  if (pyFailedLine) {
    failingTests.add(pyFailedLine[1].slice(0, 140));
    if (pyFailedLine[2]) assertionSnippets.push(pyFailedLine[2].slice(0, 180));
  }

  const uniHeader = /^(?:FAIL|ERROR):\s+([a-zA-Z0-9_.-]+(?:\s+\([^)]+\))?)/.exec(trimmed);
  if (uniHeader) failingTests.add(uniHeader[1].slice(0, 140));

  const jsFail = /^(?:not ok \d+\s+-\s+|[✖×✕]\s+)(.+)$/.exec(trimmed);
  if (jsFail) failingTests.add(jsFail[1].trim().slice(0, 140));

  const tscErr = /^([^\s(]+)\((\d+),\d+\):\s+error\s+(TS\d+:\s*.+)$/.exec(trimmed);
  if (tscErr) {
    const loc = `${tscErr[1].replace(/\\/g, "/")}:${tscErr[2]}`;
    stackHotspots.add(loc);
    failingTests.add(loc);
    assertionSnippets.push(tscErr[3].slice(0, 180));
  }

  if (
    assertionSnippets.length < 6 &&
    (/^(?:E\s+)?(?:AssertionError|TypeError|ValueError|AttributeError|KeyError|OperationalError|NotImplementedError|IndexError|RuntimeError|SyntaxError|ImportError)\b/.test(trimmed) ||
      /^E\s+assert\b/.test(trimmed) ||
      /^(?:Expected|Actual|expected|actual)\b/.test(trimmed))
  ) {
    assertionSnippets.push(trimmed.slice(0, 180));
  }

  const pyFrame = /File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+([^\s]+))?/.exec(trimmed);
  if (pyFrame && !NOISE_PATH_RE.test(pyFrame[1])) {
    let filePath = pyFrame[1].replace(/\\/g, "/");
    if (cwd) {
      const normCwd = path.resolve(cwd).replace(/\\/g, "/");
      if (filePath.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
        filePath = filePath.slice(normCwd.length + 1);
      }
    }
    stackHotspots.add(`${filePath}:${pyFrame[2]}${pyFrame[3] ? ` (${pyFrame[3]})` : ""}`);
  }
}

export function parseTestFailureDigest(
  command: string,
  output: string,
  exitCode: number,
  cwd?: string
): TestFailureDigest | null {
  const text = (output || "").replace(/\r\n/g, "\n");
  if (!text.trim()) return null;

  const isTestOrCheckCmd =
    /\b(pytest|runtests\.py|unittest|vitest|jest|node\s+--test|npm\s+(?:run\s+)?test|cargo\s+(?:test|check)|tsc\b|mypy|pyright|go\s+test)\b/i.test(
      command
    );
  if (!isTestOrCheckCmd && exitCode === 0) return null;

  const framework = detectTestFramework(command, text);
  const counts = extractTestCounts(text);
  let { failedCount } = counts;
  const { passedCount, errorCount } = counts;

  const failingTests = new Set<string>();
  const assertionSnippets: string[] = [];
  const stackHotspots = new Set<string>();

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) collectLineSignals(trimmed, cwd, failingTests, assertionSnippets, stackHotspots);
  }

  if (exitCode !== 0 && failingTests.size > failedCount + errorCount) {
    failedCount = Math.max(failedCount, failingTests.size - errorCount);
  }
  if (exitCode !== 0 && failedCount === 0 && errorCount === 0) {
    failedCount = 1;
  }

  return {
    framework,
    passedCount,
    failedCount,
    errorCount,
    failingTests: Array.from(failingTests).slice(0, 12),
    assertionSnippets: Array.from(new Set(assertionSnippets)).slice(0, 6),
    stackHotspots: Array.from(stackHotspots).slice(-8),
  };
}

export function computeRegressionDelta(
  prev: TestFailureDigest | null,
  curr: TestFailureDigest
): RegressionDelta {
  const currTotal = curr.failedCount + curr.errorCount;
  if (!prev) {
    return {
      previousFailures: currTotal, currentFailures: currTotal,
      fixedTests: [], newRegressions: [], persistingFailures: curr.failingTests, trend: "initial",
    };
  }
  const prevTotal = prev.failedCount + prev.errorCount;
  const prevSet = new Set(prev.failingTests);
  const currSet = new Set(curr.failingTests);
  const fixedTests = prev.failingTests.filter((t) => !currSet.has(t));
  const newRegressions = curr.failingTests.filter((t) => !prevSet.has(t));
  const persistingFailures = curr.failingTests.filter((t) => prevSet.has(t));

  let trend: RegressionDelta["trend"] = "stalled";
  if (currTotal < prevTotal || (fixedTests.length > 0 && newRegressions.length === 0)) {
    trend = "improved";
  } else if (currTotal > prevTotal || newRegressions.length > fixedTests.length) {
    trend = "regressed";
  }

  return { previousFailures: prevTotal, currentFailures: currTotal, fixedTests, newRegressions, persistingFailures, trend };
}

export function formatTestFailureDigestBlock(
  digest: TestFailureDigest,
  delta?: RegressionDelta
): string {
  const parts: string[] = [
    `<test_failure_digest framework="${digest.framework}" passed="${digest.passedCount ?? "?"}" failed="${digest.failedCount}" errors="${digest.errorCount}">`,
  ];
  if (delta && delta.trend !== "initial") {
    parts.push(`Delta vs previous run: ${delta.trend.toUpperCase()} (${delta.previousFailures} -> ${delta.currentFailures} total failures)`);
    if (delta.fixedTests.length > 0) parts.push(`Fixed: ${delta.fixedTests.slice(0, 5).join(", ")}`);
    if (delta.newRegressions.length > 0) {
      parts.push(`WARNING NEW REGRESSIONS: ${delta.newRegressions.slice(0, 5).join(", ")} — inspect or revert your last hunk before continuing!`);
    }
  }
  if (digest.failingTests.length > 0) parts.push(`Failing tests: ${digest.failingTests.slice(0, 8).join(", ")}`);
  if (digest.assertionSnippets.length > 0) {
    parts.push(`Assertions:\n${digest.assertionSnippets.map((s) => `  - ${s}`).join("\n")}`);
  }
  if (digest.stackHotspots.length > 0) parts.push(`Repo stack hotspots: ${digest.stackHotspots.join(" -> ")}`);
  parts.push("</test_failure_digest>");
  return parts.join("\n");
}
