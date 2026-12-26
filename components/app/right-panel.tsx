"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { motion } from "motion/react";
import type { EditorSelectionContext } from "@/components/app/monaco-panel";
import { DocsPanel } from "@/components/app/docs-panel";
import { useManagedDocs } from "@/components/app/docs/use-managed-docs";
import { OverviewPanel } from "@/components/app/overview-panel";
import { UiReferencePreviewPanel } from "@/components/app/ui-reference-preview";
import { RightPanelHeader } from "@/components/app/right-panel/tab-bar";
import type {
  DocsSubTab,
  PendingProposalItem,
  RightPanelProps,
  RightTab,
} from "@/components/app/right-panel/types";
import { Skeleton } from "@/components/ui/skeleton";
import type { WorkspaceFileData } from "@/lib/types";

const TerminalPanel = dynamic(
  () => import("@/components/app/terminal-panel").then((mod) => mod.TerminalPanel),
  { ssr: false, loading: () => <Skeleton className="h-full w-full rounded-none" /> }
);

const RightPanelFilesBar = dynamic(
  () => import("@/components/app/right-panel/files-tab").then((mod) => mod.RightPanelFilesBar),
  { ssr: false, loading: () => <div className="h-9 shrink-0 border-b border-border/50 bg-secondary/20" /> }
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

function persistDraftToCache(
  draftKey: string | null,
  originalContent: string | undefined,
  nextVal: string
) {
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
  pendingCount: number;
  showTree: boolean;
  onShowTree: () => void;
  onHideTree: () => void;
  draftContent: string;
  onDraftChange: (nextVal: string) => void;
  onSave: () => Promise<void>;
  aiAutocompleteEnabled: boolean;
  onSelectionContextChange: (ctx: EditorSelectionContext | null) => void;
  docs: ReturnType<typeof useManagedDocs>;
  docsSubTab: DocsSubTab;
  onDocsSubTabChange: (tab: DocsSubTab) => void;
  activeDocId: string | null;
  onSelectDoc: (docId: string | null) => void;
  onOpenDocs: (options?: { subTab?: DocsSubTab; docId?: string | null }) => void;
}) {
  const { props, selectedFile, activeProposal, docs } = params;
  const allRefs = props.allUiReferences ?? [];
  const hasUiPreview = Boolean(props.activeUiReference) || allRefs.length > 0;
  const uiPreviewCount = props.activeUiReference?.options.length || allRefs[0]?.options.length || 0;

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
          conversationId={props.conversationId}
          pendingProposalsCount={params.pendingCount}
          runningTerminal={props.runningCommand}
          hasUiPreview={hasUiPreview}
          uiPreviewCount={uiPreviewCount}
          docsSnapshot={docs.snapshot}
          liveContextStats={props.liveContextStats ?? null}
          liveIntelligenceEvents={props.liveIntelligenceEvents ?? []}
          onSelectModifiedFile={props.onSelectOverviewFile}
          onQuickPrompt={props.onQuickPrompt}
          onOpenFiles={() => props.onTabChange("files")}
          onOpenDiff={() => props.onTabChange("diff")}
          onOpenTerminal={() => props.onTabChange("terminal")}
          onOpenPreview={() => props.onTabChange("preview")}
          onOpenDocs={params.onOpenDocs}
          onStopStreaming={props.onStopStreaming}
          onInsertPrompt={props.onInsertPrompt}
        />
      );
    case "files":
      return (
        <RightPanelFilesTab
          showTree={params.showTree}
          onShowTree={params.onShowTree}
          onHideTree={params.onHideTree}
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
          localCwd={props.terminalMode === "local" ? props.localCwd : null}
          conversationId={props.conversationId}
          onRefreshFiles={props.onRefreshFiles}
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
    case "docs":
    case "scratchpad":
      return (
        <DocsPanel
          snapshot={docs.snapshot}
          loading={docs.loading}
          saving={docs.saving}
          subTab={params.docsSubTab}
          onSubTabChange={params.onDocsSubTabChange}
          activeDocId={params.activeDocId}
          onSelectDoc={params.onSelectDoc}
          onSaveDoc={docs.saveDoc}
          onToggleTask={docs.toggleTask}
          onCreateProjectBitterMd={docs.createProjectBitterMd}
          workspaceKey={props.localCwd || props.workspaceId || "cloud-workspace"}
          workspaceId={props.workspaceId}
          localCwd={props.localCwd}
          isDesktop={props.isDesktop}
          onSendCellToChat={props.onAskAiSelection}
        />
      );
  }
}

