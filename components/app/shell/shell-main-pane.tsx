import * as React from "react";
import { Button } from "@/components/ui/button";
import { ChatPane } from "@/components/app/chat-pane";
import { ExplorePane } from "@/components/app/explore-pane";
import { AgentsPane } from "@/components/app/agents-pane";
import { AutomationsPane } from "@/components/app/automations-pane";
import type { ShellViewMode } from "./shell-types";

import type { useConversationsState } from "./use-conversations-state";
import type { useModelsAndPreferences } from "./use-models-and-preferences";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useAmbientActivity } from "./use-ambient-activity";
import type { useBackgroundActivity } from "./use-background-activity";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { usePromptQueueRunner } from "./use-prompt-queue-runner";
import type { useConversationActions } from "./use-conversation-actions";
import type { useOpenFileLink } from "./use-open-file-link";
import type { useConversationNavigation } from "./use-conversation-navigation";
import type { useTerminalActions } from "./use-terminal-actions";
import type { useStopChatStream } from "./use-stop-chat-stream";
import type { useBackgroundJobs } from "./use-background-jobs";
import type { useWorkspaceFileActions } from "./use-workspace-file-actions";
import type { SendChatMessage } from "./shell-types";

interface ShellMainPaneProps {
  conversation: Pick<ReturnType<typeof useConversationsState>, "conversations" | "activeConversationId" | "messages" | "activeConversation">;
  model: Pick<ReturnType<typeof useModelsAndPreferences>, "profile" | "models" | "selectedModel" | "setSelectedModel" | "executionMode" | "setExecutionMode" | "effortLevel" | "setEffortLevel" | "instructionFilesCount" | "handleSelectModel">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "terminalMode" | "defaultLocalDir" | "localCwd">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "sortedWorkspaces" | "activeWorkspace" | "handleCreateWorkspace" | "handleSelectWorkspaceFolder">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "showEditor" | "setShowEditor" | "rightTab" | "setRightTab" | "activeUiReference" | "setActiveUiReference" | "setActiveProposalId" | "externalDraftInsert" | "activeQuestion" | "setActiveQuestion" | "setCmdOpen" | "setSettingsOpen" | "setSettingsTab" | "setCustomProviderSignal">;
  ambient: Pick<ReturnType<typeof useAmbientActivity>, "setActiveAutomationsCount">;
  background: Pick<ReturnType<typeof useBackgroundActivity>, "mergedBgSessions">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "activeDraftKey" | "latestStreamedMsgId" | "activeModelUsed" | "fallbackFrom" | "chatError" | "setChatError" | "rateLimitCountdown" | "cancelAutoRetryCountdown" | "lastPromptByConvRef" | "isStreaming" | "isStopping" | "streamingConvId" | "streamingConvIds" | "streamingText" | "streamingStatus" | "streamingTools" | "streamingSteps" | "streamingPlan" | "streamingSubagents" | "activeGoalState" | "setGoalStateForConv">;
  queue: Pick<ReturnType<typeof usePromptQueueRunner>, "activePromptQueue" | "handleAddQueuedPrompt" | "handleEditQueuedMessage" | "handleRemoveQueuedMessage" | "handleReorderQueuedMessages" | "handleClearQueuedMessages" | "handleResumeQueuedMessages" | "handleSendQueuedImmediately">;
  actions: Pick<ReturnType<typeof useConversationActions>, "handleForkConversation" | "handleCompactConversation" | "handleUndoToPoint" | "handleClearConversation" | "handleDoctorDiagnostic" | "handleRollbackCheckpoint" | "handleApprovePlan">;
  openFile: Pick<ReturnType<typeof useOpenFileLink>, "handleOpenFileLink">;
  navigation: Pick<ReturnType<typeof useConversationNavigation>, "handleSelectConversation" | "handleNewChat" | "handleRenameConversation" | "handleDeleteConversation">;
  terminal: Pick<ReturnType<typeof useTerminalActions>, "runningCommand" | "handleCommandAction">;
  stop: Pick<ReturnType<typeof useStopChatStream>, "handleStopStreaming">;
  jobs: Pick<ReturnType<typeof useBackgroundJobs>, "handleLaunchBackgroundAgent" | "handleStopBackgroundSession" | "handleDismissBackgroundSession" | "handleMergeBackgroundWorktree" | "handleDiscardBackgroundWorktree" | "handleOpenBackgroundSession">;
  fileActions: Pick<ReturnType<typeof useWorkspaceFileActions>, "handleProposalAction">;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
  viewMode: ShellViewMode;
  hasRunningAgents: boolean;
  handleSendMessage: SendChatMessage;
}

