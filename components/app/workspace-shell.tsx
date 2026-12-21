"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { BitterLoadingScreen } from "@/components/app/bitter-loading-screen";
import type { ShellViewMode } from "@/components/app/shell/shell-types";
import { useShellKeybinds } from "@/components/app/shell/use-shell-keybinds";
import type { AvailableModel } from "@/lib/models";
import type { ConversationData, ProfileData, WorkspaceData, WorkspaceFileData } from "@/lib/types";
import { useAppUpdater } from "@/components/app/shell/use-app-updater";
import { useWorkspaceBoot } from "@/components/app/shell/use-workspace-boot";
import { useModelsAndPreferences } from "@/components/app/shell/use-models-and-preferences";
import { useDesktopWorkspace } from "@/components/app/shell/use-desktop-workspace";
import { useAmbientActivity } from "@/components/app/shell/use-ambient-activity";
import { useConversationsState } from "@/components/app/shell/use-conversations-state";
import { useWorkspacesState } from "@/components/app/shell/use-workspaces-state";
import { useOpenFileLink } from "@/components/app/shell/use-open-file-link";
import { useBackgroundActivity } from "@/components/app/shell/use-background-activity";
import { useBackgroundJobs } from "@/components/app/shell/use-background-jobs";
import { useChatStreamState } from "@/components/app/shell/use-chat-stream-state";
import { usePromptQueueRunner } from "@/components/app/shell/use-prompt-queue-runner";
import { useShellPanels } from "@/components/app/shell/use-shell-panels";
import { useConversationNavigation } from "@/components/app/shell/use-conversation-navigation";
import { useStopChatStream } from "@/components/app/shell/use-stop-chat-stream";
import { useConversationActions } from "@/components/app/shell/use-conversation-actions";
import { useWorkspaceFileActions } from "@/components/app/shell/use-workspace-file-actions";
import { useTerminalActions } from "@/components/app/shell/use-terminal-actions";
import { useShellOverview } from "@/components/app/shell/use-shell-overview";
import { useChatStream } from "@/components/app/shell/use-chat-stream";
import { ShellSidebar } from "@/components/app/shell/shell-sidebar";
import { ShellMainPane } from "@/components/app/shell/shell-main-pane";
import { ShellEditorPane } from "@/components/app/shell/shell-editor-pane";
import { ShellDialogs } from "@/components/app/shell/shell-dialogs";
import { CommandPaletteModal } from "@/components/app/shell/command-palette-modal";
import { WorkspacePanels } from "@/components/app/shell/workspace-panels";
import { ShellTitlebar } from "@/components/app/shell/shell-titlebar";

interface WorkspaceShellProps {
  initialProfile: ProfileData;
  userEmail: string | null;
  initialWorkspaces: WorkspaceData[];
  initialConversations: ConversationData[];
  initialFiles: WorkspaceFileData[];
  initialModels: AvailableModel[];
}

