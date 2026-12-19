import { randomUUID } from "crypto";
import type {  PlanChecklistItem, SkillsUsedItem, SkillUsedEntry } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CreateTurnPresentationInput {
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  directInvokedSkill: PreparedChatTurn["directInvokedSkill"];
  autoTriggeredSkills: PreparedChatTurn["autoTriggeredSkills"];
}

export function createTurnPresentation({
    toolTurn,
    turnProgress,
    send,
    collectedToolItems,
    directInvokedSkill,
    autoTriggeredSkills,
   }: CreateTurnPresentationInput) {
  const syncPlanToClient = (persist = false, allowEmpty = false) => {
    if (toolTurn.currentPlanSteps.length === 0 && !allowEmpty) return;
    const snapshot = toolTurn.currentPlanSteps.map((s) => ({ ...s }));
    turnProgress.activePlanSnapshotForInterrupt = snapshot;
    send("plan", { steps: snapshot });
    if (persist) {
      const existingIdx = collectedToolItems.findIndex((i) => i.kind === "plan");
      if (snapshot.length === 0) {
        if (existingIdx >= 0) {
          collectedToolItems.splice(existingIdx, 1);
        }
        return;
      }
      const planItem: PlanChecklistItem = {
        id: existingIdx >= 0 ? collectedToolItems[existingIdx].id : `plan_auto_${randomUUID().slice(0, 8)}`,
        kind: "plan",
        steps: snapshot,
      };
      if (existingIdx >= 0) {
        collectedToolItems[existingIdx] = planItem;
      } else {
        collectedToolItems.unshift(planItem);
      }
    }
  };

  const usedSkillsMap = new Map<string, SkillUsedEntry>();
  const syncSkillsUsed = () => {
    if (usedSkillsMap.size === 0) return;
    const skillsList = Array.from(usedSkillsMap.values());
    const existingIdx = collectedToolItems.findIndex((i) => i.kind === "skills_used");
    const item: SkillsUsedItem = {
      id:
        existingIdx >= 0
          ? collectedToolItems[existingIdx].id
          : `skills_${randomUUID().slice(0, 8)}`,
      kind: "skills_used",
      skills: skillsList,
    };
    if (existingIdx >= 0) {
      collectedToolItems[existingIdx] = item;
    } else {
      collectedToolItems.push(item);
    }
    send("skills_used", item);
  };

  if (directInvokedSkill) {
    usedSkillsMap.set(directInvokedSkill.slug, {
      slug: directInvokedSkill.slug,
      name: directInvokedSkill.name,
      mode: "manual",
      sourceLabel: directInvokedSkill.sourceLabel,
    });
  }

  for (const autoSkill of autoTriggeredSkills) {
    usedSkillsMap.set(autoSkill.slug, {
      slug: autoSkill.slug,
      name: autoSkill.name,
      mode: "auto",
      sourceLabel: autoSkill.sourceLabel,
    });
    send("tool_call", {
      name: "read_skill",
      path: `Auto: ${autoSkill.name}`,
    });
  }
  syncSkillsUsed();

  return { syncPlanToClient, usedSkillsMap, syncSkillsUsed };
}