export function ShellMainPane({
  conversation,
  model,
  desktop,
  workspace,
  presentation,
  ambient,
  background,
  stream,
  queue,
  actions,
  openFile,
  navigation,
  terminal,
  stop,
  jobs,
  fileActions,
  setViewMode,
  viewMode,
  hasRunningAgents,
  handleSendMessage,
}: ShellMainPaneProps) {
  const { conversations, activeConversationId, messages, activeConversation } = conversation;
  const { profile, models, selectedModel, setSelectedModel, executionMode, setExecutionMode, effortLevel, setEffortLevel, instructionFilesCount, handleSelectModel } = model;
  const { isDesktop, terminalMode, defaultLocalDir, localCwd } = desktop;
  const { activeWorkspaceId, sortedWorkspaces, activeWorkspace, handleCreateWorkspace, handleSelectWorkspaceFolder } = workspace;
  const { showEditor, setShowEditor, rightTab, setRightTab, activeUiReference, setActiveUiReference, setActiveProposalId, externalDraftInsert, activeQuestion, setActiveQuestion, setCmdOpen, setSettingsOpen, setSettingsTab, setCustomProviderSignal } = presentation;
  const { setActiveAutomationsCount } = ambient;
  const { mergedBgSessions } = background;
  const { activeDraftKey, latestStreamedMsgId, activeModelUsed, fallbackFrom, chatError, setChatError, rateLimitCountdown, cancelAutoRetryCountdown, lastPromptByConvRef, isStreaming, isStopping, streamingConvId, streamingConvIds, streamingText, streamingStatus, streamingTools, streamingSteps, streamingPlan, streamingSubagents, activeGoalState, setGoalStateForConv } = stream;
  const { activePromptQueue, handleAddQueuedPrompt, handleEditQueuedMessage, handleRemoveQueuedMessage, handleReorderQueuedMessages, handleClearQueuedMessages, handleResumeQueuedMessages, handleSendQueuedImmediately } = queue;
  const { handleForkConversation, handleCompactConversation, handleUndoToPoint, handleClearConversation, handleDoctorDiagnostic, handleRollbackCheckpoint, handleApprovePlan } = actions;
  const { handleOpenFileLink } = openFile;
  const { handleSelectConversation, handleNewChat, handleRenameConversation, handleDeleteConversation } = navigation;
  const { runningCommand, handleCommandAction } = terminal;
  const { handleStopStreaming } = stop;
  const { handleLaunchBackgroundAgent, handleStopBackgroundSession, handleDismissBackgroundSession, handleMergeBackgroundWorktree, handleDiscardBackgroundWorktree, handleOpenBackgroundSession } = jobs;
  const { handleProposalAction } = fileActions;

  return (
    <>
      {activeWorkspace ? (
        <div className="bitter-surface-card h-full min-h-0 overflow-hidden bg-background">
          {viewMode === "explore" ? (
            <ExplorePane
              workspaceName={activeWorkspace.name}
              localCwd={activeWorkspace.local_path || localCwd}
              userId={profile.id}
              hasRunningAgents={hasRunningAgents}
            />
          ) : viewMode === "automations" ? (
            <AutomationsPane
              activeWorkspaceCwd={activeWorkspace.local_path || localCwd}
              onCountChange={setActiveAutomationsCount}
              onRunPromptInChat={(promptText) => {
                setViewMode("chat");
                void handleSendMessage(promptText);
              }}
            />
          ) : viewMode === "agents" ? (
            <AgentsPane
              sessions={mergedBgSessions}
              workspaces={sortedWorkspaces}
              activeWorkspaceId={activeWorkspaceId}
              defaultLocalCwd={localCwd || defaultLocalDir || null}
              models={models}
              selectedModel={selectedModel}
              conversations={conversations}
              onSelectWorkspaceFolder={handleSelectWorkspaceFolder}
              onOpenModelSettings={() => {
                setSettingsTab("model");
                setSettingsOpen(true);
              }}
              onOpenCustomProviderSettings={() => {
                setSettingsTab("model");
                setCustomProviderSignal((n) => n + 1);
                setSettingsOpen(true);
              }}
              onLaunchBackgroundAgent={handleLaunchBackgroundAgent}
              onOpenSession={handleOpenBackgroundSession}
              onStopSession={handleStopBackgroundSession}
              onDismissSession={handleDismissBackgroundSession}
              onMergeWorktree={handleMergeBackgroundWorktree}
              onDiscardWorktree={handleDiscardBackgroundWorktree}
              onSelectConversation={handleSelectConversation}
            />
          ) : (
            <ChatPane
              viewMode={viewMode}
              workspaces={sortedWorkspaces}
              activeWorkspace={activeWorkspace}
              conversations={conversations}
              activeConversation={activeConversation}
              messages={messages}
              streamingText={streamingText}
              streamingStatus={streamingStatus}
              streamingTools={streamingTools}
              streamingSteps={streamingSteps}
              streamingPlan={streamingPlan}
              streamingSubagents={streamingSubagents}
              latestStreamedMsgId={latestStreamedMsgId}
              promptQueue={activePromptQueue}
              streamingConvId={streamingConvId}
              streamingConvIds={streamingConvIds}
              isStreaming={isStreaming}
              isStopping={isStopping}
              runningCommand={runningCommand}
              activeModelUsed={activeModelUsed}
              fallbackFrom={fallbackFrom}
              chatError={chatError}
              rateLimitCountdown={rateLimitCountdown}
              onCancelAutoRetry={cancelAutoRetryCountdown}
              selectedModel={selectedModel}
              executionMode={executionMode}
              effortLevel={effortLevel}
              instructionFilesCount={instructionFilesCount}
              models={models}
              isDesktop={isDesktop}
              terminalMode={terminalMode}
              localCwd={localCwd}
              onSelectModel={handleSelectModel}
              onChangeExecutionMode={setExecutionMode}
              onChangeEffortLevel={(nextEffort) => {
                setEffortLevel(nextEffort);
                fetch("/api/memory", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    action: "update_preferences",
                    defaultEffort: nextEffort,
                  }),
                }).catch(() => { });
              }}
              onApprovePlan={handleApprovePlan}
              onForkConversation={handleForkConversation}
              onUndoToPoint={handleUndoToPoint}
              onCompactConversation={handleCompactConversation}
              onClearConversation={handleClearConversation}
              onDoctorDiagnostic={handleDoctorDiagnostic}
              onRollbackCheckpoint={handleRollbackCheckpoint}
              onOpenMemorySettings={() => {
                setSettingsTab("model");
                setSettingsOpen(true);
              }}
              onOpenCustomProviderSettings={() => {
                setSettingsTab("model");
                setCustomProviderSignal((n) => n + 1);
                setSettingsOpen(true);
              }}
              onSelectConversation={handleSelectConversation}
              onRenameConversation={handleRenameConversation}
              onDeleteConversation={handleDeleteConversation}
              onBackToInbox={() => setViewMode("inbox")}
              onNewChat={() => handleNewChat(activeWorkspaceId)}
              onOpenCommandPalette={() => setCmdOpen(true)}
              onSendMessage={handleSendMessage}
              onSendToBackground={(promptText) =>
                handleLaunchBackgroundAgent(activeWorkspaceId, promptText, true)
              }
              onAddQueuedPrompt={handleAddQueuedPrompt}
              onEditQueued={handleEditQueuedMessage}
              onSendQueuedNow={handleSendQueuedImmediately}
              onRemoveQueued={handleRemoveQueuedMessage}
              onReorderQueued={handleReorderQueuedMessages}
              onResumeQueue={handleResumeQueuedMessages}
              onClearQueue={handleClearQueuedMessages}
              onStopStreaming={handleStopStreaming}
              onRetryLast={() => {
                const convKey = activeConversationId ?? activeDraftKey;
                const saved = convKey ? lastPromptByConvRef.current.get(convKey) : undefined;
                if (saved) {
                  void handleSendMessage(saved.text, saved.attachments);
                  return;
                }
                for (let i = messages.length - 1; i >= 0; i--) {
                  const m = messages[i];
                  if (m.role === "user" && m.content?.trim()) {
                    void handleSendMessage(m.content);
                    return;
                  }
                }
              }}
              onSwitchModelAndContinue={() => {
                setSelectedModel("smartest");
                setChatError(null);
                const lastMsg = messages[messages.length - 1];
                const hasPartialCheckpoint =
                  lastMsg?.role === "assistant" &&
                  /_Partial progress saved\b/i.test(lastMsg.content || "");
                if (hasPartialCheckpoint) {
                  void handleSendMessage(
                    "Lanjutkan dari progres terakhir tanpa mengulang langkah yang sudah selesai.",
                    [],
                    { modelPresetOverride: "smartest" }
                  );
                } else {
                  const convKey = activeConversationId ?? activeDraftKey;
                  const saved = convKey ? lastPromptByConvRef.current.get(convKey) : undefined;
                  if (saved) {
                    void handleSendMessage(saved.text, saved.attachments, {
                      modelPresetOverride: "smartest",
                    });
                  } else {
                    for (let i = messages.length - 1; i >= 0; i--) {
                      const m = messages[i];
                      if (m.role === "user" && m.content?.trim()) {
                        void handleSendMessage(m.content, [], {
                          modelPresetOverride: "smartest",
                        });
                        break;
                      }
                    }
                  }
                }
              }}
              onProposalAction={handleProposalAction}
              onInspectProposal={(proposal) => {
                setActiveProposalId(proposal.id);
                setShowEditor(true);
                setRightTab("diff");
              }}
              onCommandAction={handleCommandAction}
              externalDraftInsert={externalDraftInsert}
              activeQuestion={activeQuestion}
              onAnswerQuestion={(answerText) => {
                setActiveQuestion(null);
                void handleSendMessage(answerText);
              }}
              onDismissQuestion={() => setActiveQuestion(null)}
              activeUiReferenceId={
                showEditor && rightTab === "preview"
                  ? activeUiReference?.id ?? null
                  : null
              }
              activeGoalState={activeGoalState}
              onChangeGoalState={setGoalStateForConv}
              onOpenUiReference={(item) => {
                setActiveUiReference(item);
                setShowEditor(true);
                setRightTab("preview");
              }}
              onOpenFileLink={handleOpenFileLink}
            />
          )}
        </div>
      ) : (
        <div className="bitter-surface-card flex h-full flex-col items-center justify-center gap-3 overflow-hidden bg-background p-6 text-center">
          <p className="text-sm text-muted-foreground">No workspaces yet</p>
          <Button size="sm" onClick={() => handleCreateWorkspace("Default")}>
            Create workspace
          </Button>
        </div>
      )}
    </>
  );
}
