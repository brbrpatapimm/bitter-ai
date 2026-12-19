import { persistTurnTrace } from "@/lib/chat/turn-state";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface LearnFromChatTurnInput {
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  finalContentText: string;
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
    traceRecorder.transition("done");
    const finalTrace = traceRecorder.finalize({
      outcome: "success",
      assistantChars: finalContentText.length,
      modelUsed: toolTurn.modelUsed,
    });
    persistTurnTrace(finalTrace);
    if (agentPrefs.autoMemoryEnabled && message.trim()) {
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
      });
    }
  } catch {
    // Non-fatal background learning failure
  }
}
