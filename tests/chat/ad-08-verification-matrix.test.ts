import { describe, expect, it } from "vitest";
import {
  analyzeTestIntegrity,
  classifyVerificationCommand,
  computeVerificationStepLists,
  parseVerificationOutput,
} from "@/lib/chat/turn-outcome/verifier";
import {
  buildTurnOutcomeItem,
  evaluateCanonicalTurnOutcome,
  partitionDiagnosticRegressions,
  validateVerificationEvidenceScope,
} from "@/lib/chat/turn-outcome/decision";
import { buildAgentActivitySummary } from "@/components/app/overview/activity-summary";
import type { MessageData } from "@/lib/types";
import type { VerificationEvidence } from "@/lib/chat/turn-outcome/types";

const NOW = "2026-12-21T16:00:00.000Z";

function makeBaseEvidence(overrides: Partial<VerificationEvidence> = {}): VerificationEvidence {
  return {
    status: "passed",
    command: "npm run test:unit",
    exitCode: 0,
    ranAt: NOW,
    kind: "test",
    runId: "run-current",
    workspaceId: "ws-1",
    testCounts: { total: 5, passed: 5, failed: 0, skipped: 0 },
    zeroTestsDetected: false,
    allTestsSkipped: false,
    startedFingerprint: "fp-aaa",
    verifiedFingerprint: "fp-aaa",
    currentFingerprint: "fp-aaa",
    stale: false,
    stepsPassed: ["test"],
    stepsNotRun: ["lint", "typecheck", "build"],
    ...overrides,
  };
}

