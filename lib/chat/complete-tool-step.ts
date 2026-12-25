import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CompleteToolStepInput {
  preserveFinalWithPlanOnly: boolean;
  calls: import("@/lib/stream-guard").ParsedToolCall[];
  toolStep: import("@/lib/chat/tools/context").ToolStepState;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  message: PreparedChatTurn["message"];
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  turnDirectVisionImages: { label: string; dataUrl: string; }[];
  chatMessages: PreparedChatTurn["chatMessages"];
}

export function completeToolStep({
  preserveFinalWithPlanOnly,
  calls,
  toolStep,
  turnProgress,
  toolTurn,
  message,
  send,
  turnDirectVisionImages,
  chatMessages,
}: CompleteToolStepInput) {
  if (preserveFinalWithPlanOnly) {
    return "break" as const;
  }

  // Hard loop-breaker escalation: if every tool call in this step was blocked repeatedly,
  // force an immediate tool-free final wrap-up instead of looping forever.
  if (calls.length > 0 && toolStep.blockedCallsInStep === calls.length) {
    turnProgress.consecutiveBlockedSteps += 1;
    turnProgress.totalBlockedSteps += 1;
    if (turnProgress.consecutiveBlockedSteps >= 4 || turnProgress.totalBlockedSteps >= 8) {
      turnProgress.exitedByLoopBreaker = true;
      if (toolTurn.assistantText.trim().length >= 80) {
        return "break" as const;
      }
      turnProgress.forceFinalWrapUp = true;
    }
  } else {
    turnProgress.consecutiveBlockedSteps = 0;
  }

  // Stop immediately once an interactive ask_user dock has been shown — avoids wasting an extra
  // 15-25s LLM round-trip & quota just to emit a filler line above the clickable options.
  if (toolStep.emittedInteractiveAskUser) {
    turnProgress.emittedInteractiveAskUser = true;
    if (!toolTurn.assistantText.trim()) {
      const isIndonesianPrompt =
        /\b(saya|aku|tolong|buatkan|pilih|buka|coba|pakai|dengan|untuk|yang|tidak|bisa|sudah|belum|lanjut)\b/i.test(
          message
        );
      const askCaption = isIndonesianPrompt
        ? "Silakan pilih opsi di atas untuk melanjutkan."
        : "Please select your preferred options above to continue.";
      toolTurn.assistantText = askCaption;
      send("delta", { text: askCaption });
    }
    return "break" as const;
  }

  if (toolStep.emittedInteractivePlan) {
    turnProgress.emittedInteractivePlan = true;
    return "break" as const;
  }

  if (turnDirectVisionImages.length > 0) {
    chatMessages.push({
      role: "user",
      content: [
        {
          type: "text",
          text: `[Attached live screenshot(s): ${turnDirectVisionImages.map((i) => i.label).join(", ")}]`,
        },
        ...turnDirectVisionImages.slice(-2).map((img) => ({
          type: "image_url" as const,
          image_url: { url: img.dataUrl },
        })),
      ],
    });
  }
}
