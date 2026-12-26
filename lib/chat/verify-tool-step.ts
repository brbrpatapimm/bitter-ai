import { readAliasedValue } from "@/lib/chat/tools/arguments";
import { isOneOf } from "@/lib/chat/tools/arguments";
import { extractVerifyErrorWindow, isVerificationCommand } from "@/lib/swe-diagnostics";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface VerifyToolStepInput {
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  stepToolStartIdx: number;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  stuckDetector: import("@/lib/swe-diagnostics").SemanticStuckDetector;
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  chatMessages: PreparedChatTurn["chatMessages"];
  isPlanMode: PreparedChatTurn["isPlanMode"];
  isDesktopControlTurn: PreparedChatTurn["isDesktopControlTurn"];
  verifyRetryTracker: import("@/lib/swe-diagnostics").VerifyRetryBudgetTracker;
  toolStep: import("@/lib/chat/tools/context").ToolStepState;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  serialBatchTracker: import("@/lib/efficiency-engine").SerialToolBatchTracker;
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  turnLoopStartedAt: number;
  step: number;
}

function didRunVerification(toolName: string, result: Record<string, unknown>): boolean {
  switch (toolName) {
    case "run_verification":
      return result.status === "passed" || result.status === "failed";
    case "run_command":
      return result.executed === true && typeof result.exitCode === "number";
    default:
      return typeof result.ok === "boolean";
  }
}

