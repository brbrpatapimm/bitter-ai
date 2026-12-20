"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { motion } from "motion/react";
import type { EditorSelectionContext } from "@/components/app/monaco-panel";
import { ScratchpadPanel } from "@/components/app/scratchpad-panel";
import { OverviewPanel } from "@/components/app/overview-panel";
import { UiReferencePreviewPanel } from "@/components/app/ui-reference-preview";
import { buildRightPanelTabs, RightPanelTabBar } from "@/components/app/right-panel/tab-bar";
import type { PendingProposalItem, RightPanelProps, RightTab } from "@/components/app/right-panel/types";
import { Skeleton } from "@/components/ui/skeleton";
import type { WorkspaceFileData } from "@/lib/types";

const TerminalPanel = dynamic(
  () => import("@/components/app/terminal-panel").then((mod) => mod.TerminalPanel),
  { ssr: false, loading: () => <Skeleton className="h-full w-full rounded-none" /> }
);

const RightPanelFilesBar = dynamic(
  () => import("@/components/app/right-panel/files-tab").then((mod) => mod.RightPanelFilesBar),
  { ssr: false, loading: () => <div className="h-9 shrink-0 border-b border-border/60 bg-secondary/20" /> }
);

const RightPanelFilesTab = dynamic(
  () => import("@/components/app/right-panel/files-tab").then((mod) => mod.RightPanelFilesTab),
  { ssr: false, loading: () => <Skeleton className="h-full w-full rounded-none" /> }
);

const RightPanelDiffTab = dynamic(
  () => import("@/components/app/right-panel/diff-tab").then((mod) => mod.RightPanelDiffTab),
  { ssr: false, loading: () => <Skeleton className="h-full w-full rounded-none" /> }
);

export type { PendingProposalItem, RightTab };

const MAX_UNSAVED_DRAFTS = 40;
const unsavedFileDrafts = new Map<string, string>();

function persistDraftToCache(draftKey: string | null, originalContent: string | undefined, nextVal: string) {
  if (!draftKey || originalContent === undefined) return;
  if (nextVal === originalContent) {
    unsavedFileDrafts.delete(draftKey);
    return;
  }
  if (!unsavedFileDrafts.has(draftKey) && unsavedFileDrafts.size >= MAX_UNSAVED_DRAFTS) {
    const oldestKey = unsavedFileDrafts.keys().next().value;
    if (oldestKey) unsavedFileDrafts.delete(oldestKey);
  }
  unsavedFileDrafts.set(draftKey, nextVal);
}

function getInitialDraft(draftKey: string | null, fallbackContent: string): string {
  if (draftKey && unsavedFileDrafts.has(draftKey)) {
    return unsavedFileDrafts.get(draftKey) ?? fallbackContent;
  }
  return fallbackContent;
}

function RightPanelTabContent(params: {
  props: RightPanelProps;
  selectedFile: WorkspaceFileData | null;
  activeProposal: PendingProposalItem | null;
  showTree: boolean;
  onShowTree: () => void;
  draftContent: string;
  onDraftChange: (nextVal: string) => void;
  onSave: () => Promise<void>;
  aiAutocompleteEnabled: boolean;
  onSelectionContextChange: (ctx: EditorSelectionContext | null) => void;
}) {
  const { props, selectedFile, activeProposal } = params;
  const allRefs = props.allUiReferences ?? [];
  switch (props.activeTab) {
    case "overview":
      return (
        <OverviewPanel
          modifiedFiles={props.overviewModifiedFiles ?? []}
          uploads={props.overviewUploads ?? []}
          skillsUsed={props.overviewSkillsUsed ?? []}
          subagents={props.overviewSubagents ?? []}
          activity={props.overviewActivity ?? null}
          localCwd={props.terminalMode === "local" ? props.localCwd : null}
          workspaceId={props.workspaceId}
          liveContextStats={props.liveContextStats ?? null}
          liveIntelligenceEvents={props.liveIntelligenceEvents ?? []}
          onSelectModifiedFile={props.onSelectOverviewFile}
          onQuickPrompt={props.onQuickPrompt}
          onOpenFiles={() => props.onTabChange("files")}
          onOpenDiff={() => props.onTabChange("diff")}
          onStopStreaming={props.onStopStreaming}
          onInsertPrompt={props.onInsertPrompt}
        />
      );
    case "files":
      return (
        <RightPanelFilesTab
          showTree={params.showTree}
          onShowTree={params.onShowTree}
          files={props.files}
          selectedFile={selectedFile}
          draftContent={params.draftContent}
          onDraftChange={params.onDraftChange}
          onSelectFile={props.onSelectFile}
          onSaveFile={props.onSaveFile}
          onDeleteFile={props.onDeleteFile}
          onSave={params.onSave}
          aiAutocompleteEnabled={params.aiAutocompleteEnabled}
          onSelectionContextChange={params.onSelectionContextChange}
          onAskAiSelection={props.onAskAiSelection}
        />
      );
    case "diff":
      return (
        <RightPanelDiffTab
          proposals={props.proposals}
          activeProposal={activeProposal}
          onSelectProposal={props.onSelectProposal}
          onProposalAction={props.onProposalAction}
          onBackToOverview={() => props.onTabChange("overview")}
        />
      );
    case "terminal":
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TerminalPanel
            entries={props.terminalEntries}
            onRunCommand={props.onRunTerminalCommand}
            onClear={props.onClearTerminal}
            running={props.runningCommand}
            isDesktop={props.isDesktop}
            terminalMode={props.terminalMode}
            localCwd={props.localCwd}
          />
        </div>
      );
    case "preview":
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <UiReferencePreviewPanel
            item={props.activeUiReference ?? allRefs[allRefs.length - 1] ?? null}
            allItems={allRefs}
            onSelectItem={props.onSelectUiReference}
            onPickOption={props.onPickUiReferenceOption}
            onReviseOption={props.onReviseUiReferenceOption}
          />
        </div>
      );
    case "scratchpad":
      return (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ScratchpadPanel
            workspaceKey={props.localCwd || props.workspaceId || "cloud-workspace"}
            workspaceId={props.workspaceId}
            localCwd={props.localCwd}
            isDesktop={props.isDesktop}
            onSendCellToChat={props.onAskAiSelection}
          />
        </div>
      );
  }
}

