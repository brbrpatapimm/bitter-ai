import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveChatRequest } from "@/lib/chat/turn-request";
import {
  buildGoalContinuationPrompt,
  buildGoalExecutionContract,
  evaluateGoalRoundOutcome,
  formatGoalRoundLabel,
  formatGoalStatusMarkdown,
  GOAL_CANCELLED_SENTINEL,
  GOAL_COMPLETE_SENTINEL,
  GOAL_DEFAULT_MAX_ROUNDS,
  GOAL_MAX_STEPS,
  GOAL_MAX_WALL_CLOCK_MS,
  parseGoalCommand,
  stripGoalSentinels,
  type PersistedGoalState,
} from "@/lib/chat/goal-mode";
import {
  cancelGoal,
  clearGoalState,
  createGoalState,
  isGoalRunActive,
  listGoalStates,
  markGoalRunActive,
  markGoalRunInactive,
  pauseGoal,
  readGoalState,
  reconcileGoalAfterRestart,
  recordGoalRound,
  resumeGoal,
  updateGoalConfig,
} from "@/lib/chat/goal-store";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-goal-engine-"));

afterAll(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows temp cleanup tolerance
  }
});

function baseState(overrides: Partial<PersistedGoalState> = {}): PersistedGoalState {
  return {
    schemaVersion: 1,
    goalId: "goal_test_1",
    conversationId: "conv-goal-1",
    objective: "Build and verify autonomous webhook relay",
    status: "active",
    round: 1,
    maxRounds: GOAL_DEFAULT_MAX_ROUNDS,
    stepsPerRound: GOAL_MAX_STEPS,
    roundWallClockMs: GOAL_MAX_WALL_CLOCK_MS,
    autoContinue: true,
    totalSteps: 0,
    totalToolCalls: 0,
    totalRoundsCompleted: 0,
    startedAt: "2026-12-26T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    finishedAt: null,
    lastProgressSummary: "",
    lastVerificationStatus: "pending",
    lastCheckpointId: null,
    lastContinuationReason: null,
    lastOutcomeSignature: "",
    stallCount: 0,
    consecutiveLoopBreakers: 0,
    history: [],
    touchedFiles: [],
    limitations: [],
    ...overrides,
  };
}

describe("autonomous /goal command parsing & contracts", () => {
  it("parses flags, subcommands, and objectives accurately", () => {
    const plain = parseGoalCommand("/goal build SDK and verify tests");
    expect(plain.invoked).toBe(true);
    expect(plain.action).toBe("start");
    expect(plain.objective).toBe("build SDK and verify tests");
    expect(plain.options.maxRounds).toBe(GOAL_DEFAULT_MAX_ROUNDS);
    expect(plain.options.stepsPerRound).toBe(GOAL_MAX_STEPS);
    expect(plain.options.autoContinue).toBe(true);
    expect(plain.hasExplicitFlags).toBe(false);

    const flagged = parseGoalCommand(
      "/goal --unlimited --steps=40 --timeout=30m ship full migration"
    );
    expect(flagged.invoked).toBe(true);
    expect(flagged.action).toBe("start");
    expect(flagged.options.maxRounds).toBeNull();
    expect(flagged.options.stepsPerRound).toBe(40);
    expect(flagged.options.roundWallClockMs).toBe(30 * 60_000);
    expect(flagged.objective).toBe("ship full migration");
    expect(flagged.hasExplicitFlags).toBe(true);

    const capped = parseGoalCommand("/goal --max-rounds=5 --no-auto-continue audit repo");
    expect(capped.options.autoContinue).toBe(false);
    expect(capped.options.maxRounds).toBe(1);
    expect(capped.objective).toBe("audit repo");

    expect(parseGoalCommand("/goal status").action).toBe("status");
    expect(parseGoalCommand("/goal pause").action).toBe("pause");
    expect(parseGoalCommand("/goal resume").action).toBe("resume");
    expect(parseGoalCommand("/goal cancel").action).toBe("cancel");
    expect(parseGoalCommand("normal chat message").invoked).toBe(false);
  });

  it("builds execution contract and strips raw HTML sentinel comments cleanly", () => {
    const contract = buildGoalExecutionContract("Ship auth tests", {
      stepsPerRound: 24,
      maxRounds: null,
      round: 3,
      autoContinue: true,
    });
    expect(contract).toContain('max_steps="24"');
    expect(contract).toContain('round="3"');
    expect(contract).toContain('max_rounds="unlimited"');
    expect(contract).toContain(GOAL_COMPLETE_SENTINEL);
    expect(contract).toContain(GOAL_CANCELLED_SENTINEL);

    expect(stripGoalSentinels(`All done!\n\n${GOAL_COMPLETE_SENTINEL}\n`)).toBe("All done!");
    expect(stripGoalSentinels(`Stopped.\n${GOAL_CANCELLED_SENTINEL}`)).toBe("Stopped.");
  });

  it("omits round=1 contract block on /goal resume and bare /goal to avoid conflicting audit rounds", () => {
    const startReq = resolveChatRequest({
      data: {
        message: "/goal build webhook SDK",
        executionMode: "auto",
        skipAutoPlan: false,
        fromQueue: false,
      },
    });
    expect(startReq.goalContractBlock).toContain('round="1"');

    const resumeReq = resolveChatRequest({
      data: {
        message: "/goal resume",
        executionMode: "auto",
        skipAutoPlan: false,
        fromQueue: false,
      },
    });
    expect(resumeReq.goalAction).toBe("resume");
    expect(resumeReq.goalContractBlock).toBe("");

    const bareReq = resolveChatRequest({
      data: {
        message: "/goal",
        executionMode: "auto",
        skipAutoPlan: false,
        fromQueue: false,
      },
    });
    expect(bareReq.goalContractBlock).toBe("");
  });
});

