import { describe, expect, it } from "vitest";
import { sanitizeToolFilePath } from "@/lib/chat/tools/arguments";
import {
  evaluateGoalRoundOutcome,
  formatGoalStatusMarkdown,
  GOAL_COMPLETE_SENTINEL,
  type PersistedGoalState,
} from "@/lib/chat/goal-mode";

function makeGoalState(overrides: Partial<PersistedGoalState> = {}): PersistedGoalState {
  return {
    schemaVersion: 1,
    goalId: "goal_test",
    conversationId: "conv_test",
    objective: "Fix all bugs and release v1.7.0",
    status: "active",
    round: 4,
    maxRounds: 12,
    stepsPerRound: 24,
    roundWallClockMs: 1200_000,
    autoContinue: true,
    totalSteps: 39,
    totalToolCalls: 117,
    totalRoundsCompleted: 3,
    startedAt: "2026-12-26T17:02:04.000Z",
    updatedAt: "2026-12-26T17:12:44.000Z",
    finishedAt: null,
    lastProgressSummary: "",
    lastVerificationStatus: "skipped",
    lastCheckpointId: null,
    lastContinuationReason: "",
    lastOutcomeSignature: "",
    touchedFiles: [],
    limitations: [],
    stallCount: 0,
    consecutiveLoopBreakers: 0,
    history: [],
    ...overrides,
  };
}

describe("beta.30 — continuous /goal completion & XML path sanitizer", () => {
  it("strips leaked trailing XML tags from tool file paths", () => {
    expect(
      sanitizeToolFilePath(
        "Minecraft MCP/src/main/java/dev/mcmcp/mcp/McpToolRegistrar.java</path><start_line>290</start_line><end_line>340</end_line>"
      )
    ).toBe("Minecraft MCP/src/main/java/dev/mcmcp/mcp/McpToolRegistrar.java");

    expect(sanitizeToolFilePath('  "src/app.ts"  ')).toBe("src/app.ts");
    expect(sanitizeToolFilePath("src/plain-file.ts")).toBe("src/plain-file.ts");
    expect(sanitizeToolFilePath("")).toBe("");
  });

  it("completes /goal on sentinel when verification passed even with stale test failure flag", () => {
    const res = evaluateGoalRoundOutcome({
      state: makeGoalState(),
      aborted: false,
      outputText: `All fixes released and verified. ${GOAL_COMPLETE_SENTINEL}`,
      stepsExecuted: 2,
      toolCallsExecuted: 1,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "passed",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: true,
    });
    expect(res.action).toBe("complete");
    expect(res.nextStatus).toBe("completed");
  });

  it("completes /goal on sentinel when verification is skipped and no unrecovered test failure remains", () => {
    const res = evaluateGoalRoundOutcome({
      state: makeGoalState(),
      aborted: false,
      outputText: `Released v1.7.0 and installed to Modrinth. ${GOAL_COMPLETE_SENTINEL}`,
      stepsExecuted: 2,
      toolCallsExecuted: 1,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "skipped",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(res.action).toBe("complete");
    expect(res.nextStatus).toBe("completed");
  });

  it("omits Round X/Y labels from formatGoalStatusMarkdown for continuous UX", () => {
    const md = formatGoalStatusMarkdown(makeGoalState());
    expect(md).not.toMatch(/Round\s+\d+/i);
    expect(md).not.toMatch(/round\(s\) completed/i);
    expect(md).toContain("39 step(s) · 117 tool call(s)");
    expect(md).toContain("Fix all bugs and release v1.7.0");
  });
});
