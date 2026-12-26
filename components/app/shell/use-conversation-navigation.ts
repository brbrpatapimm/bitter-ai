import * as React from "react";
import { toast } from "sonner";
import type { ShellViewMode } from "./shell-types";
import type { ConversationData, MessageData } from "@/lib/types";

import type { useConversationsState } from "./use-conversations-state";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useModelsAndPreferences } from "./use-models-and-preferences";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { usePromptQueueRunner } from "./use-prompt-queue-runner";
import type { useShellPanels } from "./use-shell-panels";

interface ConversationNavigationOptions {
  conversation: Pick<ReturnType<typeof useConversationsState>, "activeConversationIdRef" | "setActiveConversationId" | "setMessages" | "setConversations">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "setActiveWorkspaceId" | "wsMetaMap" | "loadWorkspaceFiles">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "defaultLocalDir" | "isDesktop" | "setLocalCwd">;
  model: Pick<ReturnType<typeof useModelsAndPreferences>, "setExecutionMode" | "profile" | "setSelectedModel">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "cancelAutoRetryCountdown" | "activeDraftKeyRef" | "setActiveDraftKey" | "setActiveModelUsed" | "setFallbackFrom" | "setChatError" | "setLatestStreamedMsgId" | "abortByConvRef" | "setStreamsByConv" | "lastPromptByConvRef">;
  queue: Pick<ReturnType<typeof usePromptQueueRunner>, "userStoppedByConvRef" | "immediateNextByConvRef" | "setQueueByConv" | "queueByConvRef" | "syncQueueToServer">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setShowEditor" | "setRightTab" | "setActiveUiReference" | "setActiveProposalId">;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
}

export function useConversationNavigation({
  conversation,
  workspace,
  desktop,
  model,
  stream,
  queue,
  presentation,
  setViewMode,
}: ConversationNavigationOptions) {
  const { activeConversationIdRef, setActiveConversationId, setMessages, setConversations } = conversation;
  const { activeWorkspaceId, setActiveWorkspaceId, wsMetaMap, loadWorkspaceFiles } = workspace;
  const { defaultLocalDir, isDesktop, setLocalCwd } = desktop;
  const { setExecutionMode, profile, setSelectedModel } = model;
  const { cancelAutoRetryCountdown, activeDraftKeyRef, setActiveDraftKey, setActiveModelUsed, setFallbackFrom, setChatError, setLatestStreamedMsgId, abortByConvRef, setStreamsByConv, lastPromptByConvRef } = stream;
  const { userStoppedByConvRef, immediateNextByConvRef, setQueueByConv, queueByConvRef, syncQueueToServer } = queue;
  const { setShowEditor, setRightTab, setActiveUiReference, setActiveProposalId } = presentation;

  const newChatDebounceRef = React.useRef<number>(0);

  const handleSelectConversation = async (conversationId: string) => {
    cancelAutoRetryCountdown();
    setExecutionMode("auto");
    activeConversationIdRef.current = conversationId;
    activeDraftKeyRef.current = null;
    setActiveDraftKey(null);
    setActiveConversationId(conversationId);
    setMessages([]);
    setActiveModelUsed(null);
    setFallbackFrom(null);
    setViewMode("chat");
    setRightTab("overview");
    setActiveUiReference(null);
    setActiveProposalId(null);
    setChatError(null);
    setLatestStreamedMsgId(null);

    const res = await fetch(`/api/conversations/${conversationId}`);
    if (activeConversationIdRef.current !== conversationId) return;
    if (!res.ok) {
      toast.error("Failed to load conversation");
      return;
    }
    const data = await res.json();
    if (activeConversationIdRef.current !== conversationId) return;
    const conv = data.conversation as ConversationData;
    const loadedMessages = (data.messages ?? []) as MessageData[];
    setMessages(loadedMessages);
    const rawPreset = conv.model_preset || profile.default_model || "balanced";
    setSelectedModel(rawPreset === "fast" ? "balanced" : rawPreset);
    if (conv.workspace_id !== activeWorkspaceId) {
      setActiveWorkspaceId(conv.workspace_id);
      const nextDir = wsMetaMap[conv.workspace_id]?.localPath || defaultLocalDir;
      if (isDesktop && nextDir) {
        setLocalCwd(nextDir);
      }
      await loadWorkspaceFiles(conv.workspace_id, nextDir);
    }
  };

  const handleNewChat = async (workspaceId?: string) => {
    const now = Date.now();
    if (now - newChatDebounceRef.current < 260) return;
    newChatDebounceRef.current = now;

    cancelAutoRetryCountdown();
    setExecutionMode("auto");
    const wsId = workspaceId || activeWorkspaceId;
    activeConversationIdRef.current = null;
    activeDraftKeyRef.current = null;
    setActiveDraftKey(null);
    setActiveWorkspaceId(wsId);
    const nextWsDir = wsMetaMap[wsId]?.localPath || defaultLocalDir;
    if (isDesktop && nextWsDir) {
      setLocalCwd(nextWsDir);
    }
    setActiveConversationId(null);
    setMessages([]);
    setChatError(null);
    setLatestStreamedMsgId(null);
    setActiveModelUsed(null);
    setFallbackFrom(null);
    setShowEditor(false);
    setRightTab("overview");
    setActiveProposalId(null);
    setViewMode("chat");
  };
  const handleNewChatRef = React.useRef(handleNewChat);
  handleNewChatRef.current = handleNewChat;

  const handleRenameConversation = async (id: string, title: string) => {
    const cleaned = title.trim();
    if (!cleaned) return;
    setConversations((prev) =>
      prev.map((c) => (c.id === id ? { ...c, title: cleaned } : c))
    );
    const res = await fetch(`/api/conversations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: cleaned }),
    });
    if (!res.ok) {
      toast.error("Failed to rename conversation");
    }
  };

  const handleDeleteConversation = async (id: string) => {
    // Abort any live stream and drop queued messages for the deleted conversation
    userStoppedByConvRef.current.set(id, true);
    immediateNextByConvRef.current.delete(id);
    const activeCtrl = abortByConvRef.current.get(id);
    if (activeCtrl) {
      activeCtrl.abort();
      abortByConvRef.current.delete(id);
    }
    setStreamsByConv((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setQueueByConv((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      queueByConvRef.current = next;
      return next;
    });
    syncQueueToServer({ action: "clear", conversationId: id });
    lastPromptByConvRef.current.delete(id);

    const res = await fetch(`/api/conversations/${id}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error("Failed to delete conversation");
      return;
    }
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (activeConversationIdRef.current === id) {
      activeConversationIdRef.current = null;
      setActiveConversationId(null);
      setMessages([]);
      setViewMode("inbox");
    }
  };

  return {
    handleSelectConversation,
    handleNewChat,
    handleNewChatRef,
    handleRenameConversation,
    handleDeleteConversation,
  };
}