export function verifyToolStep({
    traceRecorder,
    stepToolStartIdx,
    turnProgress,
    stuckDetector,
    calls,
    stepProgress,
    chatMessages,
    isPlanMode,
    isDesktopControlTurn,
    verifyRetryTracker,
    toolStep,
    toolTurn,
    serialBatchTracker,
    canUseLocalFs,
    send,
    turnLoopStartedAt,
    step,
   }: VerifyToolStepInput) {
  const stepHadError = traceRecorder.hadToolErrorSince(stepToolStartIdx);
  turnProgress.lastStepHadToolError = stepHadError;
  const readVerificationResults = () => {
    for (const c of calls) {
      let cTarget = "";
      try {
        const parsedC = JSON.parse(c.arguments || "{}") as Record<string, unknown>;
        cTarget = String(
          readAliasedValue(parsedC, ["command", "cmd", "CommandLine", "script", "target", "path", "url"]) ?? ""
        );
      } catch {
        cTarget = "";
      }
      if (!isVerificationCommand(c.name, cTarget)) continue;
      const matchingToolMsg = [...chatMessages]
        .reverse()
        .find((m) => m.role === "tool" && m.tool_call_id === c.id);
      const rawContent =
        matchingToolMsg && typeof matchingToolMsg.content === "string"
          ? matchingToolMsg.content
          : "";
      if (!rawContent.startsWith("{")) continue;
      try {
        const obj = JSON.parse(rawContent) as Record<string, unknown>;
        if (!didRunVerification(c.name, obj)) continue;
        stepProgress.stepVerifyRan = true;
        if (obj.status === "failed" || obj.ok === false ||
            (typeof obj.exitCode === "number" && obj.exitCode !== 0) || Boolean(obj.error)) {
          stepProgress.stepVerifyFailed = true;
          stepProgress.stepVerifyTarget = cTarget;
          stepProgress.stepVerifyErrText = extractVerifyErrorWindow(obj);
        } else if (!stepProgress.stepVerifyFailed) {
          stepProgress.stepVerifyTarget = cTarget;
        }
      } catch {
        // Ignore non-JSON tool results.
      }
    }
  };
  readVerificationResults();
  const recordRetryBudget = () => {
    if (stepProgress.stepVerifyRan && !isPlanMode && !isDesktopControlTurn) {
      if (!stepProgress.stepVerifyFailed) {
        verifyRetryTracker.recordPass();
        stuckDetector.resetActionOscillation();
        toolTurn.unrecoveredStuckDetector = false;
      } else {
        const retryDecision = verifyRetryTracker.recordFailure(
          stepProgress.stepVerifyErrText,
          stepProgress.stepVerifyTarget
        );
        traceRecorder.recordGuard(
          retryDecision.status === "hard_stop"
            ? retryDecision.errorKind === "environment" &&
              retryDecision.effectiveMaxAttempts < retryDecision.maxAttempts
              ? `verify_retry:env_cap_${retryDecision.effectiveMaxAttempts}`
              : `verify_retry:hard_cap_${retryDecision.maxAttempts}`
            : retryDecision.status === "pivot_hypothesis"
              ? "verify_retry:pivot_hypothesis"
              : `verify_retry:attempt_${retryDecision.attempt}`
        );
        chatMessages.push({
          role: "system",
          content: retryDecision.directive,
        });
      }
    }
  };
  recordRetryBudget();
  // If the agent made clean unblocked forward progress in this step, clear transient loop-breaker state
  if (
    toolStep.blockedCallsInStep === 0 &&
    calls.some(
      (c) =>
        isOneOf(c.name, ["edit_file", "write_file", "run_command", "run_verification"]) ||
        c.name.startsWith("mcp__")
    )
  ) {
    toolTurn.unrecoveredLoopBreaker = false;
  }

  const recordProgressAndPacing = () => {
    if (!isPlanMode && !isDesktopControlTurn) {
      const batchTip = serialBatchTracker.recordStep(calls.map((c) => c.name));
      if (batchTip) {
        traceRecorder.recordGuard("efficiency:serial_batch_tip");
        chatMessages.push({
          role: "system",
          content: `<efficiency_tip>\n${batchTip}\n</efficiency_tip>`,
        });
      }
    }

    // OpenHands-inspired Oscillation & Blind Re-Read Stuck Detector:
    if (!isPlanMode && !isDesktopControlTurn && canUseLocalFs) {
      const oscSignal = stuckDetector.checkOscillationOrReadLoop();
      if (oscSignal.stuck && oscSignal.directive) {
        toolTurn.unrecoveredStuckDetector = true;
        traceRecorder.recordGuard(`stuck_detector:${oscSignal.kind || "loop"}`);
        send("intelligence_event", {
          kind: "critic",
          label:
            oscSignal.kind === "oscillation_ab_loop"
              ? "Stuck: Oscillation Pivot"
              : "Stuck: Re-Read Pivot",
          detail: oscSignal.reason,
        });
        chatMessages.push({
          role: "system",
          content: `<stuck_pivot_directive>\n${oscSignal.directive}\n</stuck_pivot_directive>`,
        });
      }
    }

    // Two-Stage Escalating Anti-Analysis-Paralysis Pacing Guard (giant repos like 6,000-file Django):
    // Stage 1: after >=7 steps & >=14 reads/searches OR >110s with 0 edits, push hypothesis-first edit+test.
    // Stage 2: after >=12 steps & >=22 reads/searches OR >200s with 0 edits, issue mandatory edit-test checkpoint.
  };
  recordProgressAndPacing();
  const enforceActionPacing = () => {
    const elapsedBeforeEditMs = Date.now() - turnLoopStartedAt;
    if (
      !toolTurn.hadFileEdits &&
      !isPlanMode &&
      !isDesktopControlTurn &&
      canUseLocalFs
    ) {
      if (
        turnProgress.actionPacingStage === 0 &&
        ((step >= 7 && turnProgress.explorationCallsBeforeEdit >= 14) ||
          (elapsedBeforeEditMs >= 110_000 && turnProgress.explorationCallsBeforeEdit >= 8))
      ) {
        turnProgress.actionPacingStage = 1;
        traceRecorder.recordGuard("action_pacing:stage1");
        chatMessages.push({
          role: "system",
          content:
            "<action_pacing_nudge level=\"1\">\nYou have spent 7+ steps / 14+ read/search calls (or >110s) with 0 file edits yet. Stop broad codebase/git-history exploration — synthesize your best root-cause hypothesis NOW, apply your minimal surgical patch with `edit_file`, and immediately run the targeted test suite. Real test pass/fail output converges far faster than speculative reading.\n</action_pacing_nudge>",
        });
      } else if (
        turnProgress.actionPacingStage === 1 &&
        ((step >= 12 && turnProgress.explorationCallsBeforeEdit >= 22) ||
          elapsedBeforeEditMs >= 200_000)
      ) {
        turnProgress.actionPacingStage = 2;
        traceRecorder.recordGuard("action_pacing:stage2_mandatory");
        chatMessages.push({
          role: "system",
          content:
            "<action_pacing_nudge level=\"2\" mandatory=\"true\">\nMANDATORY EDIT-TEST CHECKPOINT: You have completed 12+ steps / 22+ reads (or >200s) with ZERO edits applied. Do NOT call `search_code`, `git log`, or read unrelated files on your next step. Apply your best minimal surgical `edit_file` to the primary suspect source file on THIS VERY NEXT STEP and run the test suite right away so concrete test feedback guides your next refinement!\n</action_pacing_nudge>",
        });
      }
    }
  };
  enforceActionPacing();
}
