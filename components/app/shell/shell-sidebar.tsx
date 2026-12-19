import * as React from "react";
import { Sidebar } from "@/components/app/sidebar";
import type { ShellViewMode } from "./shell-types";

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
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "defaultLocalDir">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "sortedWorkspaces" | "handleSelectWorkspace" | "handleCreateWorkspace" | "handleUpdateWorkspace" | "handleTogglePinWorkspace" | "handleSelectWorkspaceFolder" | "handleDeleteWorkspace">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setCmdOpen" | "setSettingsOpen">;
  ambient: Pick<ReturnType<typeof useAmbientActivity>, "activeAutomationsCount">;
  background: Pick<ReturnType<typeof useBackgroundActivity>, "setBgSessions" | "setServerBgJobs" | "mergedBgSessions">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "streamingConvId" | "streamingConvIds">;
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
  const { defaultLocalDir } = desktop;
  const { activeWorkspaceId, sortedWorkspaces, handleSelectWorkspace, handleCreateWorkspace, handleUpdateWorkspace, handleTogglePinWorkspace, handleSelectWorkspaceFolder, handleDeleteWorkspace } = workspace;
  const { setCmdOpen, setSettingsOpen } = presentation;
  const { activeAutomationsCount } = ambient;
  const { setBgSessions, setServerBgJobs, mergedBgSessions } = background;
  const { streamingConvId, streamingConvIds } = stream;
  const { handleSelectConversation, handleNewChat, handleRenameConversation, handleDeleteConversation } = navigation;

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