describe("Card 08 · Single verification decision across model, UI, and queue", () => {
  it("classifies test, lint, typecheck, build, and shell commands and rejects help/version/unparseable test outputs", () => {
    expect(classifyVerificationCommand("npm run test:unit")).toBe("test");
    expect(classifyVerificationCommand("npm run lint")).toBe("lint");
    expect(classifyVerificationCommand("npx tsc --noEmit")).toBe("typecheck");
    expect(classifyVerificationCommand("npm run build")).toBe("build");
    expect(classifyVerificationCommand("echo hello")).toBe("shell");

    // Runner --help with exit 0 MUST NOT pass
    const helpRes = parseVerificationOutput(
      "npx vitest --help",
      "Usage: vitest [options]\nOptions:\n  --run  Run once\n",
      0
    );
    expect(helpRes.effectiveStatus).toBe("skipped");
    expect(helpRes.helpOrMetaOutputDetected).toBe(true);

    // Test runner exiting 0 with unparseable output and 0 passed evidence MUST NOT pass
    const unparseable = parseVerificationOutput("npm test", "Finished custom wrapper script cleanly.\n", 0);
    expect(unparseable.effectiveStatus).toBe("skipped");
    expect(unparseable.unparseableTestOutput).toBe(true);

    // Valid build with 0 tests passes as build, while explicitly keeping test in stepsNotRun
    const buildRes = parseVerificationOutput("npm run build", "Compiled successfully in 1.8s\n", 0);
    expect(buildRes.effectiveStatus).toBe("passed");
    expect(buildRes.commandCategory).toBe("build");
    const steps = computeVerificationStepLists(buildRes.commandCategory, true);
    expect(steps.stepsPassed).toEqual(["build"]);
    expect(steps.stepsNotRun).toContain("test");
  });

  it("enforces the complete 10-state verification outcome matrix with zero false verified results", () => {
    // 1. pass valid
    const passValid = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: makeBaseEvidence(),
    });
    expect(passValid.status).toBe("verified");
    expect(passValid.queueAction).toBe("continue");

    // 2. failed
    const failed = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verificationFailed: true,
      verification: makeBaseEvidence({ status: "failed", exitCode: 1, reason: "2 tests failed" }),
    });
    expect(failed.status).toBe("failed");
    expect(failed.queueAction).toBe("pause");

    // 3. zero tests
    const zero = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: makeBaseEvidence({
        status: "skipped",
        zeroTestsDetected: true,
        testCounts: { total: 0, passed: 0, failed: 0, skipped: 0 },
      }),
    });
    expect(zero.status).toBe("completed_unverified");

    // 4. all skipped
    const skipped = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: makeBaseEvidence({
        status: "skipped",
        allTestsSkipped: true,
        testCounts: { total: 3, passed: 0, failed: 0, skipped: 3 },
      }),
    });
    expect(skipped.status).toBe("completed_unverified");

    // 5. unavailable runner
    const unavailable = evaluateCanonicalTurnOutcome({
      taskKind: "verify",
      effectiveAppliedCount: 0,
      verification: makeBaseEvidence({ status: "unavailable", reason: "pytest not installed" }),
    });
    expect(unavailable.status).toBe("completed_unverified");

    // 6. stale (modified during run OR after run OR from earlier run)
    const staleMidRun = validateVerificationEvidenceScope(
      makeBaseEvidence({ startedFingerprint: "fp-1", verifiedFingerprint: "fp-2" }),
      { runId: "run-current", workspaceId: "ws-1", currentFingerprint: "fp-2" }
    );
    expect(staleMidRun?.stale).toBe(true);
    expect(staleMidRun?.modifiedDuringRun).toBe(true);
    expect(
      evaluateCanonicalTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 1, verification: staleMidRun }).status
    ).toBe("completed_unverified");

    const staleOldTurn = validateVerificationEvidenceScope(
      makeBaseEvidence({ runId: "run-previous-turn" }),
      { runId: "run-current", workspaceId: "ws-1", currentFingerprint: "fp-aaa" }
    );
    expect(staleOldTurn?.stale).toBe(true);
    expect(
      evaluateCanonicalTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 1, verification: staleOldTurn }).status
    ).toBe("completed_unverified");

    // 7. cancelled (ignores even a green verification event)
    const cancelled = evaluateCanonicalTurnOutcome({
      aborted: true,
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: makeBaseEvidence(),
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.queueAction).toBe("pause");

    // 8. partial
    const partial = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      exitedByLimit: true,
      partialDetails: { completedCount: 1, totalCount: 3, remainingItems: ["Update docs"] },
    });
    expect(partial.status).toBe("partial");
    expect(partial.queueAction).toBe("pause");

    // 9. no changes
    const noChanges = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 0,
      alreadySatisfied: false,
    });
    expect(noChanges.status).toBe("no_changes");
    expect(noChanges.queueAction).toBe("offer_retry");

    // 10. review required (deleted test file, weakened assertion, or tampered evaluator)
    const deletedTestReport = analyzeTestIntegrity([
      {
        path: "tests/billing.test.ts",
        originalContent: "test('charges tax', () => { expect(total(10)).toBe(11); });\n",
        proposedContent: "",
      },
    ]);
    expect(deletedTestReport.requiresHumanReview).toBe(true);
    expect(deletedTestReport.tamperingSignals).toContain("test_deleted");

    const reviewBlocked = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: makeBaseEvidence(),
      testIntegrity: deletedTestReport,
    });
    expect(reviewBlocked.status).toBe("blocked");
    expect(reviewBlocked.queueAction).toBe("pause");
  });

  it("separates pre-existing diagnostics from new regressions and aligns Activity summary for build-only & cancelled turns", () => {
    const diagDiff = partitionDiagnosticRegressions(
      [
        { file: "src/legacy.ts", line: 12, message: "TS2322 old error" },
        { file: "src/fixed.ts", line: 4, message: "TS7006 resolved" },
      ],
      [
        { file: "src/legacy.ts", line: 12, message: "TS2322 old error" },
        { file: "src/new.ts", line: 8, message: "TS2345 new regression" },
      ]
    );
    expect(diagDiff.preExisting).toHaveLength(1);
    expect(diagDiff.newRegressions).toHaveLength(1);
    expect(diagDiff.newRegressions[0]?.file).toBe("src/new.ts");
    expect(diagDiff.resolved).toHaveLength(1);

    // Build-only pass must explicitly state unit tests were not run in Activity summary
    const buildOutcome = buildTurnOutcomeItem(
      "out-build",
      evaluateCanonicalTurnOutcome({
        taskKind: "edit",
        effectiveAppliedCount: 1,
        verification: makeBaseEvidence({
          command: "npm run build",
          kind: "build",
          testCounts: { total: null, passed: null, failed: null, skipped: null },
          stepsPassed: ["build"],
          stepsNotRun: ["test", "lint", "typecheck"],
        }),
      })
    );
    const buildMessages: MessageData[] = [
      { id: "u1", conversation_id: "c1", role: "user", content: "Build app", tool_calls: null, model_used: null, created_at: NOW },
      { id: "a1", conversation_id: "c1", role: "assistant", content: "Built.", tool_calls: [buildOutcome], model_used: "mock", created_at: NOW },
    ];
    const buildSummary = buildAgentActivitySummary({
      messages: buildMessages,
      streamingTools: [],
      streamingSteps: [],
      streamingStatus: null,
      isStreamingThisConv: false,
      isStopping: false,
      activeModelUsed: "mock",
      fallbackFrom: null,
    });
    expect(buildSummary.verificationState).toBe("passed");
    expect(buildSummary.verificationDetail).toMatch(/Build passed \(unit tests not run\)/i);

    // Cancelled turn ignores a stale/late green command event in Activity summary
    const cancelledOutcome = buildTurnOutcomeItem(
      "out-cancel",
      evaluateCanonicalTurnOutcome({ aborted: true, taskKind: "edit", effectiveAppliedCount: 1 })
    );
    const cancelMessages: MessageData[] = [
      { id: "u2", conversation_id: "c1", role: "user", content: "Run check", tool_calls: null, model_used: null, created_at: NOW },
      {
        id: "a2",
        conversation_id: "c1",
        role: "assistant",
        content: "Stopped.",
        tool_calls: [
          { id: "cmd-late", kind: "run_command", command: "npm test", status: "executed", allowed: true, exitCode: 0, output: "1 passed" },
          cancelledOutcome,
        ],
        model_used: "mock",
        created_at: NOW,
      },
    ];
    const cancelSummary = buildAgentActivitySummary({
      messages: cancelMessages,
      streamingTools: [],
      streamingSteps: [],
      streamingStatus: null,
      isStreamingThisConv: false,
      isStopping: false,
      activeModelUsed: "mock",
      fallbackFrom: null,
    });
    expect(cancelSummary.verificationState).toBe("skipped");
    expect(cancelSummary.verificationDetail).toMatch(/Cancelled/i);
  });
});
