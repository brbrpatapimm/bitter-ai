import * as React from "react";
import { Sidebar } from "@/components/app/sidebar";
import type { ShellViewMode } from "./shell-types";

import type { PersistedGoalState } from "@/lib/chat/goal-mode";
import type { useConversationsState } from "./use-conversations-state";
import type { useModelsAndPreferences } from "./use-models-and-preferences";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useAmbientActivity } from "./use-ambient-activity";
import type { useBackgroundActivity } from "./use-background-activity";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { useConversationNavigation } from "./use-conversation-navigation";

interface ShellSidebarProps {
  conversation: Pick<ReturnType<typeof useConversationsState>, "conversations" | "activeConversationId">;
  model: Pick<ReturnType<typeof useModelsAndPreferences>, "profile">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "defaultLocalDir" | "isDesktop">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "sortedWorkspaces" | "handleSelectWorkspace" | "handleCreateWorkspace" | "handleUpdateWorkspace" | "handleTogglePinWorkspace" | "handleSelectWorkspaceFolder" | "handleDeleteWorkspace">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setCmdOpen" | "setSettingsOpen">;
  ambient: Pick<ReturnType<typeof useAmbientActivity>, "activeAutomationsCount">;
  background: Pick<ReturnType<typeof useBackgroundActivity>, "setBgSessions" | "setServerBgJobs" | "mergedBgSessions">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "streamingConvId" | "streamingConvIds" | "goalStateByConv" | "setGoalStateForConv">;
  navigation: Pick<ReturnType<typeof useConversationNavigation>, "handleSelectConversation" | "handleNewChat" | "handleRenameConversation" | "handleDeleteConversation">;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
  viewMode: ShellViewMode;
  userEmail: string | null;
}

export function ShellSidebar({
  conversation,
  model,
  desktop,
  workspace,
  presentation,
  ambient,
  background,
  stream,
  navigation,
  setViewMode,
  viewMode,
  userEmail,
}: ShellSidebarProps) {
  const { conversations, activeConversationId } = conversation;
  const { profile } = model;
  const { defaultLocalDir, isDesktop } = desktop;
  const { activeWorkspaceId, sortedWorkspaces, handleSelectWorkspace, handleCreateWorkspace, handleUpdateWorkspace, handleTogglePinWorkspace, handleSelectWorkspaceFolder, handleDeleteWorkspace } = workspace;
  const { setCmdOpen, setSettingsOpen } = presentation;
  const { activeAutomationsCount } = ambient;
  const { setBgSessions, setServerBgJobs, mergedBgSessions } = background;
  const { streamingConvId, streamingConvIds, goalStateByConv, setGoalStateForConv } = stream;
  const { handleSelectConversation, handleNewChat, handleRenameConversation, handleDeleteConversation } = navigation;

  React.useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    fetch("/api/goals")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { ok?: boolean; goals?: PersistedGoalState[] } | null) => {
        if (cancelled || !data?.ok || !Array.isArray(data.goals)) return;
        for (const g of data.goals) {
          if (g?.conversationId) setGoalStateForConv(g.conversationId, g);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isDesktop, setGoalStateForConv]);

  const goalStatusByConv = React.useMemo(() => {
    const out: Record<string, PersistedGoalState["status"]> = {};
    for (const [convId, g] of Object.entries(goalStateByConv)) {
      if (g && (g.status === "active" || g.status === "paused" || g.status === "blocked" || g.status === "max_rounds_reached")) {
        out[convId] = g.status;
      }
    }
    return out;
  }, [goalStateByConv]);

  return (
    <div className="h-full min-h-0">
      <Sidebar
        workspaces={sortedWorkspaces}
        conversations={conversations}
        activeWorkspaceId={activeWorkspaceId}
        activeConversationId={activeConversationId}
        viewMode={viewMode}
        runningAgentsCount={
          mergedBgSessions.filter(
            (s) => s.status === "running" || s.status === "queued"
          ).length
        }
        unreadAgentsCount={
          mergedBgSessions.filter(
            (s) =>
              s.unread && s.status !== "running" && s.status !== "queued"
          ).length
        }
        activeAutomationsCount={activeAutomationsCount}
        streamingConvId={streamingConvId}
        streamingConvIds={streamingConvIds}
        goalStatusByConv={goalStatusByConv}
        profile={profile}
        email={userEmail}
        defaultLocalDir={defaultLocalDir}
        onSelectInbox={() => setViewMode("inbox")}
        onSelectAgents={() => {
          setViewMode("agents");
          setBgSessions((prev) =>
            prev.map((s) => (s.unread ? { ...s, unread: false } : s))
          );
          setServerBgJobs((prev) =>
            prev.map((s) => (s.unread ? { ...s, unread: false } : s))
          );
          void fetch("/api/background-jobs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "mark_read" }),
          }).catch(() => { });
        }}
        onSelectAutomations={() => setViewMode("automations")}
        onSelectExplore={() => setViewMode("explore")}
        onSelectWorkspace={handleSelectWorkspace}
        onSelectConversation={handleSelectConversation}
        onNewChat={handleNewChat}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
        onCreateWorkspace={handleCreateWorkspace}
        onUpdateWorkspace={handleUpdateWorkspace}
        onTogglePinWorkspace={handleTogglePinWorkspace}
        onSelectWorkspaceFolder={handleSelectWorkspaceFolder}
        onDeleteWorkspace={handleDeleteWorkspace}
        onOpenCommandPalette={() => setCmdOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />
    </div>
  );
}
