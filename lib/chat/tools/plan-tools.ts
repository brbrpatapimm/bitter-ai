import { randomUUID } from "crypto";
import { detectPlanLanguage } from "@/lib/plan-mode";
import { syncSessionPlanDoc } from "@/lib/session-docs";
import { normalizeCommittedPlanSteps, parseLenientJson } from "@/lib/stream-guard";
import type { PlanApprovalItem, PlanStep } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handlePresentPlan(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    message,
    syncPlanToClient,
    planTrigger,
    collectedToolItems,
    toolsUsed,
    send,
    chatMessages,
    call,
    toolTurn,
    toolStep,
   } = context;
  const planTitle = String(args.title ?? "").trim().slice(0, 110);
  const planSummary = String(args.summary ?? "").trim().slice(0, 320);
  let rawPlanSteps: unknown[] = [];
  if (Array.isArray(args.steps)) {
    rawPlanSteps = args.steps;
  } else if (typeof args.steps === "string") {
    const cleanedStepsStr = args.steps
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```\s*$/i, "");
    const parsedSteps = parseLenientJson(cleanedStepsStr);
    if (parsedSteps.ok && Array.isArray(parsedSteps.value)) {
      rawPlanSteps = parsedSteps.value;
    } else {
      rawPlanSteps = args.steps.split(/\r?\n/);
    }
  }
  const normalizedPlanSteps = rawPlanSteps
    .map((s) =>
      String(s ?? "")
        .replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "")
        .trim()
    )
    .filter(Boolean)
    .slice(0, 6);

  if (planTitle && normalizedPlanSteps.length > 0) {
    const detectedLang = detectPlanLanguage(
      message || `${planTitle} ${planSummary}`
    );
    toolTurn.currentPlanSteps = normalizedPlanSteps.map((t) => ({
      title: t,
      status: "pending" as const,
    }));
    if (context.activeConversationId) {
      try {
        syncSessionPlanDoc(context.activeConversationId, {
          title: planTitle,
          summary: planSummary,
          steps: toolTurn.currentPlanSteps,
          status: "awaiting_approval",
        });
      } catch {
        // Non-fatal session doc sync
      }
    }
    syncPlanToClient(false);

    const approvalItem: PlanApprovalItem = {
      id: `plan_approval_${randomUUID()}`,
      kind: "plan_approval",
      status: "pending",
      trigger: planTrigger ?? "auto",
      title: planTitle,
      summary: planSummary || undefined,
      steps: normalizedPlanSteps,
      lang: detectedLang,
    };
    for (let idx = collectedToolItems.length - 1; idx >= 0; idx--) {
      if (collectedToolItems[idx]?.kind === "plan_approval") {
        collectedToolItems.splice(idx, 1);
      }
    }
    collectedToolItems.push(approvalItem);
    toolsUsed.push("present_plan");
    send("tool_call", {
      name: "present_plan",
      path: planTitle,
      count: normalizedPlanSteps.length,
    });
    send("plan_approval", approvalItem);
    toolStep.emittedInteractivePlan = true;
    toolTurn.turnEmittedInteractivePlan = true;

    // Keep compact plain-text copy in DB history so follow-up execution turns have full context
    toolTurn.assistantText = [
      planTitle,
      ...(planSummary ? [planSummary] : []),
      ...normalizedPlanSteps.map((s, i) => `${i + 1}. ${s}`),
    ].join("\n");
    send("replace_text", { text: "" });

    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: true,
        id: approvalItem.id,
        title: planTitle,
        stepsCount: normalizedPlanSteps.length,
        status: "displayed_to_user",
      }),
    });
  } else {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: "Provide a concise plain-language `title`, 1-sentence `summary`, and 3-6 `steps`.",
      }),
    });
  }
}

export function handleUpdatePlan(context: ToolExecutionContext): ToolExecutionResult {
  const {
    args,
    isPlanMode,
    syncPlanToClient,
    chatMessages,
    call,
    toolTurn,
   } = context;
  const rawSteps = Array.isArray(args.steps) ? args.steps : [];
  const normalizedSteps: PlanStep[] = normalizeCommittedPlanSteps(
    rawSteps,
    isPlanMode
  );

  if (normalizedSteps.length > 0) {
    toolTurn.currentPlanSteps = normalizedSteps;
    if (context.activeConversationId) {
      try {
        syncSessionPlanDoc(context.activeConversationId, {
          steps: normalizedSteps,
        });
      } catch {
        // Non-fatal session doc sync
      }
    }
    syncPlanToClient(true);
  }

  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({ ok: true, count: normalizedSteps.length }),
  });
}