export const RightPanel = React.memo(function RightPanel(props: RightPanelProps) {
  const { activeTab, onTabChange, onClose, files, selectedFilePath, onSaveFile, proposals, activeProposalId } = props;
  const selectedFile = files.find((f) => f.path === selectedFilePath) ?? files[0] ?? null;
  const selectedFileContent = selectedFile?.content ?? "";
  const draftKey = selectedFile ? `${props.workspaceId || "default"}::${selectedFile.path}` : null;
  const [draftContent, setDraftContent] = React.useState(() => getInitialDraft(draftKey, selectedFileContent));
  const draftContentRef = React.useRef(draftContent);
  draftContentRef.current = draftContent;
  const [showTree, setShowTree] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [aiAutocompleteEnabled, setAiAutocompleteEnabled] = React.useState(true);
  const [editorSelection, setEditorSelection] = React.useState<EditorSelectionContext | null>(null);

  const handleDraftChange = React.useCallback(
    (nextVal: string) => {
      setDraftContent(nextVal);
      persistDraftToCache(draftKey, selectedFile?.content, nextVal);
    },
    [draftKey, selectedFile?.content]
  );

  React.useEffect(() => {
    setDraftContent(draftKey ? getInitialDraft(draftKey, selectedFileContent) : "");
    setEditorSelection(null);
  }, [draftKey, selectedFileContent]);

  const isDirty = Boolean(selectedFile) && draftContent !== selectedFileContent;
  const activeProposal = proposals.find((p) => p.proposal.id === activeProposalId) ?? proposals[0] ?? null;
  const pendingCount = proposals.filter((p) => p.proposal.status === "pending").length;

  const handleSave = async () => {
    if (!selectedFile || !isDirty || saving) return;
    setSaving(true);
    const contentAtSave = draftContentRef.current;
    const keyAtSave = draftKey;
    try {
      await onSaveFile(selectedFile.path, contentAtSave);
      if (keyAtSave && draftContentRef.current === contentAtSave) unsavedFileDrafts.delete(keyAtSave);
    } finally {
      setSaving(false);
    }
  };

  const subagents = props.overviewSubagents;
  const runningSubagentsCount = React.useMemo(
    () => (subagents ?? []).filter((a) => a.status === "running").length,
    [subagents]
  );

  const tabs = buildRightPanelTabs({
    activeTab,
    runningSubagentsCount,
    overviewModifiedCount: props.overviewModifiedFiles?.length ?? 0,
    pendingCount,
    activeUiReference: props.activeUiReference ?? null,
    allUiReferences: props.allUiReferences ?? [],
  });

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-border/60 bg-background">
      <RightPanelTabBar
        tabs={tabs}
        activeTab={activeTab}
        runningSubagentsCount={runningSubagentsCount}
        onTabChange={onTabChange}
        onClose={onClose}
      />

      {activeTab === "files" && (
        <RightPanelFilesBar
          showTree={showTree}
          onToggleTree={() => setShowTree((v) => !v)}
          selectedFile={selectedFile}
          editorSelection={editorSelection}
          onAskAiSelection={props.onAskAiSelection}
          aiAutocompleteEnabled={aiAutocompleteEnabled}
          onToggleAutocomplete={() => setAiAutocompleteEnabled((v) => !v)}
          isDirty={isDirty}
          saving={saving}
          onSave={handleSave}
          onRefreshFiles={props.onRefreshFiles}
        />
      )}

      <motion.div
        key={activeTab}
        initial={{ opacity: 0, y: 3 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <RightPanelTabContent
          props={props}
          selectedFile={selectedFile}
          activeProposal={activeProposal}
          showTree={showTree}
          onShowTree={() => setShowTree(true)}
          draftContent={draftContent}
          onDraftChange={handleDraftChange}
          onSave={handleSave}
          aiAutocompleteEnabled={aiAutocompleteEnabled}
          onSelectionContextChange={setEditorSelection}
        />
      </motion.div>
    </div>
  );
});