export const RightPanel = React.memo(function RightPanel(props: RightPanelProps) {
  const {
    activeTab,
    onTabChange,
    onClose,
    files,
    selectedFilePath,
    onSaveFile,
    proposals,
    activeProposalId,
  } = props;
  const selectedFile = files.find((f) => f.path === selectedFilePath) ?? files[0] ?? null;
  const selectedFileContent = selectedFile?.content ?? "";
  const draftKey = selectedFile ? `${props.workspaceId || "default"}::${selectedFile.path}` : null;
  const [draftContent, setDraftContent] = React.useState(() =>
    getInitialDraft(draftKey, selectedFileContent)
  );
  const draftContentRef = React.useRef(draftContent);
  draftContentRef.current = draftContent;
  const [showTree, setShowTree] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [aiAutocompleteEnabled, setAiAutocompleteEnabled] = React.useState(true);
  const [editorSelection, setEditorSelection] = React.useState<EditorSelectionContext | null>(null);
  const [docsSubTab, setDocsSubTab] = React.useState<DocsSubTab>("session");
  const [activeDocId, setActiveDocId] = React.useState<string | null>(null);

  // Route legacy "scratchpad" tab opens cleanly to Docs -> Scratchpad
  React.useEffect(() => {
    if (activeTab === "scratchpad") {
      setDocsSubTab("scratchpad");
      setActiveDocId(null);
    }
  }, [activeTab]);

  // Reset selected doc when switching conversations
  React.useEffect(() => {
    setActiveDocId(null);
  }, [props.conversationId]);

  const docsRefreshSignal = `${props.overviewActivity?.status ?? ""}:${props.overviewActivity?.stepsCompleted ?? 0}:${props.overviewModifiedFiles?.length ?? 0}`;
  const docs = useManagedDocs({
    conversationId: props.conversationId,
    localCwd: props.terminalMode === "local" ? props.localCwd : null,
    refreshSignal: docsRefreshSignal,
  });

  const handleOpenDocs = React.useCallback(
    (options?: { subTab?: DocsSubTab; docId?: string | null }) => {
      if (options?.subTab) setDocsSubTab(options.subTab);
      setActiveDocId(options?.docId ?? null);
      onTabChange("docs");
      void docs.refreshDocs();
    },
    [onTabChange, docs]
  );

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
      if (keyAtSave && draftContentRef.current === contentAtSave) {
        unsavedFileDrafts.delete(keyAtSave);
      }
    } finally {
      setSaving(false);
    }
  };

  const subagents = props.overviewSubagents;
  const runningSubagentsCount = React.useMemo(
    () => (subagents ?? []).filter((a) => a.status === "running").length,
    [subagents]
  );

  const activeDocName = React.useMemo(() => {
    if (!activeDocId || (activeTab !== "docs" && activeTab !== "scratchpad")) return null;
    const all = [
      ...docs.snapshot.sessionDocs,
      ...docs.snapshot.projectDocs,
      ...docs.snapshot.globalDocs,
    ];
    return all.find((d) => d.id === activeDocId)?.name ?? null;
  }, [activeDocId, activeTab, docs.snapshot]);

  const handleHeaderBack = React.useCallback(() => {
    if ((activeTab === "docs" || activeTab === "scratchpad") && activeDocId) {
      setActiveDocId(null);
      return;
    }
    onTabChange("overview");
  }, [activeTab, activeDocId, onTabChange]);

  return (
    <div className="bitter-glass-shell relative flex h-full min-h-0 w-full flex-col overflow-hidden">
      <div aria-hidden="true" className="bitter-glass-ambient" />
      <div className="bitter-apple-glass relative z-10 flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden">
        <RightPanelHeader
          activeTab={activeTab}
          runningSubagentsCount={runningSubagentsCount}
          detailTitle={activeDocName}
          onBack={handleHeaderBack}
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
            draftContent={draftContent}
            localCwd={props.localCwd}
            isDesktop={props.isDesktop}
          />
        )}

        <motion.div
          key={`${activeTab}:${activeDocId ?? ""}`}
          initial={{ opacity: 0, x: activeTab === "overview" ? -8 : 10 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 34, mass: 0.8 }}
          style={{ willChange: "transform, opacity" }}
          className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <RightPanelTabContent
            props={props}
            selectedFile={selectedFile}
            activeProposal={activeProposal}
            pendingCount={pendingCount}
            showTree={showTree}
            onShowTree={() => setShowTree(true)}
            onHideTree={() => setShowTree(false)}
            draftContent={draftContent}
            onDraftChange={handleDraftChange}
            onSave={handleSave}
            aiAutocompleteEnabled={aiAutocompleteEnabled}
            onSelectionContextChange={setEditorSelection}
            docs={docs}
            docsSubTab={docsSubTab}
            onDocsSubTabChange={setDocsSubTab}
            activeDocId={activeDocId}
            onSelectDoc={setActiveDocId}
            onOpenDocs={handleOpenDocs}
          />
        </motion.div>
      </div>
    </div>
  );
});