describe("autonomous /goal round evaluation decision engine", () => {
  it("continues automatically when completion sentinel is missing or step cap hit", () => {
    const res1 = evaluateGoalRoundOutcome({
      state: baseState(),
      aborted: false,
      outputText: "Implemented relay.ts, still need tests.",
      stepsExecuted: 6,
      toolCallsExecuted: 4,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(res1.action).toBe("continue");
    expect(res1.nextStatus).toBe("active");
    expect(res1.nextStallCount).toBe(0);

    const res2 = evaluateGoalRoundOutcome({
      state: baseState(),
      aborted: false,
      outputText: "Reached segment cap.",
      stepsExecuted: 24,
      toolCallsExecuted: 18,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: true,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(res2.action).toBe("continue");
    expect(res2.reason).toContain("checkpointed");
  });

  it("rejects premature GOAL_COMPLETE when edited local files fail verification", () => {
    const rejected = evaluateGoalRoundOutcome({
      state: baseState(),
      aborted: false,
      outputText: `Everything is done! ${GOAL_COMPLETE_SENTINEL}`,
      stepsExecuted: 5,
      toolCallsExecuted: 3,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "failed",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: true,
    });
    expect(rejected.action).toBe("continue");
    expect(rejected.reason).toContain("Verification failed");

    const accepted = evaluateGoalRoundOutcome({
      state: baseState(),
      aborted: false,
      outputText: `Verified cleanly! ${GOAL_COMPLETE_SENTINEL}`,
      stepsExecuted: 3,
      toolCallsExecuted: 2,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "passed",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(accepted.action).toBe("complete");
    expect(accepted.nextStatus).toBe("completed");
  });

  it("honors Stop abort, cancellation sentinel, and interactive prompts immediately", () => {
    const aborted = evaluateGoalRoundOutcome({
      state: baseState(),
      aborted: true,
      outputText: "Working...",
      stepsExecuted: 2,
      toolCallsExecuted: 1,
      hadFileEdits: false,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(aborted.action).toBe("pause");
    expect(aborted.nextStatus).toBe("paused");

    const cancelled = evaluateGoalRoundOutcome({
      state: baseState(),
      aborted: false,
      outputText: `Cancelled as requested. ${GOAL_CANCELLED_SENTINEL}`,
      stepsExecuted: 1,
      toolCallsExecuted: 0,
      hadFileEdits: false,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(cancelled.action).toBe("cancel");
    expect(cancelled.nextStatus).toBe("cancelled");

    const asking = evaluateGoalRoundOutcome({
      state: baseState(),
      aborted: false,
      outputText: "Which database should I target?",
      stepsExecuted: 1,
      toolCallsExecuted: 1,
      hadFileEdits: false,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: true,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(asking.action).toBe("pause");
    expect(asking.reason).toContain("user answer");
  });

  it("enforces anti-stall breaker, max rounds limit, unlimited mode, and single-round flag", () => {
    const stalled = evaluateGoalRoundOutcome({
      state: baseState({ stallCount: 2, lastOutcomeSignature: "notools:still thinking" }),
      aborted: false,
      outputText: "Still thinking",
      stepsExecuted: 1,
      toolCallsExecuted: 0,
      hadFileEdits: false,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(stalled.action).toBe("blocked");
    expect(stalled.nextStatus).toBe("blocked");

    const capped = evaluateGoalRoundOutcome({
      state: baseState({ round: 12, maxRounds: 12 }),
      aborted: false,
      outputText: "Progress made.",
      stepsExecuted: 24,
      toolCallsExecuted: 10,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: true,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(capped.action).toBe("max_rounds_reached");

    const unlimited = evaluateGoalRoundOutcome({
      state: baseState({ round: 42, maxRounds: null }),
      aborted: false,
      outputText: "Still progressing.",
      stepsExecuted: 24,
      toolCallsExecuted: 12,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: true,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(unlimited.action).toBe("continue");

    const singleRound = evaluateGoalRoundOutcome({
      state: baseState({ autoContinue: false, maxRounds: 1 }),
      aborted: false,
      outputText: "Partial progress.",
      stepsExecuted: 10,
      toolCallsExecuted: 4,
      hadFileEdits: true,
      canUseLocalFs: true,
      verificationStatus: "pending",
      exitedByLimit: false,
      exitedByLoopBreaker: false,
      emittedInteractiveAskUser: false,
      emittedInteractivePlan: false,
      hasUnrecoveredTestFailure: false,
    });
    expect(singleRound.action).toBe("pause");
  });
});

describe("persistent goal store & restart reconciliation", () => {
  it("persists lifecycle transitions atomically and reconciles interrupted runs", () => {
    const convId = "11111111-2222-3333-4444-555555555555";
    const created = createGoalState({
      conversationId: convId,
      objective: "Migrate API layer",
      workspaceCwd: "C:\\repo",
      options: {
        maxRounds: 4,
        stepsPerRound: 24,
        roundWallClockMs: 20 * 60_000,
        autoContinue: true,
      },
      baseDataDir: tmpDir,
    });
    expect(created.status).toBe("active");
    expect(readGoalState(convId, tmpDir)?.objective).toBe("Migrate API layer");

    const afterRound = recordGoalRound({
      state: created,
      record: {
        round: 1,
        startedAt: created.startedAt,
        finishedAt: new Date().toISOString(),
        steps: 12,
        toolCalls: 9,
        verificationStatus: "pending",
        sentinel: "none",
        decision: "continue",
        reason: "Continuing autonomously.",
        summary: "Migrated routes 1-4.",
      },
      nextStatus: "active",
      nextReason: "Continuing autonomously.",
      nextStallCount: 0,
      nextLoopBreakerCount: 0,
      outcomeSignature: "tools:migrated routes",
      touchedFiles: ["app/api/a.ts", "app/api/b.ts"],
      checkpointId: "cp_123",
      incrementRound: true,
      baseDataDir: tmpDir,
    });
    expect(afterRound.round).toBe(2);
    expect(afterRound.totalSteps).toBe(12);
    expect(afterRound.totalToolCalls).toBe(9);
    expect(afterRound.touchedFiles).toEqual(["app/api/a.ts", "app/api/b.ts"]);

    const auditPrompt = buildGoalContinuationPrompt(afterRound, "Finish remaining routes.");
    expect(auditPrompt).toContain('round="2"');
    expect(auditPrompt).toContain('max_rounds="4"');
    expect(auditPrompt).toContain("app/api/a.ts");
    expect(auditPrompt).toContain("cp_123");

    // Live run stays active during reconciliation
    markGoalRunActive(convId);
    expect(isGoalRunActive(convId)).toBe(true);
    expect(reconcileGoalAfterRestart(convId, tmpDir)?.status).toBe("active");
    markGoalRunInactive(convId);

    // Dead run transitions cleanly to paused after restart
    const reconciled = reconcileGoalAfterRestart(convId, tmpDir);
    expect(reconciled?.status).toBe("paused");
    expect(reconciled?.limitations.length).toBeGreaterThan(0);

    const paused = pauseGoal(convId, "User paused", tmpDir);
    expect(paused?.status).toBe("paused");

    const updated = updateGoalConfig(convId, { maxRounds: null }, tmpDir);
    expect(updated?.maxRounds).toBeNull();
    expect(formatGoalRoundLabel(updated!)).toBe("Round 2/∞");

    const resumed = resumeGoal(convId, undefined, tmpDir);
    expect(resumed?.status).toBe("active");
    expect(formatGoalStatusMarkdown(resumed!)).toContain("Active");

    expect(listGoalStates(tmpDir).some((g) => g.conversationId === convId)).toBe(true);

    const cancelled = cancelGoal(convId, "Done", tmpDir);
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.finishedAt).not.toBeNull();

    expect(clearGoalState(convId, tmpDir)).toBe(true);
    expect(readGoalState(convId, tmpDir)).toBeNull();
  });

  it("keeps /goal UI and engine strings strictly in English", () => {
    const root = process.cwd();
    const files = [
      "lib/chat/goal-mode.ts",
      "lib/chat/goal-store.ts",
      "lib/chat/goal-loop.ts",
      "components/app/goal-status-banner.tsx",
      "app/api/goals/route.ts",
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      expect(content).not.toMatch(/\b(Berhasil|Selesai|Gagal|Lanjutkan|Berhenti|Batalkan)\b/i);
    }
  });
});
