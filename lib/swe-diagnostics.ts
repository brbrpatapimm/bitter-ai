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

/**
 * Parses noisy multi-framework test/compiler outputs (pytest, Django unittest, node:test,
 * Vitest/Jest, tsc, cargo test) into a compact structured digest highlighting exact failing
 * tests, assertion diffs, and repo-internal `path:line` stack hotspots.
 */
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

  let framework: TestFailureDigest["framework"] = "generic";
  if (/pytest/i.test(command) || /={3,}\s*short test summary info\s*={3,}/i.test(text)) {
    framework = "pytest";
  } else if (/runtests\.py|unittest/i.test(command) || /^Ran \d+ tests? in /m.test(text)) {
    framework = "django-unittest";
  } else if (/node\s+--test/i.test(command) || /^# fail \d+/m.test(text)) {
    framework = "node-test";
  } else if (/vitest|jest/i.test(command)) {
    framework = "vitest-jest";
  } else if (/\btsc\b/i.test(command) || /error TS\d{4}:/.test(text)) {
    framework = "tsc";
  } else if (/cargo\s+(?:test|check)/i.test(command)) {
    framework = "cargo";
  }

  let passedCount: number | null = null;
  let failedCount = 0;
  let errorCount = 0;
  const failingTests = new Set<string>();
  const assertionSnippets: string[] = [];
  const stackHotspots = new Set<string>();

  // 1. Extract pass/fail/error counts (horizontal whitespace ONLY so digits never match across newlines!)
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
    const total = Number(uniRan[1]) || 0;
    passedCount = Math.max(0, total - failedCount - errorCount);
  }

  const nodePass = /^#\s+pass\s+(\d+)/m.exec(text);
  const nodeFail = /^#\s+fail\s+(\d+)/m.exec(text);
  if (nodePass) passedCount = Number(nodePass[1]) || 0;
  if (nodeFail) failedCount = Math.max(failedCount, Number(nodeFail[1]) || 0);

  // 2. Extract exact failing test identifiers
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // pytest: FAILED path/test.py::test_name - AssertionError...
    const pyFailedLine = /^FAILED\s+([^\s]+)(?:\s+-\s+(.+))?$/.exec(trimmed);
    if (pyFailedLine) {
      failingTests.add(pyFailedLine[1].slice(0, 140));
      if (pyFailedLine[2]) assertionSnippets.push(pyFailedLine[2].slice(0, 180));
    }

    // Django/unittest: FAIL: test_foo (app.tests.MyTest) or ERROR: test_bar (...)
    const uniHeader = /^(?:FAIL|ERROR):\s+([a-zA-Z0-9_.-]+(?:\s+\([^)]+\))?)/.exec(trimmed);
    if (uniHeader) {
      failingTests.add(uniHeader[1].slice(0, 140));
    }

    // node:test / vitest / jest: not ok 1 - test name  OR  ✖ test name
    const jsFail = /^(?:not ok \d+\s+-\s+|[✖×✕]\s+)(.+)$/.exec(trimmed);
    if (jsFail) {
      failingTests.add(jsFail[1].trim().slice(0, 140));
    }

    // tsc: path/file.ts(12,5): error TS2345: ...
    const tscErr = /^([^\s(]+)\((\d+),\d+\):\s+error\s+(TS\d+:\s*.+)$/.exec(trimmed);
    if (tscErr) {
      const rel = tscErr[1].replace(/\\/g, "/");
      stackHotspots.add(`${rel}:${tscErr[2]}`);
      failingTests.add(`${rel}:${tscErr[2]}`);
      assertionSnippets.push(tscErr[3].slice(0, 180));
    }

    // Assertions / Python exceptions
    if (
      /^(?:E\s+)?(?:AssertionError|TypeError|ValueError|AttributeError|KeyError|OperationalError|NotImplementedError|IndexError|RuntimeError|SyntaxError|ImportError)\b/.test(
        trimmed
      ) ||
      /^E\s+assert\b/.test(trimmed) ||
      /^(?:Expected|Actual|expected|actual)\b/.test(trimmed)
    ) {
      if (assertionSnippets.length < 6) {
        assertionSnippets.push(trimmed.slice(0, 180));
      }
    }

    // Python traceback hotspot: File "path/to/file.py", line 42, in func
    const pyFrame = /File\s+"([^"]+)",\s+line\s+(\d+)(?:,\s+in\s+([^\s]+))?/.exec(trimmed);
    if (pyFrame && !NOISE_PATH_RE.test(pyFrame[1])) {
      let filePath = pyFrame[1].replace(/\\/g, "/");
      if (cwd) {
        const normCwd = path.resolve(cwd).replace(/\\/g, "/");
        if (filePath.toLowerCase().startsWith(normCwd.toLowerCase() + "/")) {
          filePath = filePath.slice(normCwd.length + 1);
        }
      }
      const fn = pyFrame[3] ? ` (${pyFrame[3]})` : "";
      stackHotspots.add(`${filePath}:${pyFrame[2]}${fn}`);
    }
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

