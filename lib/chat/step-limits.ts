import { listDevServers } from "@/lib/dev-server";
import { buildSemanticContinuationNudge } from "@/lib/bitter-guards";
import type { FileProposal } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface PrepareStepLimitsInput {
  isPlanMode: PreparedChatTurn["isPlanMode"];
  step: number;
  PLAN_MODE_MAX_STEPS: 10;
  chatMessages: PreparedChatTurn["chatMessages"];
  effectiveMaxSteps: number;
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  toolsUsed: string[];
  turnLoopStartedAt: number;
  MAX_TURN_WALL_CLOCK_MS: number;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
}

export function prepareStepLimits({
  isPlanMode,
  step,
  PLAN_MODE_MAX_STEPS,
  chatMessages,
  effectiveMaxSteps,
  collectedToolItems,
  toolsUsed,
  turnLoopStartedAt,
  MAX_TURN_WALL_CLOCK_MS,
  turnProgress,
}: PrepareStepLimitsInput) {
  if (isPlanMode && step === PLAN_MODE_MAX_STEPS - 2) {
    chatMessages.push({
      role: "system",
      content:
        "Stop exploring files now. Immediately emit your structured implementation plan covering Goal, Exact Files to Create/Modify, API Contract, Security Validation, and Verification Steps, and call update_plan in the user's language.",
    });
  } else if (!isPlanMode && step === effectiveMaxSteps - 4) {
    const touchedPaths = collectedToolItems
      .filter((t): t is FileProposal => t.kind === "write_file")
      .map((t) => t.path);
    const runningUrls = listDevServers()
      .filter((s) => s.running && s.url)
      .map((s) => `${s.serverId} (${s.url})`);
    const hadVerify =
      toolsUsed.includes("preview_web") || toolsUsed.includes("run_verification");
    chatMessages.push({
      role: "system",
      content: buildSemanticContinuationNudge({
        remainingSteps: effectiveMaxSteps - step - 1,
        touchedFiles: Array.from(new Set(touchedPaths)),
        hadPreviewOrVerify: hadVerify,
        runningServerUrls: runningUrls,
      }),
    });
  }

  const wallClockExpired =
    step >= 3 && Date.now() - turnLoopStartedAt >= MAX_TURN_WALL_CLOCK_MS;
  const isFinalWrapUpStep =
    turnProgress.forceFinalWrapUp || wallClockExpired || step === effectiveMaxSteps - 1;
  if (isFinalWrapUpStep) {
    chatMessages.push({
      role: "system",
      content: isPlanMode
        ? "Plan exploration limit reached. Do NOT call any more tools. Output your concise implementation plan now."
        : "Tool step limit reached for this turn. Do NOT call any more tools (no XML <tool_call> tags). Immediately output your complete, evidence-backed final answer in the user's language using all findings already gathered.",
    });
  }

  return { isFinalWrapUpStep };
}
