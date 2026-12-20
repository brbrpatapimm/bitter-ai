import { expect, test } from "vitest";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { evaluateCanonicalTurnOutcome } from "@/lib/chat/turn-outcome/decision";

test("mixed pass and skip in Node spec output still passes when active tests ran", () => {
  const out = [
    "ℹ tests 2",
    "ℹ suites 0",
    "ℹ pass 1",
    "ℹ fail 0",
    "ℹ cancelled 0",
    "ℹ skipped 1",
    "ℹ todo 0",
  ].join("\n");
  const verdict = parseVerificationOutput("node --test --test-reporter=spec", out, 0);
  expect(verdict.effectiveStatus).toBe("passed");
  expect(verdict.allTestsSkipped).toBe(false);
  expect(verdict.testCounts.passed).toBe(1);
  expect(verdict.testCounts.skipped).toBe(1);
});

test("Node spec output with only todo or cancelled tests is treated as skipped", () => {
  const todoOut = "ℹ tests 1\nℹ pass 0\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 1\n";
  expect(parseVerificationOutput("node --test --test-reporter=spec", todoOut, 0).effectiveStatus).toBe("skipped");

  const cancelledOut = "ℹ tests 1\nℹ pass 0\nℹ fail 0\nℹ cancelled 1\nℹ skipped 0\nℹ todo 0\n";
  expect(parseVerificationOutput("node --test --test-reporter=spec", cancelledOut, 0).effectiveStatus).toBe("skipped");
});

test("build and lint commands without test counts stay passed on exit 0", () => {
  expect(parseVerificationOutput("npm run build", "Compiled successfully", 0).effectiveStatus).toBe("passed");
  expect(parseVerificationOutput("npm run lint", "No ESLint warnings or errors", 0).effectiveStatus).toBe("passed");
});

test("read-only questions stay verified without verification evidence while verify tasks do not", () => {
  expect(evaluateCanonicalTurnOutcome({ taskKind: "question", effectiveAppliedCount: 0, verification: null }).status).toBe("verified");
  expect(evaluateCanonicalTurnOutcome({ taskKind: "verify", effectiveAppliedCount: 0, verification: null }).status).toBe("completed_unverified");
});
