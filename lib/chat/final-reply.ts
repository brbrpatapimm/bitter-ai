import { randomUUID } from "crypto";
import { generateSmartFollowUpChips } from "@/lib/agent-brain";
import { buildPlanApprovalPayload } from "@/lib/plan-mode";
import { extractImplicitUserQuestion, stripMetaSelfTalk } from "@/lib/stream-guard";
import type { FollowUpSuggestionsItem, PlanApprovalItem, UserQuestionItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface PrepareFinalReplyInput {
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  isPlanMode: PreparedChatTurn["isPlanMode"];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  syncPlanToClient: (persist?: boolean, allowEmpty?: boolean) => void;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  planTrigger: PreparedChatTurn["planTrigger"];
  message: PreparedChatTurn["message"];
  lockSecondInterview: PreparedChatTurn["lockSecondInterview"];
  toolsUsed: string[];
}

export function prepareFinalReply({
  collectedToolItems,
  toolTurn,
  isPlanMode,
  turnProgress,
  syncPlanToClient,
  send,
  planTrigger,
  message,
  lockSecondInterview,
  toolsUsed,
}: PrepareFinalReplyInput) {
  const hasPlanApprovalItem = collectedToolItems.some((i) => i.kind === "plan_approval");
  if (toolTurn.currentPlanSteps.length > 0) {
    toolTurn.currentPlanSteps = toolTurn.currentPlanSteps.map((s) => {
      if (s.status === "failed" || s.status === "skipped") return s;
      if (isPlanMode || hasPlanApprovalItem) {
        return { ...s, status: "pending" as const };
      }
      if (turnProgress.exitedByLimit) {
        return {
          ...s,
          status: s.status === "done" ? ("done" as const) : ("pending" as const),
        };
      }
      return { ...s, status: "done" as const };
    });
    if (hasPlanApprovalItem) {
      // The Ghost Plan Approval Card already renders the structured steps cleanly — avoid duplicate checklist
      syncPlanToClient(false);
    } else {
      syncPlanToClient(true);
    }
  }

  if (!toolTurn.turnEmittedInteractivePlan) {
    const cleanedFinalText = stripMetaSelfTalk(toolTurn.assistantText);
    if (cleanedFinalText !== toolTurn.assistantText.trim() && cleanedFinalText) {
      toolTurn.assistantText = cleanedFinalText;
      send("replace_text", { text: toolTurn.assistantText });
    }
  }

  if (
    isPlanMode &&
    toolTurn.assistantText.trim() &&
    !collectedToolItems.some((i) => i.kind === "ask_user" || i.kind === "plan_approval")
  ) {
    const structuredPlan = buildPlanApprovalPayload({
      assistantText: toolTurn.assistantText,
      planSteps: toolTurn.currentPlanSteps,
      trigger: planTrigger ?? "manual",
      userPrompt: message,
    });
    const approvalItem: PlanApprovalItem = {
      id: `plan_approval_${randomUUID()}`,
      kind: "plan_approval",
      status: "pending",
      ...structuredPlan,
    };
    collectedToolItems.push(approvalItem);
    send("plan_approval", approvalItem);
  }

  const effectivePlanShown =
    isPlanMode || collectedToolItems.some((i) => i.kind === "plan_approval");

  // Smart implicit question fallback: if the model ended with a clear confirmation
  // or numbered choice question without calling `ask_user`, auto-dock clickable options!
  if (
    !effectivePlanShown &&
    !lockSecondInterview &&
    toolTurn.assistantText.trim() &&
    !collectedToolItems.some((i) => i.kind === "ask_user")
  ) {
    const implicitQs = extractImplicitUserQuestion(toolTurn.assistantText);
    if (implicitQs && implicitQs.length > 0) {
      const qItem: UserQuestionItem = {
        id: `ask_auto_${randomUUID().slice(0, 8)}`,
        kind: "ask_user",
        questions: implicitQs,
        status: "pending",
      };
      collectedToolItems.push(qItem);
      send("ask_user", qItem);
    }
  }

  // Smart Follow-up Chips: 2-3 1-click proactive next-step actions right below the reply
  const followUpChips = generateSmartFollowUpChips({
    toolsUsed,
    hadDeepResearch: toolTurn.hadDeepResearch,
    hadFileEdits: toolTurn.hadFileEdits,
    hadVerification: toolTurn.verification.status === "passed",
    hadDesktopControl: toolTurn.hadDesktopControl,
    lastDesktopAction: toolTurn.lastDesktopAction,
    hasAskUser: collectedToolItems.some((i) => i.kind === "ask_user"),
    isPlanMode: effectivePlanShown,
    userMessage: message,
  });
  if (followUpChips.length > 0) {
    const chipsItem: FollowUpSuggestionsItem = {
      id: `chips_${randomUUID().slice(0, 8)}`,
      kind: "follow_up_chips",
      chips: followUpChips,
    };
    collectedToolItems.push(chipsItem);
    send("follow_up_chips", chipsItem);
  }
}