export function WorkspaceShell({
  initialProfile,
  userEmail,
  initialWorkspaces,
  initialConversations,
  initialFiles,
  initialModels,
}: WorkspaceShellProps) {
  const { setTheme } = useTheme();
  const [viewMode, setViewMode] = React.useState<ShellViewMode>("inbox");
  const handleSendMessageRef = React.useRef<((msg: string) => Promise<void>) | null>(null);

  const conversation = useConversationsState({ initialConversations });
  const { activeConversationId, activeConversationIdRef, setConversations } = conversation;
  const model = useModelsAndPreferences({
    initialProfile, initialModels, activeConversationId, setConversations, setTheme,
  });
  const boot = useWorkspaceBoot({ refreshLiveModels: model.refreshLiveModels });
  const updater = useAppUpdater();
  const desktop = useDesktopWorkspace();
  const workspace = useWorkspacesState({
    initialWorkspaces, initialFiles, desktop, conversationState: conversation, setViewMode,
  });
  const presentation = useShellPanels({ activeConversationId });

  const ambient = useAmbientActivity({ setViewMode, handleSendMessageRef });
  const background = useBackgroundActivity({ setViewMode });
  const stream = useChatStreamState({ activeConversationId });
  const queue = usePromptQueueRunner({
    activeConversationId,
    activeConversationIdRef,
    activeDraftKeyRef: stream.activeDraftKeyRef,
    currentStreamKey: stream.currentStreamKey,
    abortByConvRef: stream.abortByConvRef,
    isDesktop: desktop.isDesktop,
    handleSendMessage: (text, attachments, options): Promise<boolean> =>
      handleSendMessage(text, attachments, options),
  });
  const terminal = useTerminalActions({ presentation, desktop, workspace, conversation });
  const handleSendMessage = useChatStream({
    conversation, presentation, stream, queue, workspace, background, model, desktop, terminal,
  });
  const { refreshAgentContextMeta } = model;
  const { localCwd } = desktop;
  const { activeWorkspaceId } = workspace;

  React.useEffect(() => {
    refreshAgentContextMeta(localCwd, activeWorkspaceId);
  }, [activeWorkspaceId, localCwd, refreshAgentContextMeta]);

  React.useEffect(() => {
    handleSendMessageRef.current = async (msg) => {
      await handleSendMessage(msg);
    };
  });

  const stop = useStopChatStream({ conversation, stream, queue });
  const actions = useConversationActions({
    conversation, stream, desktop, workspace, presentation, model, setViewMode, handleSendMessage,
    handleStopStreaming: stop.handleStopStreaming,
  });
  const navigation = useConversationNavigation({
    conversation, workspace, desktop, model, stream, queue, presentation, setViewMode,
  });
  const jobs = useBackgroundJobs({
    workspace, desktop, background, selectedModel: model.selectedModel, setViewMode,
    handleSelectConversation: navigation.handleSelectConversation,
  });
  const fileActions = useWorkspaceFileActions({ workspace, desktop, conversation });
  const openFile = useOpenFileLink({
    workspace, desktop, setShowEditor: presentation.setShowEditor, setRightTab: presentation.setRightTab,
  });
  const overview = useShellOverview({ conversation, stream });

  const { setExternalDraftInsert } = presentation;
  const handleAskAiSelection = React.useCallback(
    (ctx: { path: string; startLine: number; endLine: number; code: string }) => {
      const rangeTag =
        ctx.startLine === ctx.endLine
          ? `L${ctx.startLine}`
          : `L${ctx.startLine}-L${ctx.endLine}`;
      const ext = ctx.path.split(".").pop()?.toLowerCase() ?? "";
      const snippet = `Regarding @${ctx.path}#${rangeTag}:\n\`\`\`${ext}\n${ctx.code}\n\`\`\`\n\n`;
      setViewMode("chat");
      setExternalDraftInsert({ id: Date.now(), text: snippet });
    },
    [setExternalDraftInsert]
  );
  const hasRunningAgents = stream.streamingConvIds.length > 0 ||
    background.mergedBgSessions.some((s) => s.status === "running" || s.status === "queued");

  // Release idle LSP & SQLite handles for the previous local workspace on switch
  // whenever no agent stream is currently running.
  const prevLocalCwdRef = React.useRef<string>(desktop.localCwd);
  React.useEffect(() => {
    const prev = prevLocalCwdRef.current;
    const next = desktop.localCwd;
    if (desktop.isDesktop && prev && next && prev !== next && !hasRunningAgents) {
      void fetch("/api/intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "release_workspace", cwd: prev }),
      }).catch(() => {});
    }
    prevLocalCwdRef.current = next;
  }, [desktop.isDesktop, desktop.localCwd, hasRunningAgents]);

  useShellKeybinds({
    setCmdOpen: presentation.setCmdOpen,
    setSettingsOpen: presentation.setSettingsOpen,
    setShowSidebar: presentation.setShowSidebar,
    setShowEditor: presentation.setShowEditor,
    setViewMode,
    setTheme,
    settingsOpen: presentation.settingsOpen,
    handleNewChatRef: navigation.handleNewChatRef,
  });

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--shell)] text-foreground">
      <ShellTitlebar
        updater={updater}
        workspace={workspace}
        presentation={presentation}
        overview={overview}
      />
      {presentation.settingsOpen && (
        <ShellDialogs
          model={model}
          presentation={presentation}
          ambient={ambient}
          workspace={workspace}
        />
      )}
      <WorkspacePanels
        settingsOpen={presentation.settingsOpen}
        showSidebar={presentation.showSidebar}
        showEditor={presentation.showEditor}
        wideEditor={
          presentation.rightTab === "files" ||
          presentation.rightTab === "diff" ||
          presentation.rightTab === "terminal" ||
          presentation.rightTab === "preview"
        }
        sidebar={
          <ShellSidebar
            conversation={conversation}
            model={model}
            desktop={desktop}
            workspace={workspace}
            presentation={presentation}
            ambient={ambient}
            background={background}
            stream={stream}
            navigation={navigation}
            setViewMode={setViewMode}
            viewMode={viewMode}
            userEmail={userEmail}
          />
        }
        main={
          <ShellMainPane
            conversation={conversation}
            model={model}
            desktop={desktop}
            workspace={workspace}
            presentation={presentation}
            ambient={ambient}
            background={background}
            stream={stream}
            queue={queue}
            actions={actions}
            openFile={openFile}
            navigation={navigation}
            terminal={terminal}
            stop={stop}
            jobs={jobs}
            fileActions={fileActions}
            setViewMode={setViewMode}
            viewMode={viewMode}
            hasRunningAgents={hasRunningAgents}
            handleSendMessage={handleSendMessage}
          />
        }
        editor={
          <ShellEditorPane
            conversationId={activeConversationId}
            desktop={desktop}
            workspace={workspace}
            presentation={presentation}
            stream={stream}
            terminal={terminal}
            fileActions={fileActions}
            overview={overview}
            onStopStreaming={stop.handleStopStreaming}
            setViewMode={setViewMode}
            handleSendMessage={handleSendMessage}
            handleAskAiSelection={handleAskAiSelection}
          />
        }
      />
      <CommandPaletteModal
        conversation={conversation}
        model={model}
        workspace={workspace}
        presentation={presentation}
        navigation={navigation}
        setViewMode={setViewMode}
      />
      {boot.bootVisible && (
        <BitterLoadingScreen
          progress={boot.bootProgress}
          statusText={boot.bootStatus}
          leaving={boot.bootLeaving}
        />
      )}
    </div>
  );
}