/**
 * Compares two consecutive test runs in the same turn to detect exact fixed tests,
 * newly introduced regressions, and stalled failures.
 */
export function computeRegressionDelta(
  prev: TestFailureDigest | null,
  curr: TestFailureDigest
): RegressionDelta {
  const currTotal = curr.failedCount + curr.errorCount;
  if (!prev) {
    return {
      previousFailures: currTotal,
      currentFailures: currTotal,
      fixedTests: [],
      newRegressions: [],
      persistingFailures: curr.failingTests,
      trend: "initial",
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

  return {
    previousFailures: prevTotal,
    currentFailures: currTotal,
    fixedTests,
    newRegressions,
    persistingFailures,
    trend,
  };
}

export function formatTestFailureDigestBlock(
  digest: TestFailureDigest,
  delta?: RegressionDelta
): string {
  const parts: string[] = [
    `<test_failure_digest framework="${digest.framework}" passed="${digest.passedCount ?? "?"}" failed="${digest.failedCount}" errors="${digest.errorCount}">`,
  ];
  if (delta && delta.trend !== "initial") {
    parts.push(
      `Delta vs previous run: ${delta.trend.toUpperCase()} (${delta.previousFailures} -> ${delta.currentFailures} total failures)`
    );
    if (delta.fixedTests.length > 0) {
      parts.push(`Fixed: ${delta.fixedTests.slice(0, 5).join(", ")}`);
    }
    if (delta.newRegressions.length > 0) {
      parts.push(
        `WARNING NEW REGRESSIONS: ${delta.newRegressions.slice(0, 5).join(", ")} — inspect or revert your last hunk before continuing!`
      );
    }
  }
  if (digest.failingTests.length > 0) {
    parts.push(`Failing tests: ${digest.failingTests.slice(0, 8).join(", ")}`);
  }
  if (digest.assertionSnippets.length > 0) {
    parts.push(`Assertions:\n${digest.assertionSnippets.map((s) => `  - ${s}`).join("\n")}`);
  }
  if (digest.stackHotspots.length > 0) {
    parts.push(`Repo stack hotspots: ${digest.stackHotspots.join(" -> ")}`);
  }
  parts.push("</test_failure_digest>");
  return parts.join("\n");
}

/**
 * OpenHands-inspired 4-Pattern Semantic Stuck & Oscillation Detector (upgraded with
 * regression-spiral tracking and Cross-Family Tournament auto-escalation).
 */
export class SemanticStuckDetector {
  private readonly actionFingerprints: string[] = [];
  private readonly readCountsByFile = new Map<string, number>();
  private readonly readLoopAlertLevel = new Map<string, number>();
  private lastTestDigest: TestFailureDigest | null = null;
  private consecutiveNoProgressTests = 0;
  private consecutiveRegressionRuns = 0;
  private pivotsIssued = 0;

  private hashFullTarget(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  }

  recordAction(toolName: string, target: string): void {
    const cleanTarget = (target || "").replace(/\s+/g, " ").trim();
    // Hash the FULL normalized target for long scripts so two distinct PowerShell/Python
    // queries sharing the same boilerplate header AND footer never falsely collide as identical.
    const fpTarget =
      cleanTarget.length > 96
        ? `${cleanTarget.slice(0, 44)}…#${this.hashFullTarget(cleanTarget)}`
        : cleanTarget;
    const fp = `${toolName}:${fpTarget}`;
    this.actionFingerprints.push(fp);
    if (this.actionFingerprints.length > 24) {
      this.actionFingerprints.shift();
    }
    if (toolName === "read_file" && cleanTarget) {
      const normFile = cleanTarget.toLowerCase();
      this.readCountsByFile.set(normFile, (this.readCountsByFile.get(normFile) ?? 0) + 1);
    } else if (toolName === "edit_file" || toolName === "write_file") {
      if (cleanTarget) {
        const normFile = cleanTarget.toLowerCase();
        this.readCountsByFile.delete(normFile);
        this.readLoopAlertLevel.delete(normFile);
      } else {
        this.readCountsByFile.clear();
        this.readLoopAlertLevel.clear();
      }
    }
  }

  recordTestDigest(digest: TestFailureDigest): {
    delta: RegressionDelta;
    stuck: StuckDetectionSignal;
  } {
    const delta = computeRegressionDelta(this.lastTestDigest, digest);
    this.lastTestDigest = digest;

    const totalFail = digest.failedCount + digest.errorCount;
    if (totalFail === 0) {
      this.consecutiveNoProgressTests = 0;
      this.consecutiveRegressionRuns = 0;
      return { delta, stuck: { stuck: false } };
    }

    if (delta.trend === "stalled") {
      this.consecutiveNoProgressTests += 1;
      this.consecutiveRegressionRuns = 0;
    } else if (delta.trend === "regressed") {
      this.consecutiveRegressionRuns += 1;
      this.consecutiveNoProgressTests += 1;
    } else {
      this.consecutiveNoProgressTests = 0;
      this.consecutiveRegressionRuns = 0;
    }

    if (this.consecutiveRegressionRuns >= 2) {
      this.pivotsIssued += 1;
      return {
        delta,
        stuck: {
          stuck: true,
          kind: "regression_spiral",
          severity: this.pivotsIssued >= 2 ? "escalate_tournament" : "pivot",
          reason: `2 consecutive edits increased test failures (${delta.previousFailures} -> ${delta.currentFailures})`,
          directive:
            "STUCK-DETECTOR (REGRESSION SPIRAL): Your last two edits broke additional previously-passing tests. STOP patching symptoms — re-examine the core invariant, revert any speculative hunk, or call `solve_with_tournament` to race 2 diverse model families in isolated Git worktrees!",
        },
      };
    }

    if (this.consecutiveNoProgressTests >= 2) {
      this.pivotsIssued += 1;
      return {
        delta,
        stuck: {
          stuck: true,
          kind: "no_progress_test_stall",
          severity: "escalate_tournament",
          reason: `${this.consecutiveNoProgressTests} consecutive test runs stalled at ${totalFail} failure(s): ${digest.failingTests.slice(0, 3).join(", ")}`,
          directive: `STUCK-DETECTOR (NO-PROGRESS STALL): Tests stalled at ${totalFail} failure(s) across ${this.consecutiveNoProgressTests} runs (${digest.failingTests.slice(0, 3).join(", ")}). Switch to a fundamentally different hypothesis OR immediately call \`solve_with_tournament\` to race Gemini + Claude in parallel Git worktrees with automatic Cross-Family Synthesis!`,
        },
      };
    }

    return { delta, stuck: { stuck: false } };
  }

  checkOscillationOrReadLoop(): StuckDetectionSignal {
    const n = this.actionFingerprints.length;
    // Detect A -> B -> A -> B oscillation over last 4 actions
    if (n >= 4) {
      const a1 = this.actionFingerprints[n - 4];
      const b1 = this.actionFingerprints[n - 3];
      const a2 = this.actionFingerprints[n - 2];
      const b2 = this.actionFingerprints[n - 1];
      if (a1 === a2 && b1 === b2 && a1 !== b1) {
        this.pivotsIssued += 1;
        return {
          stuck: true,
          kind: "oscillation_ab_loop",
          severity: "pivot",
          reason: `Alternating A->B->A->B loop detected (${a1} <-> ${b1})`,
          directive: `STUCK-DETECTOR (OSCILLATION): You are alternating between "${a1}" and "${b1}" without forward progress. Break this cycle immediately: step back, state a fresh root-cause hypothesis, edit the true root file, and verify.`,
        };
      }
    }

    // Detect reading the exact same file >=5 times without editing (escalating cleanly without
    // resetting the counter so repeated re-reads cannot silently loop 20+ times)
    for (const [file, count] of this.readCountsByFile.entries()) {
      const alerted = this.readLoopAlertLevel.get(file) ?? 0;
      if (count >= 5 && alerted < 1) {
        this.readLoopAlertLevel.set(file, 1);
        return {
          stuck: true,
          kind: "blind_re_read_loop",
          severity: "pivot",
          reason: `Read "${file}" ${count} times without editing`,
          directive: `STUCK-DETECTOR (RE-READ LOOP): You have read "${file}" ${count} times without applying an edit. Stop paging through this file — use \`search_code\` for a specific symbol or immediately apply a surgical \`edit_file\` + run tests now.`,
        };
      }
      if (count >= 8 && alerted < 2) {
        this.readLoopAlertLevel.set(file, 2);
        return {
          stuck: true,
          kind: "blind_re_read_loop",
          severity: "pivot",
          reason: `Read "${file}" ${count} times without editing (escalated)`,
          directive: `STUCK-DETECTOR (HARD RE-READ STOP): You have already read "${file}" ${count} times. Do NOT call \`read_file\` on "${file}" again — immediately synthesize your fix, apply an edit, or report your verified findings.`,
        };
      }
    }

    return { stuck: false };
  }

  getLastTestDigest(): TestFailureDigest | null {
    return this.lastTestDigest;
  }
}

export interface VerifyRetryDecision {
  attempt: number;
  maxAttempts: number;
  hypothesisAttempts: number;
  maxHypothesisAttempts: number;
  signature: string;
  status: "retry" | "pivot_hypothesis" | "hard_stop";
  directive: string;
}

const VERIFY_CMD_RE =
  /\b(?:npm\s+(?:test|run\s+(?:build|lint|typecheck|check|test|eval))|pnpm\s+(?:test|build|lint)|yarn\s+(?:test|build|lint)|tsc\b|eslint\b|vitest\b|jest\b|pytest\b|cargo\s+(?:test|check|build|clippy)|gradle(?:w)?\b|mvn\b|go\s+(?:test|build)|dotnet\s+(?:test|build)|python\s+-m\s+(?:pytest|unittest|py_compile)|node\s+--check)\b/i;

export function isVerificationCommand(toolName: string, commandOrTarget = ""): boolean {
  if (toolName === "run_verification" || toolName === "preview_web") return true;
  if (toolName === "run_command") return VERIFY_CMD_RE.test(commandOrTarget);
  return false;
}

export function normalizeVerifyErrorSignature(rawError: string, targetHint = ""): string {
  const cleaned = (rawError || "")
    .replace(/\r?\n/g, " ")
    .replace(/\b(?:line\s+\d+|:\d+(?::\d+)?|\(\d+,\d+\)|0x[0-9a-f]+|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[^\s]*|\d+ms|\d+\.\d+s)\b/gi, "#")
    .replace(/\s+/g, " ")
    .trim();
  const fileMatch = /([A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|java|kt|py|rs|go|cs|cpp|c|h|gradle|json|toml))\b/i.exec(
    `${cleaned} ${targetHint}`
  );
  const filePart = fileMatch ? fileMatch[1].toLowerCase() : "";
  const msgPart = cleaned.slice(0, 120).toLowerCase();
  return `${filePart ? `${filePart}:` : ""}${msgPart || "verify_failed"}`;
}

/**
 * Deterministic runtime verification-retry tracker (code counts, not the LLM).
 * - Counts ONLY failed verify/build/test cycles; resets cleanly to 0/6 on any passing verify.
 * - Enforces hard per-hypothesis pivot (2x same normalized error signature) and global task cap (6/6).
 * - Injects `attempt N/6` directly into context so the model reads the count without self-counting.
 */
export class VerifyRetryBudgetTracker {
  private totalAttempts = 0;
  private readonly countsBySignature = new Map<string, number>();
  private readonly maxHypothesisAttempts: number;
  private readonly maxAttempts: number;

  constructor(maxHypothesisAttempts = 2, maxAttempts = 6) {
    this.maxHypothesisAttempts = maxHypothesisAttempts;
    this.maxAttempts = maxAttempts;
  }

  recordPass(): void {
    this.totalAttempts = 0;
    this.countsBySignature.clear();
  }

  recordFailure(rawError: string, targetHint = ""): VerifyRetryDecision {
    this.totalAttempts += 1;
    const signature = normalizeVerifyErrorSignature(rawError, targetHint);
    const sigCount = (this.countsBySignature.get(signature) ?? 0) + 1;
    this.countsBySignature.set(signature, sigCount);

    if (this.totalAttempts >= this.maxAttempts) {
      return {
        attempt: this.totalAttempts,
        maxAttempts: this.maxAttempts,
        hypothesisAttempts: sigCount,
        maxHypothesisAttempts: this.maxHypothesisAttempts,
        signature,
        status: "hard_stop",
        directive: `<verify_retry_budget attempt="${this.totalAttempts}/${this.maxAttempts}" status="cap_reached">\nGlobal verify retry cap reached (${this.totalAttempts}/${this.maxAttempts}). STOP retrying immediately and report: (1) exact blocker/error, (2) every approach attempted, and (3) what was verified vs unverified.\n</verify_retry_budget>`,
      };
    }

    if (sigCount >= this.maxHypothesisAttempts) {
      return {
        attempt: this.totalAttempts,
        maxAttempts: this.maxAttempts,
        hypothesisAttempts: sigCount,
        maxHypothesisAttempts: this.maxHypothesisAttempts,
        signature,
        status: "pivot_hypothesis",
        directive: `<verify_retry_budget attempt="${this.totalAttempts}/${this.maxAttempts}" hypothesis_attempts="${sigCount}/${this.maxHypothesisAttempts}" status="pivot">\nSame error signature failed ${sigCount}/${this.maxHypothesisAttempts} times (attempt ${this.totalAttempts}/${this.maxAttempts}): "${signature}". STOP repeating this hypothesis — return to INVESTIGATE and adopt a genuinely different root-cause approach.\n</verify_retry_budget>`,
      };
    }

    return {
      attempt: this.totalAttempts,
      maxAttempts: this.maxAttempts,
      hypothesisAttempts: sigCount,
      maxHypothesisAttempts: this.maxHypothesisAttempts,
      signature,
      status: "retry",
      directive: `<verify_retry_budget attempt="${this.totalAttempts}/${this.maxAttempts}" status="retry">\nVerify failed (attempt ${this.totalAttempts}/${this.maxAttempts}). Code bug -> fix in IMPLEMENT; wrong assumption/regression -> pivot to INVESTIGATE. Check baseline lazily only if the error is outside your diff & unrelated symbol.\n</verify_retry_budget>`,
    };
  }

  getAttemptCount(): number {
    return this.totalAttempts;
  }
}
