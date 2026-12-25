import { detectPlanLanguage, shouldAutoTriggerPlanMode } from "@/lib/plan-mode";
import { isPureDesktopControlTurn, warmAppAutomationWorker } from "@/lib/app-automation";
import { parseControlDeviceCommand } from "@/lib/mouse-control";
import { buildGoalExecutionContract, parseGoalCommand } from "@/lib/chat/goal-mode";
import { getDefaultLocalCwd, isLocalDesktopRuntime } from "@/lib/local-fs";

import type { ChatRequestPayload } from "@/lib/chat/request-schema";

interface ResolveChatRequestInput {
  data: ChatRequestPayload;
}

export function resolveChatRequest({ data }: ResolveChatRequestInput) {
  const {
    message,
    attachments = [],
    modelPreset,
    executionMode: requestedExecutionMode,
    skipAutoPlan,
    fromQueue,
    queueItemId,
    effort: requestedEffort,
    localContext,
  } = data;
  const canUseLocalFs = Boolean(localContext?.enabled) && isLocalDesktopRuntime();
  const isLocalMode = canUseLocalFs;
  const localCwd = canUseLocalFs
    ? localContext?.cwd?.trim() || getDefaultLocalCwd()
    : getDefaultLocalCwd();

  const attachmentLabels = attachments.map((a) =>
    a.kind === "image" ? `[Attached image: ${a.name}]` : `[Attached file: ${a.name}]`
  );
  const storedUserContent = [message, ...attachmentLabels].filter(Boolean).join("\n");
  const titleSeed =
    message || attachments[0]?.name || "New conversation";

  const requestedWorkspaceId = data.workspaceId;
  const requestedConversationId = data.conversationId;

  const goalCmd = parseGoalCommand(message);
  const isGoalMode = goalCmd.invoked;
  const goalAction = goalCmd.action;
  const goalOptions = goalCmd.options;
  const goalHasExplicitFlags = goalCmd.hasExplicitFlags;
  const goalObjective = goalCmd.objective;
  const goalContractBlock =
    isGoalMode && (goalAction === "start" || goalAction === "resume")
      ? buildGoalExecutionContract(goalObjective, {
          stepsPerRound: goalOptions.stepsPerRound,
          maxRounds: goalOptions.maxRounds,
          autoContinue: goalOptions.autoContinue,
        })
      : "";
  const effectiveMessage = isGoalMode && goalObjective ? goalObjective : message;

  const preControlCmd = parseControlDeviceCommand(effectiveMessage);
  const preIsLikelyDesktopControl =
    canUseLocalFs &&
    (preControlCmd.invoked || isPureDesktopControlTurn(preControlCmd.instruction));
  const looksLikeApprovalOrAnswer =
    /^\s*1\.\s+[\s\S]*?(?:→|->)/m.test(message) ||
    /\b(?:approved\.?\s*execute|setuju\.?\s*jalankan|lanjut eksekusi|setujui & jalankan)\b/i.test(message);

  // Dual-Trigger Non-Locking Planning Mode:
  // - Manual ("plan"): user toggled Plan pill, pressed Shift+Tab, or ran /plan
  // - Auto ("auto"): Smart Auto-Plan activates ONLY on large/architectural/explicit-plan tasks
  //   (normal edits, fixes, Q&A, commands, and "langsung aja" execute immediately without locking)
  const planTrigger: "manual" | "auto" | null =
    requestedExecutionMode === "plan"
      ? "manual"
      : isGoalMode
        ? null
        : shouldAutoTriggerPlanMode({
            message: effectiveMessage,
            skipAutoPlan: Boolean(skipAutoPlan),
            isDesktopControlTurn: preIsLikelyDesktopControl,
            lockSecondInterview: looksLikeApprovalOrAnswer,
          })
          ? "auto"
          : null;
  const isPlanMode = planTrigger !== null;
  const planLang = detectPlanLanguage(message);

  const isLikelyControlDevice = preIsLikelyDesktopControl && !isPlanMode;
  if (isLikelyControlDevice) {
    warmAppAutomationWorker();
  }

  const wantsExplicitMcp =
    /\b(mcp|figma|mobbin|supabase|shadcn|tabler|wingo|rspy|remote[-_ ]?spy|inbound[-_ ]?spy|spy[-_ ]?namecall|spy[-_ ]?closure|codebase[-_ ]?memory|graph)\b/i.test(
      message
    );

  return {
    message,
    attachments,
    modelPreset,
    fromQueue,
    queueItemId,
    requestedEffort,
    canUseLocalFs,
    isLocalMode,
    localCwd,
    storedUserContent,
    titleSeed,
    requestedWorkspaceId,
    requestedConversationId,
    planTrigger,
    isPlanMode,
    isGoalMode,
    goalAction,
    goalOptions,
    goalHasExplicitFlags,
    goalObjective,
    goalContractBlock,
    planLang,
    isLikelyControlDevice,
    wantsExplicitMcp,
   };
}
