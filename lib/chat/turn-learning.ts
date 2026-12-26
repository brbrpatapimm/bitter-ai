import { persistTurnTrace } from "@/lib/chat/turn-state";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { runPostTurnStructuredLessonExtraction } from "@/lib/learning/small-model-runner";
import { mapOutcomeToLegacyTrace } from "@/lib/chat/turn-outcome/decision";
import type { TurnCompletionOutcome } from "@/lib/prompt-queue";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface LearnFromChatTurnInput {
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  finalContentText: string;
  turnOutcome?: TurnCompletionOutcome;
  agentPrefs: PreparedChatTurn["agentPrefs"];
  message: PreparedChatTurn["message"];
  historyRows: PreparedChatTurn["historyRows"];
  isLocalMode: PreparedChatTurn["isLocalMode"];
  localCwd: PreparedChatTurn["localCwd"];
}

export function learnFromChatTurn({
    turnProgress,
    toolTurn,
    traceRecorder,
    finalContentText,
    turnOutcome,
    agentPrefs,
    message,
    historyRows,
    isLocalMode,
    localCwd,
   }: LearnFromChatTurnInput) {
  try {
    if (turnProgress.fallbackFrom && turnProgress.fallbackFrom !== toolTurn.modelUsed) {
      traceRecorder.recordFailover(turnProgress.fallbackFrom, toolTurn.modelUsed, "runtime_failover");
    }
    const legacyOutcome = turnOutcome
      ? mapOutcomeToLegacyTrace(turnOutcome.status, turnOutcome.noChangesReason)
      : "success";
    traceRecorder.transition(
      legacyOutcome === "aborted" ? "aborted" : legacyOutcome === "error" ? "failed" : "done"
    );
    const finalTrace = traceRecorder.finalize({
      outcome: legacyOutcome,
      assistantChars: finalContentText.length,
      modelUsed: toolTurn.modelUsed,
      ...(turnOutcome && !turnOutcome.normal ? { errorSummary: turnOutcome.summary } : {}),
    });
    persistTurnTrace(finalTrace);
    if (agentPrefs.autoMemoryEnabled && legacyOutcome !== "aborted" && message.trim()) {
      const prevSkillsUsed = (historyRows ?? [])
        .slice(1)
        .find((r) => r.role === "assistant");
      const prevToolsArr = Array.isArray(prevSkillsUsed?.tool_calls)
        ? (prevSkillsUsed.tool_calls as Array<{ kind?: string; skills?: Array<{ slug?: string; name?: string }> }>)
        : [];
      const prevSkillNames = prevToolsArr
        .filter((t) => t?.kind === "skills_used" && Array.isArray(t.skills))
        .flatMap((t) => (t.skills ?? []).map((s) => s.slug || s.name || "").filter(Boolean));

      reflectAndLearnFromTurn(finalTrace, {
        userMessage: message,
        assistantReply: finalContentText,
        previousTurnSkills: prevSkillNames,
        cwd: isLocalMode ? localCwd : undefined,
        autoMemoryEnabled: agentPrefs.autoMemoryEnabled,
      });

      const verificationPassed = toolTurn.verification.status === "passed";
      const verificationSummary = toolTurn.verificationEvidence
        ? `${toolTurn.verificationEvidence.command ?? "verification"} (exit ${toolTurn.verificationEvidence.exitCode ?? "?"})`
        : undefined;
      void runPostTurnStructuredLessonExtraction({
        userMessage: message,
        assistantReply: finalContentText,
        workspaceScope: finalTrace.workspaceScope || "global",
        verificationPassed,
        verificationSummary,
      });
    }
  } catch (err) {
    reportSwallowedError("self-learning", "learnFromChatTurn", err);
  }
}
