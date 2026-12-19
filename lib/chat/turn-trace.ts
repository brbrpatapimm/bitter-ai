import { randomUUID } from "crypto";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CreateTurnTraceInput {
  activeConversationId: PreparedChatTurn["activeConversationId"];
  workspaceMemoryScope: PreparedChatTurn["workspaceMemoryScope"];
  turnMode: PreparedChatTurn["turnMode"];
  message: PreparedChatTurn["message"];
  modelChain: PreparedChatTurn["modelChain"];
  episodicMemoryRecall: PreparedChatTurn["episodicMemoryRecall"];
  classifiedToolProfile: PreparedChatTurn["classifiedToolProfile"];
  toolStrategy: PreparedChatTurn["toolStrategy"];
  agentTools: PreparedChatTurn["agentTools"];
  lazyMcpDeferredCount: PreparedChatTurn["lazyMcpDeferredCount"];
  sentCatalogChars: PreparedChatTurn["sentCatalogChars"];
  toolSchemaCharsSaved: PreparedChatTurn["toolSchemaCharsSaved"];
  autoTriggeredSkills: PreparedChatTurn["autoTriggeredSkills"];
}

export function createTurnTrace({
    activeConversationId,
    workspaceMemoryScope,
    turnMode,
    message,
    modelChain,
    episodicMemoryRecall,
    classifiedToolProfile,
    toolStrategy,
    agentTools,
    lazyMcpDeferredCount,
    sentCatalogChars,
    toolSchemaCharsSaved,
    autoTriggeredSkills,
   }: CreateTurnTraceInput) {
  const traceRecorder = new TurnTraceRecorder({
    turnId: randomUUID(),
    conversationId: activeConversationId || "",
    workspaceScope: workspaceMemoryScope,
    turnMode,
    userPrompt: message,
    modelPrimary: modelChain[0] ?? "auto",
  });
  traceRecorder.memoriesRecalled = episodicMemoryRecall.count;
  traceRecorder.toolProfile = classifiedToolProfile;
  traceRecorder.toolStrategy = toolStrategy;
  traceRecorder.toolCount = agentTools.length;
  traceRecorder.prunedFromCount = agentTools.length + lazyMcpDeferredCount;
  traceRecorder.lazyMcpCount = lazyMcpDeferredCount;
  traceRecorder.toolSchemaChars = sentCatalogChars;
  traceRecorder.toolSchemaCharsSaved = toolSchemaCharsSaved;
  if (autoTriggeredSkills.length > 0) {
    traceRecorder.addSkills(autoTriggeredSkills.map((s) => s.slug || s.name));
  }

  return { traceRecorder };
}
