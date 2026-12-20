import type { ComponentProps } from "react";
import * as React from "react";
import { motion } from "motion/react";
import { springs } from "@/lib/motion";
import { RightPanel } from "@/components/app/right-panel";
import type { ShellViewMode } from "./shell-types";

import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useShellPanels } from "./use-shell-panels";
import type { useChatStreamState } from "./use-chat-stream-state";
import type { useTerminalActions } from "./use-terminal-actions";
import type { useWorkspaceFileActions } from "./use-workspace-file-actions";
import type { useShellOverview } from "./use-shell-overview";
import type { SendChatMessage } from "./shell-types";

interface ShellEditorPaneProps {
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "terminalMode" | "localCwd">;
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspaceId" | "files" | "selectedFilePath" | "setSelectedFilePath" | "loadWorkspaceFiles">;
  presentation: Pick<ReturnType<typeof useShellPanels>, "setShowEditor" | "rightTab" | "setRightTab" | "activeUiReference" | "setActiveUiReference" | "activeProposalId" | "setActiveProposalId" | "setExternalDraftInsert">;
  stream: Pick<ReturnType<typeof useChatStreamState>, "liveContextStats" | "liveIntelligenceEvents">;
  terminal: Pick<ReturnType<typeof useTerminalActions>, "terminalEntries" | "runningCommand" | "handleRunTerminalCommand" | "handleClearTerminal">;
  fileActions: Pick<ReturnType<typeof useWorkspaceFileActions>, "handleSaveFile" | "handleDeleteFile" | "handleProposalAction">;
  overview: Pick<ReturnType<typeof useShellOverview>, "proposals" | "sessionOverview" | "activity" | "allUiReferences">;
  onStopStreaming?: () => void;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
  handleSendMessage: SendChatMessage;
  handleAskAiSelection: ComponentProps<typeof RightPanel>["onAskAiSelection"];
}

export function ShellEditorPane({
  desktop,
  workspace,
  presentation,
  stream,
  terminal,
  fileActions,
  overview,
  onStopStreaming,
  setViewMode,
  handleSendMessage,
  handleAskAiSelection,
}: ShellEditorPaneProps) {
  const { isDesktop, terminalMode, localCwd } = desktop;
  const { activeWorkspaceId, files, selectedFilePath, setSelectedFilePath, loadWorkspaceFiles } = workspace;
  const { setShowEditor, rightTab, setRightTab, activeUiReference, setActiveUiReference, activeProposalId, setActiveProposalId, setExternalDraftInsert } = presentation;
  const { liveContextStats, liveIntelligenceEvents } = stream;
  const { terminalEntries, runningCommand, handleRunTerminalCommand, handleClearTerminal } = terminal;
  const { handleSaveFile, handleDeleteFile, handleProposalAction } = fileActions;
  const { proposals, sessionOverview, activity, allUiReferences } = overview;

  return (
    <motion.div
      initial={{ opacity: 0, x: 14 }}
      animate={{ opacity: 1, x: 0 }}
      transition={springs.smooth}
      className="h-full min-h-0"
    >
      <RightPanel
        activeTab={rightTab}
        onTabChange={setRightTab}
        onClose={() => setShowEditor(false)}
        files={files}
        selectedFilePath={selectedFilePath}
        onSelectFile={setSelectedFilePath}
        onSaveFile={handleSaveFile}
        onDeleteFile={handleDeleteFile}
        proposals={proposals}
        activeProposalId={activeProposalId}
        onSelectProposal={setActiveProposalId}
        onProposalAction={handleProposalAction}
        terminalEntries={terminalEntries}
        onRunTerminalCommand={handleRunTerminalCommand}
        onClearTerminal={handleClearTerminal}
        runningCommand={runningCommand}
        isDesktop={isDesktop}
        terminalMode={terminalMode}
        localCwd={localCwd}
        workspaceId={activeWorkspaceId}
        onAskAiSelection={handleAskAiSelection}
        onRefreshFiles={() => {
          void loadWorkspaceFiles(activeWorkspaceId);
        }}
        overviewModifiedFiles={sessionOverview.modifiedFiles}
        overviewUploads={sessionOverview.uploads}
        overviewSkillsUsed={sessionOverview.skillsUsed}
        overviewSubagents={sessionOverview.subagents}
        overviewActivity={activity}
        liveContextStats={liveContextStats}
        liveIntelligenceEvents={liveIntelligenceEvents}
        onStopStreaming={onStopStreaming}
        onQuickPrompt={(promptText) => {
          setViewMode("chat");
          void handleSendMessage(promptText);
        }}
        onInsertPrompt={(draft) => {
          setViewMode("chat");
          setExternalDraftInsert({ id: Date.now(), text: draft });
        }}
        activeUiReference={activeUiReference}
        allUiReferences={allUiReferences}
        onSelectUiReference={(nextItem) => setActiveUiReference(nextItem)}
        onPickUiReferenceOption={(opt, idx, showcaseTitle) => {
          const num = String(idx + 1).padStart(2, "0");
          setViewMode("chat");
          void handleSendMessage(
            `Saya pilih referensi ${num} · ${opt.title} (${showcaseTitle}). Langsung lanjut terapkan.`
          );
        }}
        onReviseUiReferenceOption={(opt, idx, showcaseTitle) => {
          const num = String(idx + 1).padStart(2, "0");
          setViewMode("chat");
          setExternalDraftInsert({
            id: Date.now(),
            text: `> UI Reference ${num} · ${opt.title} (${showcaseTitle})\n\n`,
          });
        }}
        onSelectOverviewFile={(filePath) => {
          const matchedProp = proposals.find(
            (p) => p.proposal.path === filePath
          );
          if (matchedProp) {
            setActiveProposalId(matchedProp.proposal.id);
            setRightTab("diff");
          } else {
            setSelectedFilePath(filePath);
            setRightTab("files");
          }
        }}
      />
    </motion.div>
  );
}
