import { type TurnCompletionOutcome } from "@/lib/prompt-queue";
import type { ChatAttachment, MessageData } from "@/lib/types";

import type { useConversationsState } from "./use-conversations-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { usePromptQueueRunner } from "./use-prompt-queue-runner";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useBackgroundActivity } from "./use-background-activity";
import type { useModelsAndPreferences } from "./use-models-and-preferences";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useTerminalActions } from "./use-terminal-actions";
import type { ChatSendOptions } from "./shell-types";

export interface ChatStreamEffects {
  conversation: Pick<ReturnType<typeof useConversationsState>, "activeConversationIdRef" | "setActiveConversationId" | "setConversations" | "setMessages">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setActiveQuestion" | "setActiveProposalId" | "setShowEditor" | "setRightTab">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "cancelAutoRetryCountdown" | "rateLimitAutoRetriedRef" | "activeDraftKeyRef" | "abortByConvRef" | "nextRunIdRef" | "setActiveDraftKey" | "lastPromptByConvRef" | "setChatError" | "setFallbackFrom" | "setStreamsByConv" | "updateConvStream" | "setActiveModelUsed" | "setLiveContextStats" | "setLiveIntelligenceEvents" | "setLatestStreamedMsgId" | "setGoalStateForConv">;
  queue: Pick<ReturnType<typeof usePromptQueueRunner>, "queueByConvRef" | "setConvQueueState" | "syncQueueToServer" | "userStoppedByConvRef" | "immediateNextByConvRef" | "setQueueByConv" | "enqueueForConversation" | "onTurnFinished">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "sortedWorkspaces" | "wsMetaMap" | "loadWorkspaceFiles">;
  background: Pick<ReturnType<typeof useBackgroundActivity>, "setBgSessions" | "bgControllersRef">;
  model: Pick<ReturnType<typeof useModelsAndPreferences>, "selectedModel" | "executionMode" | "setExecutionMode" | "effortLevel" | "refreshLiveModels">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "terminalMode" | "localCwd" | "defaultLocalDir" | "setLocalCwd">;
  terminal: Pick<ReturnType<typeof useTerminalActions>, "setTerminalEntries">;
}

export interface StreamRun {
  controller: AbortController;
  runId: number;
  targetWorkspaceId: string;
  fgSessionKey: string;
  tempUserMsg: MessageData;
  cleanText: string;
  attachments: ChatAttachment[];
  options: ChatSendOptions | undefined;
  isViewingThisStream: () => boolean;
  streamKey: string;
  pendingDeltaChunk: string;
  deltaFlushTimer: number | null;
  lastBgPreviewAt: number;
  resolvedConvId: string | null;
  streamErrored: boolean;
  streamErrorDetail: string | null;
  doneReceived: boolean;
  terminalLocked: boolean;
  serverTurnOutcome: TurnCompletionOutcome | null;
  streamTextAccum: string;
  hadDesktopControlTool: boolean;
  flushPendingDelta: () => void;
  cancelPendingDelta: () => void;
}

export type StreamEventHandler = (payload: Record<string, unknown>) => void;
