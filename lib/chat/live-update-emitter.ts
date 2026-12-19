import { randomUUID } from "crypto";
import { extractCleanLiveUpdateText } from "@/lib/stream-guard";
import type { AgentToolItem, LiveUpdateItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CreateLiveUpdateEmitterInput {
  agentPrefs: PreparedChatTurn["agentPrefs"];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
}

export function createLiveUpdateEmitter({ agentPrefs, turnProgress, send }: CreateLiveUpdateEmitterInput) {
  const collectedToolItems: AgentToolItem[] = [];
  const emittedLiveUpdateSigs = new Set<string>();

  const emitLiveUpdate = (rawText: string) => {
    if (agentPrefs.personalization.liveUpdate === "off") return;
    if (turnProgress.emittedLiveUpdateCount >= 6) return;
    const clean = extractCleanLiveUpdateText(rawText);
    if (!clean) return;
    const sig = clean.toLowerCase().replace(/\s+/g, " ").slice(0, 140);
    if (emittedLiveUpdateSigs.has(sig)) return;
    emittedLiveUpdateSigs.add(sig);
    const phase: "lead" | "progress" = turnProgress.emittedLiveUpdateCount === 0 ? "lead" : "progress";
    turnProgress.emittedLiveUpdateCount += 1;
    const liveItem: LiveUpdateItem = {
      id: `live_${randomUUID().slice(0, 8)}`,
      kind: "live_update",
      text: clean,
      phase,
      createdAt: new Date().toISOString(),
    };
    collectedToolItems.push(liveItem);
    send("live_update", liveItem);
  };

  return { collectedToolItems, emitLiveUpdate };
}
