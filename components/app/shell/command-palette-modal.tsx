import * as React from "react";
import { CommandPalette } from "@/components/app/command-palette";
import type { ShellViewMode } from "./shell-types";

import type { useConversationsState } from "./use-conversations-state";
import type { useModelsAndPreferences } from "./use-models-and-preferences";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useConversationNavigation } from "./use-conversation-navigation";

interface CommandPaletteModalProps {
  conversation: Pick<ReturnType<typeof useConversationsState>, "conversations">;
  model: Pick<ReturnType<typeof useModelsAndPreferences>, "handleSelectModel">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "sortedWorkspaces" | "handleSelectWorkspace">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setShowSidebar" | "setShowEditor" | "cmdOpen" | "setCmdOpen" | "setSettingsOpen">;
  navigation: Pick<ReturnType<typeof useConversationNavigation>, "handleSelectConversation" | "handleNewChat">;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
}

export function CommandPaletteModal({
  conversation,
  model,
  workspace,
  presentation,
  navigation,
  setViewMode,
}: CommandPaletteModalProps) {
  const { conversations } = conversation;
  const { handleSelectModel } = model;
  const { activeWorkspaceId, sortedWorkspaces, handleSelectWorkspace } = workspace;
  const { setShowSidebar, setShowEditor, cmdOpen, setCmdOpen, setSettingsOpen } = presentation;
  const { handleSelectConversation, handleNewChat } = navigation;

  return (
    <CommandPalette
      open={cmdOpen}
      onOpenChange={setCmdOpen}
      conversations={conversations}
      workspaces={sortedWorkspaces}
      activeWorkspaceId={activeWorkspaceId}
      onSelectWorkspace={handleSelectWorkspace}
      onSelectInbox={() => setViewMode("inbox")}
      onSelectAgents={() => setViewMode("agents")}
      onSelectExplore={() => setViewMode("explore")}
      onNewChat={() => handleNewChat(activeWorkspaceId)}
      onSelectModelPreset={handleSelectModel}
      onOpenSettings={() => setSettingsOpen(true)}
      onToggleSidebar={() => setShowSidebar((v) => !v)}
      onToggleEditor={() => setShowEditor((v) => !v)}
      onSelectConversation={handleSelectConversation}
    />
  );
}
