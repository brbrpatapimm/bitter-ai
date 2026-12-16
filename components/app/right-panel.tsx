"use client";

import * as React from "react";
import { motion } from "motion/react";
import { springs } from "@/lib/motion";
import {
  FileCode2,
  FilePlus2,
  FileText,
  FolderTree,
  GitCompare,
  MessageSquarePlus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Badge } from "@/components/ui/badge";
import {
  CodeEditorPane,
  DiffEditorPane,
  type EditorSelectionContext,
} from "@/components/app/monaco-panel";
import { TerminalPanel, type TerminalEntry } from "@/components/app/terminal-panel";
import { ScratchpadPanel } from "@/components/app/scratchpad-panel";
import {
  OverviewPanel,
  type LiveContextStats,
  type LiveIntelligenceEvent,
  type OverviewModifiedFile,
  type OverviewSubagentItem,
  type OverviewUploadItem,
} from "@/components/app/overview-panel";
import { UiReferencePreviewPanel } from "@/components/app/ui-reference-preview";
import type {
  FileProposal,
  SkillUsedEntry,
  UiReferenceOption,
  UiReferenceShowcaseItem,
  WorkspaceFileData,
} from "@/lib/types";

export type RightTab = "overview" | "preview" | "files" | "diff" | "terminal" | "scratchpad";

export interface PendingProposalItem {
  messageId: string;
  proposal: FileProposal;
}

interface RightPanelProps {
  activeTab: RightTab;
  onTabChange: (tab: RightTab) => void;
  onClose?: () => void;
  files: WorkspaceFileData[];
  selectedFilePath: string | null;
  onSelectFile: (path: string) => void;
  onSaveFile: (path: string, content: string) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  proposals: PendingProposalItem[];
  activeProposalId: string | null;
  onSelectProposal: (proposalId: string) => void;
  onProposalAction: (
    messageId: string,
    proposalId: string,
    action: "apply" | "reject"
  ) => Promise<void>;
  terminalEntries: TerminalEntry[];
  onRunTerminalCommand: (command: string) => Promise<void>;
  onClearTerminal: () => void;
  runningCommand: boolean;
  isDesktop?: boolean;
  terminalMode?: "local" | "cloud";
  localCwd?: string;
  workspaceId?: string;
  onAskAiSelection?: (ctx: EditorSelectionContext) => void;
  onRefreshFiles?: () => void;
  overviewModifiedFiles?: OverviewModifiedFile[];
  overviewUploads?: OverviewUploadItem[];
  overviewSkillsUsed?: SkillUsedEntry[];
  overviewSubagents?: OverviewSubagentItem[];
  liveContextStats?: LiveContextStats | null;
  liveIntelligenceEvents?: LiveIntelligenceEvent[];
  onSelectOverviewFile?: (filePath: string) => void;
  onQuickPrompt?: (prompt: string) => void;
  onInsertPrompt?: (prompt: string) => void;
  activeUiReference?: UiReferenceShowcaseItem | null;
  allUiReferences?: UiReferenceShowcaseItem[];
  onSelectUiReference?: (item: UiReferenceShowcaseItem) => void;
  onPickUiReferenceOption?: (
    option: UiReferenceOption,
    index: number,
    showcaseTitle: string
  ) => void;
  onReviseUiReferenceOption?: (
    option: UiReferenceOption,
    index: number,
    showcaseTitle: string
  ) => void;
}

const MAX_UNSAVED_DRAFTS = 40;
const unsavedFileDrafts = new Map<string, string>();

