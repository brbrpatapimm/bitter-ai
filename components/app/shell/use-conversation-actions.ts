import { useConversationUndo } from "./use-conversation-undo";
import * as React from "react";
import { toast } from "sonner";
import type { ShellViewMode } from "./shell-types";
import type { ConversationData, MessageData } from "@/lib/types";

import type { useConversationsState } from "./use-conversations-state";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useModelsAndPreferences } from "./use-models-and-preferences";
import type { SendChatMessage } from "./shell-types";

interface ConversationActionsOptions {
  conversation: Pick<ReturnType<typeof useConversationsState>, "activeConversationId" | "messages" | "setConversations" | "setActiveConversationId" | "setMessages">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "abortByConvRef" | "setChatError" | "setLatestStreamedMsgId">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "terminalMode" | "localCwd" | "defaultLocalDir">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "wsMetaMap" | "loadWorkspaceFiles">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setActiveQuestion">;
  model: Pick<ReturnType<typeof useModelsAndPreferences>, "setExecutionMode">;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
  handleSendMessage: SendChatMessage;
  handleStopStreaming: () => void;
}

export function useConversationActions({
  conversation,
  stream,
  desktop,
  workspace,
  presentation,
  model,
  setViewMode,
  handleSendMessage,
  handleStopStreaming,
}: ConversationActionsOptions) {
  const { activeConversationId, messages, setConversations, setActiveConversationId, setMessages } = conversation;
  const { localCwd } = desktop;
  const { activeWorkspaceId } = workspace;
  const { setExecutionMode } = model;

  const handleUndoToPoint = useConversationUndo({ conversation, stream, desktop, workspace, presentation, handleStopStreaming });

  const handleForkConversation = async (upToMessageId?: string) => {
    if (!activeConversationId) {
      toast.error("Start a conversation first before forking");
      return;
    }
    const toastId = toast.loading("Forking conversation...");
    const forkIdx = upToMessageId
      ? messages.findIndex((m) => m.id === upToMessageId)
      : -1;
    const forkTarget = forkIdx >= 0 ? messages[forkIdx] : undefined;
    try {
      const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "fork",
          upToMessageId,
          messageIndex: forkIdx >= 0 ? forkIdx : undefined,
          messageContent: forkTarget?.content?.slice(0, 4000),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.conversation) {
        toast.error(data.error || "Failed to fork conversation", { id: toastId });
        return;
      }
      const forked = data.conversation as ConversationData;
      setConversations((prev) => [forked, ...prev]);
      setActiveConversationId(forked.id);
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setViewMode("chat");
      toast.success(`Switched to "${forked.title}"`, { id: toastId });
    } catch {
      toast.error("Failed to fork conversation", { id: toastId });
    }
  };

  const handleCompactConversation = async (instructions?: string) => {
    if (!activeConversationId || messages.length === 0) {
      toast.info("Nothing to compact in this conversation yet");
      return;
    }
    const toastId = toast.loading("Compacting conversation context...");
    try {
      const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "compact", instructions }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to compact conversation", { id: toastId });
        return;
      }
      if (Array.isArray(data.messages)) {
        setMessages(data.messages);
      }
      toast.success(
        data.alreadyCompact
          ? "Conversation is already compact"
          : `Compacted ${data.compactedCount || messages.length} messages into summary`,
        { id: toastId }
      );
    } catch {
      toast.error("Failed to compact conversation", { id: toastId });
    }
  };

  const handleClearConversation = async () => {
    if (!activeConversationId) {
      setMessages([]);
      toast.success("Conversation cleared");
      return;
    }
    const res = await fetch(`/api/conversations/${activeConversationId}/actions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear" }),
    });
    if (res.ok) {
      setMessages([]);
      toast.success("Conversation cleared");
    } else {
      toast.error("Failed to clear conversation");
    }
  };

  const handleDoctorDiagnostic = async () => {
    const params = new URLSearchParams();
    if (localCwd) params.set("cwd", localCwd);
    if (activeWorkspaceId) params.set("workspaceId", activeWorkspaceId);
    const res = await fetch(`/api/doctor?${params.toString()}`, { cache: "no-store" });
    if (!res.ok) {
      toast.error("Failed to run /doctor check");
      return;
    }
    const data = await res.json();
    const diagMsg: MessageData = {
      id: `doctor_${Date.now()}`,
      conversation_id: activeConversationId ?? "",
      role: "assistant",
      content: String(data.report || "Diagnostic completed."),
      tool_calls: null,
      model_used: "/doctor",
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, diagMsg]);
  };

  const handleRollbackCheckpoint = async (checkpointId?: string) => {
    const res = await fetch("/api/checkpoints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "rollback",
        cwd: localCwd || undefined,
        checkpointId,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      checkpointId?: string;
      restored?: string[];
      deleted?: string[];
      skipped?: string[];
    };
    if (!res.ok) {
      toast.error(data.error || "Failed to rollback checkpoint");
      return;
    }
    const restoredCount = data.restored?.length ?? 0;
    const deletedCount = data.deleted?.length ?? 0;
    const skippedCount = data.skipped?.length ?? 0;
    toast.success(
      `Rolled back ${restoredCount} restored, ${deletedCount} removed (${data.checkpointId ?? "latest"})`
    );
    const cpMsg: MessageData = {
      id: `rollback_${Date.now()}`,
      conversation_id: activeConversationId ?? "",
      role: "assistant",
      content: `Rolled back checkpoint \`${data.checkpointId ?? "latest"}\`: **${restoredCount}** file(s) restored, **${deletedCount}** newly created file(s) deleted${skippedCount > 0 ? `, **${skippedCount}** skipped` : ""}.`,
      tool_calls: null,
      model_used: "/rollback",
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, cpMsg]);
  };


  const handleApprovePlan = (messageId: string) => {
    const targetMessage = messages.find((m) => m.id === messageId);
    const planItem = Array.isArray(targetMessage?.tool_calls)
      ? targetMessage.tool_calls.find((tc) => tc.kind === "plan_approval")
      : undefined;
    const isIndonesianPlan = planItem?.kind === "plan_approval" && planItem.lang === "id";

    setMessages((prev) =>
      prev.map((m) => {
        if (m.id !== messageId || !Array.isArray(m.tool_calls)) return m;
        return {
          ...m,
          tool_calls: m.tool_calls.map((tc) =>
            tc.kind === "plan_approval" ? { ...tc, status: "approved" } : tc
          ),
        };
      })
    );
    if (activeConversationId) {
      fetch(`/api/conversations/${activeConversationId}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_plan", messageId }),
      }).catch(() => { });
    }
    setExecutionMode("auto");
    void handleSendMessage(
      isIndonesianPlan
        ? "Setuju. Jalankan rencana di atas langkah demi langkah dan verifikasi hasilnya."
        : "Approved. Execute the implementation plan above step by step and verify the result.",
      [],
      { executionModeOverride: "auto", skipAutoPlan: true }
    );
  };

  return {
    handleForkConversation,
    handleCompactConversation,
    handleUndoToPoint,
    handleClearConversation,
    handleDoctorDiagnostic,
    handleRollbackCheckpoint,
    handleApprovePlan,
  };
}
