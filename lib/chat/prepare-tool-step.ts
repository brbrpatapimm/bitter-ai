import type { ToolStepState } from "@/lib/chat/tools/context";
import { computeDraftSignature, isSubstantiveReplyWithPlanOnly } from "@/lib/bitter-guards";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface PrepareToolStepInput {
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  assistantTextBeforeStep: string;
  chatMessages: PreparedChatTurn["chatMessages"];
}

export function prepareToolStep({
  calls,
  stepProgress,
  turnProgress,
  toolTurn,
  send,
  assistantTextBeforeStep,
  chatMessages,
}: PrepareToolStepInput) {
  const preserveFinalWithPlanOnly = isSubstantiveReplyWithPlanOnly(calls, stepProgress.stepText);
  const stepDraftSig = computeDraftSignature(stepProgress.stepText);
  const repeatedIdenticalDraft = Boolean(
    stepDraftSig && stepDraftSig === turnProgress.lastDraftSignature
  );
  if (repeatedIdenticalDraft) {
    if (!toolTurn.assistantText.trim() && stepProgress.stepText.trim()) {
      toolTurn.assistantText = stepProgress.stepText.trim();
      send("replace_text", { text: toolTurn.assistantText });
    }
    return { action: "break" as const };
  }
  if (stepDraftSig) {
    turnProgress.lastDraftSignature = stepDraftSig;
  }

  // Strip any text emitted alongside tool invocations so intermediate steps never stack into duplicate replies
  if (!calls.every((c) => c.name === "ask_user") && !preserveFinalWithPlanOnly) {
    if (toolTurn.assistantText !== assistantTextBeforeStep) {
      toolTurn.assistantText = assistantTextBeforeStep;
      send("replace_text", { text: toolTurn.assistantText });
    }
  }

  chatMessages.push({
    role: "assistant",
    content: stepProgress.stepText || null,
    tool_calls: calls.map((c) => ({
      id: c.id,
      type: "function",
      function: { name: c.name, arguments: c.arguments },
    })),
  });

  const turnDirectVisionImages: Array<{ label: string; dataUrl: string }> = [];

  const toolStep: ToolStepState = {
    emittedInteractiveAskUser: false,
    emittedInteractivePlan: false,
    blockedCallsInStep: 0,
  };

  return { action: "proceed" as const, toolStep, turnDirectVisionImages, preserveFinalWithPlanOnly };
}