export const RightPanel = React.memo(function RightPanel({
  activeTab,
  onTabChange,
  onClose,
  files,
  selectedFilePath,
  onSelectFile,
  onSaveFile,
  onDeleteFile,
  proposals,
  activeProposalId,
  onSelectProposal,
  onProposalAction,
  terminalEntries,
  onRunTerminalCommand,
  onClearTerminal,
  runningCommand,
  isDesktop,
  terminalMode,
  localCwd,
  workspaceId,
  onAskAiSelection,
  onRefreshFiles,
  overviewModifiedFiles = [],
  overviewUploads = [],
  overviewSkillsUsed = [],
  overviewSubagents = [],
  liveContextStats = null,
  liveIntelligenceEvents = [],
  onSelectOverviewFile,
  onQuickPrompt,
  onInsertPrompt,
  activeUiReference = null,
  allUiReferences = [],
  onSelectUiReference,
  onPickUiReferenceOption,
  onReviseUiReferenceOption,
}: RightPanelProps) {
  const selectedFile = files.find((f) => f.path === selectedFilePath) ?? files[0] ?? null;
  const draftKey = selectedFile ? `${workspaceId || "default"}::${selectedFile.path}` : null;
  const [draftContent, setDraftContent] = React.useState(() =>
    draftKey && unsavedFileDrafts.has(draftKey)
      ? (unsavedFileDrafts.get(draftKey) ?? selectedFile?.content ?? "")
      : (selectedFile?.content ?? "")
  );
  const draftContentRef = React.useRef(draftContent);
  draftContentRef.current = draftContent;
  const [newFilePath, setNewFilePath] = React.useState("");
  const [fileQuery, setFileQuery] = React.useState("");
  const [addingFile, setAddingFile] = React.useState(false);
  const [showTree, setShowTree] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [aiAutocompleteEnabled, setAiAutocompleteEnabled] = React.useState(true);
  const [editorSelection, setEditorSelection] = React.useState<EditorSelectionContext | null>(null);

  const handleDraftChange = React.useCallback(
    (nextVal: string) => {
      setDraftContent(nextVal);
      if (!draftKey || !selectedFile) return;
      if (nextVal === selectedFile.content) {
        unsavedFileDrafts.delete(draftKey);
      } else {
        if (!unsavedFileDrafts.has(draftKey) && unsavedFileDrafts.size >= MAX_UNSAVED_DRAFTS) {
          const oldestKey = unsavedFileDrafts.keys().next().value;
          if (oldestKey) unsavedFileDrafts.delete(oldestKey);
        }
        unsavedFileDrafts.set(draftKey, nextVal);
      }
    },
    [draftKey, selectedFile]
  );

  const selectedFileContent = selectedFile?.content ?? "";
  // Sync editor content on file switch, or on background content refresh ONLY when there is no unsaved dirty draft
  React.useEffect(() => {
    if (!draftKey) {
      setDraftContent("");
      setEditorSelection(null);
      return;
    }
    const savedDraft = unsavedFileDrafts.get(draftKey);
    if (savedDraft !== undefined) {
      setDraftContent(savedDraft);
    } else {
      setDraftContent(selectedFileContent);
    }
    setEditorSelection(null);
  }, [draftKey, selectedFileContent]);

  const isDirty = selectedFile ? draftContent !== selectedFile.content : false;

  const activeProposal =
    proposals.find((p) => p.proposal.id === activeProposalId) ?? proposals[0] ?? null;
  const pendingCount = proposals.filter((p) => p.proposal.status === "pending").length;

  const filteredFiles = React.useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, fileQuery]);

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.trim();
    if (!cleaned) return;
    await onSaveFile(cleaned, "");
    onSelectFile(cleaned);
    setNewFilePath("");
    setAddingFile(false);
  };

  const handleSave = async () => {
    if (!selectedFile || !isDirty || saving) return;
    setSaving(true);
    const contentAtSave = draftContentRef.current;
    const keyAtSave = draftKey;
    try {
      await onSaveFile(selectedFile.path, contentAtSave);
      // Only clear dirty draft if the user did not keep typing while the save was in flight
      if (keyAtSave && draftContentRef.current === contentAtSave) {
        unsavedFileDrafts.delete(keyAtSave);
      }
    } finally {
      setSaving(false);
    }
  };

  const runningSubagentsCount = React.useMemo(
    () => overviewSubagents.filter((a) => a.status === "running").length,
    [overviewSubagents]
  );

  const showPreviewTab =
    activeTab === "preview" || Boolean(activeUiReference) || allUiReferences.length > 0;

  const tabs: Array<{ id: RightTab; label: string; count?: number; live?: boolean }> = [
    {
      id: "overview",
      label: "Overview",
      count: runningSubagentsCount || overviewModifiedFiles.length || undefined,
      live: runningSubagentsCount > 0,
    },
    ...(showPreviewTab
      ? [
          {
            id: "preview" as RightTab,
            label: "Preview",
            count: activeUiReference?.options.length || allUiReferences[0]?.options.length || undefined,
          },
        ]
      : []),
    { id: "files", label: "Files" },
    { id: "diff", label: "Diff", count: pendingCount || undefined },
    { id: "terminal", label: "Terminal" },
    { id: "scratchpad", label: "Notes" },
  ];

  return (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden border-l border-border/60 bg-background">
      {/* Minimalist Scrollable Header Bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  "relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors duration-150 select-none",
                  isActive
                    ? "font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {isActive && (
                  <motion.span
                    layoutId="right-panel-tab-pill"
                    transition={springs.snappy}
                    className="absolute inset-0 rounded-md bg-secondary/90"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
                {tab.live && (
                  <span
                    className="relative z-10 size-1.5 animate-pulse rounded-full bg-foreground"
                    title={`${runningSubagentsCount} sub-agent(s) running`}
                  />
                )}
                {tab.count !== undefined && tab.count > 0 && (
                  <span className="relative z-10 rounded-full bg-background/80 px-1.5 py-px font-mono text-[10px] leading-tight tabular-nums text-foreground/80">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            title="Hide panel"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {/* Dedicated Minimal File Action Sub-bar (prevents header crowding on narrow widths) */}
      {activeTab === "files" && (
        <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-border/60 bg-secondary/20 px-2.5">
          <div className="flex min-w-0 items-center gap-1">
            <Button
              type="button"
              variant={showTree ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label="Toggle explorer"
              title="Toggle explorer"
              onClick={() => setShowTree((v) => !v)}
            >
              <FolderTree className="size-3.5" />
            </Button>
            {selectedFile && (
              <span
                className="truncate font-mono text-[11px] text-muted-foreground"
                title={selectedFile.path}
              >
                {selectedFile.path}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {editorSelection && onAskAiSelection && (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                title="Send selected code to Bitter AI Chat (Ctrl+L)"
                onClick={() => onAskAiSelection(editorSelection)}
              >
                <MessageSquarePlus className="size-3" />
                <span>Ask AI</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  L{editorSelection.startLine}
                  {editorSelection.endLine !== editorSelection.startLine
                    ? `-${editorSelection.endLine}`
                    : ""}
                </span>
              </Button>
            )}
            <Button
              type="button"
              variant={aiAutocompleteEnabled ? "secondary" : "ghost"}
              size="xs"
              title={
                aiAutocompleteEnabled
                  ? "AI Tab Autocomplete enabled — click to disable"
                  : "AI Tab Autocomplete disabled — click to enable"
              }
              onClick={() => setAiAutocompleteEnabled((v) => !v)}
              className="gap-1 px-2 text-[11px]"
            >
              <Sparkles className="size-3" />
              <span className="hidden xl:inline">Tab AI</span>
            </Button>
            {isDirty && (
              <Button
                type="button"
                size="xs"
                onClick={handleSave}
                disabled={saving}
              >
                <Save className="size-3" />
                <span>Save</span>
                <Kbd className="ml-0.5 hidden h-4 border-primary-foreground/20 bg-primary-foreground/15 px-1 text-[10px] text-primary-foreground shadow-none xl:inline-flex">
                  ⌘S
                </Kbd>
              </Button>
            )}
            {onRefreshFiles && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Refresh files"
                title="Refresh files"
                onClick={onRefreshFiles}
              >
                <RefreshCw className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Smooth Animated Tab Body */}
      <motion.div
        key={activeTab}
        initial={{ opacity: 0, y: 3 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {activeTab === "overview" && (
          <OverviewPanel
            modifiedFiles={overviewModifiedFiles}
            uploads={overviewUploads}
            skillsUsed={overviewSkillsUsed}
            subagents={overviewSubagents}
            localCwd={terminalMode === "local" ? localCwd : null}
            workspaceId={workspaceId}
            liveContextStats={liveContextStats}
            liveIntelligenceEvents={liveIntelligenceEvents}
            onSelectModifiedFile={onSelectOverviewFile}
            onQuickPrompt={onQuickPrompt}
            onOpenFiles={() => onTabChange("files")}
            onInsertPrompt={onInsertPrompt}
          />
        )}

        {activeTab === "files" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
            {showTree && (
              <div className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden border-b border-border/60 bg-sidebar/30 sm:w-44 sm:border-r sm:border-b-0">
                <div className="flex h-8 shrink-0 items-center justify-between px-2.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    Explorer
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="New file"
                    title="New file"
                    onClick={() => setAddingFile((v) => !v)}
                  >
                    <FilePlus2 className="size-3.5" />
                  </Button>
                </div>

                {addingFile && (
                  <form onSubmit={handleCreateFile} className="px-2 pb-2">
                    <Input
                      autoFocus
                      value={newFilePath}
                      onChange={(e) => setNewFilePath(e.target.value)}
                      placeholder="src/helper.ts"
                      className="h-7 font-mono text-xs"
                    />
                  </form>
                )}

                {files.length > 5 && !addingFile && (
                  <div className="px-2 pb-1.5">
                    <div className="relative">
                      <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground/70" />
                      <input
                        type="text"
                        value={fileQuery}
                        onChange={(e) => setFileQuery(e.target.value)}
                        placeholder="Filter files…"
                        className="h-7 w-full rounded-md border border-border/70 bg-background/70 pr-2 pl-6 text-[11px] text-foreground placeholder:text-muted-foreground/70 focus:border-ring focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                <div className="max-h-36 flex-1 overflow-x-hidden overflow-y-auto px-1.5 pb-2 sm:max-h-none">
                  <div className="space-y-0.5">
                    {filteredFiles.map((file) => {
                      const active = selectedFile?.path === file.path;
                      return (
                        <div
                          key={file.id}
                          className={cn(
                            "group flex h-7 min-w-0 items-center justify-between gap-1 rounded-md px-2 text-xs transition-colors duration-150",
                            active
                              ? "bg-secondary font-medium text-foreground"
                              : "text-text-secondary hover:bg-secondary/50 hover:text-foreground"
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectFile(file.path)}
                            title={file.path}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            <FileText className="size-3 shrink-0 stroke-[1.6] text-muted-foreground" />
                            <span className="truncate font-mono text-[11px]">
                              {file.path}
                            </span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${file.path}`}
                            onClick={() => onDeleteFile(file.path)}
                            className="hidden shrink-0 p-0.5 text-muted-foreground hover:text-destructive group-hover:inline-flex"
                          >
                            <Trash2 className="size-3 stroke-[1.5]" />
                          </button>
                        </div>
                      );
                    })}
                    {filteredFiles.length === 0 && (
                      <div className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                        No matching files
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="min-h-[240px] min-w-0 flex-1 overflow-hidden">
              {selectedFile ? (
                <CodeEditorPane
                  path={selectedFile.path}
                  value={draftContent}
                  onChange={handleDraftChange}
                  onSave={handleSave}
                  aiAutocompleteEnabled={aiAutocompleteEnabled}
                  onSelectionContextChange={setEditorSelection}
                  onAskAiSelection={onAskAiSelection}
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
                  <FileCode2 className="size-6 text-muted-foreground/50" />
                  <div className="text-xs text-muted-foreground">
                    Select a file or create a new one
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setShowTree(true);
                      setAddingFile(true);
                    }}
                  >
                    <FilePlus2 className="size-3.5" />
                    <span>New file</span>
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === "diff" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {proposals.length === 0 || !activeProposal ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
                <GitCompare className="size-6 text-muted-foreground/50" />
                <div className="text-xs text-muted-foreground">
                  No pending diffs in this session
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => onTabChange("overview")}
                >
                  Back to Overview
                </Button>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                    {proposals.map((item) => {
                      const selected = item.proposal.id === activeProposal.proposal.id;
                      return (
                        <button
                          key={item.proposal.id}
                          type="button"
                          onClick={() => onSelectProposal(item.proposal.id)}
                          className={cn(
                            "shrink-0 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors duration-150",
                            selected
                              ? "border-foreground/20 bg-secondary text-foreground"
                              : "border-border/70 text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {item.proposal.path}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {activeProposal.proposal.status === "pending" ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() =>
                            onProposalAction(
                              activeProposal.messageId,
                              activeProposal.proposal.id,
                              "reject"
                            )
                          }
                        >
                          Reject
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          onClick={() =>
                            onProposalAction(
                              activeProposal.messageId,
                              activeProposal.proposal.id,
                              "apply"
                            )
                          }
                        >
                          Apply
                        </Button>
                      </>
                    ) : (
                      <Badge variant="outline" className="capitalize">
                        {activeProposal.proposal.status === "applied"
                          ? "Applied"
                          : "Rejected"}
                      </Badge>
                    )}
                  </div>
                </div>

                <div className="min-h-0 flex-1">
                  <DiffEditorPane
                    path={activeProposal.proposal.path}
                    original={activeProposal.proposal.originalContent}
                    modified={activeProposal.proposal.proposedContent}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === "terminal" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <TerminalPanel
              entries={terminalEntries}
              onRunCommand={onRunTerminalCommand}
              onClear={onClearTerminal}
              running={runningCommand}
              isDesktop={isDesktop}
              terminalMode={terminalMode}
              localCwd={localCwd}
            />
          </div>
        )}

        {activeTab === "preview" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <UiReferencePreviewPanel
              item={activeUiReference ?? allUiReferences[allUiReferences.length - 1] ?? null}
              allItems={allUiReferences}
              onSelectItem={onSelectUiReference}
              onPickOption={onPickUiReferenceOption}
              onReviseOption={onReviseUiReferenceOption}
            />
          </div>
        )}

        {activeTab === "scratchpad" && (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ScratchpadPanel
              workspaceKey={localCwd || workspaceId || "cloud-workspace"}
              workspaceId={workspaceId}
              localCwd={localCwd}
              isDesktop={isDesktop}
              onSendCellToChat={onAskAiSelection}
            />
          </div>
        )}
      </motion.div>
    </div>
  );
});
