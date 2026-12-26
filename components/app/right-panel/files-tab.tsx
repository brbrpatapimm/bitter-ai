"use client";

import * as React from "react";
import {
  Download,
  FileCode2,
  FilePlus2,
  FileText,
  FolderOpen,
  FolderTree,
  MessageSquarePlus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { triggerTextDownload, triggerUrlDownload } from "@/lib/client-download";
import { invokeTauri, isTauriDesktop } from "@/lib/tauri";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { CodeEditorPane, type EditorSelectionContext } from "@/components/app/monaco-panel";
import { useKeybindLabels } from "@/lib/use-keybinds";
import type { WorkspaceFileData } from "@/lib/types";

const WIDE_SPLIT_MIN_PX = 620;

function splitFilePath(filePath: string): { name: string; dir: string } {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx === -1) return { name: normalized, dir: "" };
  return { name: normalized.slice(idx + 1), dir: normalized.slice(0, idx) };
}

interface RightPanelFilesBarProps {
  showTree: boolean;
  onToggleTree: () => void;
  selectedFile: WorkspaceFileData | null;
  editorSelection: EditorSelectionContext | null;
  onAskAiSelection?: (ctx: EditorSelectionContext) => void;
  aiAutocompleteEnabled: boolean;
  onToggleAutocomplete: () => void;
  isDirty: boolean;
  saving: boolean;
  onSave: () => void;
  onRefreshFiles?: () => void;
  draftContent?: string;
  localCwd?: string | null;
  isDesktop?: boolean;
}

export function RightPanelFilesBar({
  showTree,
  onToggleTree,
  selectedFile,
  editorSelection,
  onAskAiSelection,
  aiAutocompleteEnabled,
  onToggleAutocomplete,
  isDirty,
  saving,
  onSave,
  onRefreshFiles,
  draftContent,
  localCwd,
  isDesktop,
}: RightPanelFilesBarProps) {
  const { saveLabel, getLabel } = useKeybindLabels();
  const focusLabel = getLabel("focusInput");
  const fileLabel = selectedFile ? splitFilePath(selectedFile.path).name : null;

  const handleDownloadFile = () => {
    if (!selectedFile) return;
    const name = splitFilePath(selectedFile.path).name || "file.txt";
    const text = typeof draftContent === "string" ? draftContent : selectedFile.content;
    if (!isDirty && isDesktop && localCwd) {
      const qs = new URLSearchParams({
        file: selectedFile.storage_path || selectedFile.path,
        cwd: localCwd,
        download: "1",
      });
      triggerUrlDownload(`/api/local/files?${qs.toString()}`, name);
      return;
    }
    const mime = name.endsWith(".md") ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8";
    triggerTextDownload(name, text, mime);
  };

  const handleRevealFile = async () => {
    if (!selectedFile || !isTauriDesktop()) return;
    const target = selectedFile.storage_path || selectedFile.path;
    try {
      await invokeTauri("open_in_explorer", { path: target });
    } catch {
      toast.error(`Could not reveal file: ${splitFilePath(target).name}`);
    }
  };

  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-foreground/[0.06] px-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <button
          type="button"
          aria-label="Toggle explorer"
          title={showTree ? "Hide file list" : "Browse files"}
          onClick={onToggleTree}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs transition-colors focus-visible:outline-none",
            showTree
              ? "bg-foreground/[0.08] font-medium text-foreground"
              : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
          )}
        >
          <FolderTree className="size-3.5" />
          <span>Explorer</span>
        </button>

        {fileLabel && (
          <span
            className="truncate font-mono text-xs text-muted-foreground"
            title={selectedFile?.path}
          >
            {fileLabel}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {editorSelection && onAskAiSelection && (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            title={
              focusLabel
                ? `Send selected code to Bitter AI Chat (${focusLabel})`
                : "Send selected code to Bitter AI Chat"
            }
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
        <button
          type="button"
          title={
            aiAutocompleteEnabled
              ? "AI Tab Autocomplete enabled — click to disable"
              : "AI Tab Autocomplete disabled — click to enable"
          }
          onClick={onToggleAutocomplete}
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] transition-colors focus-visible:outline-none",
            aiAutocompleteEnabled
              ? "bg-foreground/[0.07] text-foreground"
              : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
          )}
        >
          <Sparkles className="size-3" />
          <span className="hidden sm:inline">Tab AI</span>
        </button>
        {isDirty && (
          <Button type="button" size="xs" onClick={onSave} disabled={saving}>
            <Save className="size-3" />
            <span>Save</span>
            <Kbd className="ml-0.5 hidden h-4 border-primary-foreground/20 bg-primary-foreground/15 px-1 text-[10px] text-primary-foreground shadow-none xl:inline-flex">
              {saveLabel}
            </Kbd>
          </Button>
        )}
        {selectedFile && (
          <button
            type="button"
            aria-label="Download file"
            title={`Download ${fileLabel || "file"}`}
            onClick={handleDownloadFile}
            className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
          >
            <Download className="size-3.5" />
          </button>
        )}
        {selectedFile && isDesktop && (
          <button
            type="button"
            aria-label="Open in folder"
            title="Reveal in File Explorer"
            onClick={() => void handleRevealFile()}
            className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
          >
            <FolderOpen className="size-3.5" />
          </button>
        )}
        {onRefreshFiles && (
          <button
            type="button"
            aria-label="Refresh files"
            title="Refresh files"
            onClick={onRefreshFiles}
            className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
          >
            <RefreshCw className="size-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

interface RightPanelFilesTabProps {
  showTree: boolean;
  onShowTree: () => void;
  onHideTree?: () => void;
  files: WorkspaceFileData[];
  selectedFile: WorkspaceFileData | null;
  draftContent: string;
  onDraftChange: (nextVal: string) => void;
  onSelectFile: (path: string) => void;
  onSaveFile: (path: string, content: string) => Promise<void>;
  onDeleteFile: (path: string) => Promise<void>;
  onSave: () => void;
  aiAutocompleteEnabled: boolean;
  onSelectionContextChange: (ctx: EditorSelectionContext | null) => void;
  onAskAiSelection?: (ctx: EditorSelectionContext) => void;
}

export function RightPanelFilesTab({
  showTree,
  onShowTree,
  onHideTree,
  files,
  selectedFile,
  draftContent,
  onDraftChange,
  onSelectFile,
  onSaveFile,
  onDeleteFile,
  onSave,
  aiAutocompleteEnabled,
  onSelectionContextChange,
  onAskAiSelection,
}: RightPanelFilesTabProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [panelWidth, setPanelWidth] = React.useState(0);
  const [newFilePath, setNewFilePath] = React.useState("");
  const [fileQuery, setFileQuery] = React.useState("");
  const [addingFile, setAddingFile] = React.useState(false);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    setPanelWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      setPanelWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const isWideSplit = panelWidth >= WIDE_SPLIT_MIN_PX;

  const filteredFiles = React.useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
  }, [files, fileQuery]);

  const handleChooseFile = (filePath: string) => {
    onSelectFile(filePath);
    if (!isWideSplit) {
      onHideTree?.();
    }
  };

  const handleCreateFile = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newFilePath.trim();
    if (!cleaned) return;
    await onSaveFile(cleaned, "");
    handleChooseFile(cleaned);
    setNewFilePath("");
    setAddingFile(false);
  };

  const showEditorPane = isWideSplit || !showTree;

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 overflow-hidden">
      {showTree && (
        <div
          className={cn(
            "flex min-h-0 flex-col overflow-hidden",
            isWideSplit
              ? "w-60 shrink-0 border-r border-foreground/[0.06]"
              : "w-full flex-1"
          )}
        >
          <div className="flex h-9 shrink-0 items-center justify-between px-3.5">
            <span className="text-[11px] font-medium text-muted-foreground">
              Files ({filteredFiles.length})
            </span>
            <button
              type="button"
              aria-label="New file"
              title="New file"
              onClick={() => setAddingFile((v) => !v)}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
            >
              <FilePlus2 className="size-3.5" />
            </button>
          </div>

          {addingFile && (
            <form onSubmit={handleCreateFile} className="px-3 pb-2">
              <Input
                autoFocus
                value={newFilePath}
                onChange={(e) => setNewFilePath(e.target.value)}
                placeholder="src/helper.ts"
                className="h-8 font-mono text-xs"
              />
            </form>
          )}

          {files.length > 5 && !addingFile && (
            <div className="px-3 pb-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
                <input
                  type="text"
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                  placeholder="Filter files…"
                  className="h-8 w-full rounded-lg border border-foreground/[0.08] bg-background/60 pr-2.5 pl-8 text-xs text-foreground placeholder:text-muted-foreground/70 focus:border-foreground/20 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3">
            <div className="space-y-0.5">
              {filteredFiles.map((file) => {
                const active = selectedFile?.path === file.path;
                const { name, dir } = splitFilePath(file.path);
                return (
                  <div
                    key={file.id}
                    className={cn(
                      "group flex min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs transition-colors",
                      active
                        ? "bg-foreground/[0.08] text-foreground"
                        : "text-foreground/85 hover:bg-foreground/[0.05] hover:text-foreground"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleChooseFile(file.path)}
                      title={file.path}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none"
                    >
                      <FileText className="size-3.5 shrink-0 stroke-[1.6] text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-mono text-xs">{name}</div>
                        {dir && (
                          <div className="truncate font-mono text-[10.5px] text-muted-foreground/75">
                            {dir}
                          </div>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${file.path}`}
                      onClick={() => onDeleteFile(file.path)}
                      className="hidden shrink-0 rounded p-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive group-hover:inline-flex"
                    >
                      <Trash2 className="size-3 stroke-[1.5]" />
                    </button>
                  </div>
                );
              })}
              {filteredFiles.length === 0 && (
                <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                  No matching files
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {showEditorPane && (
        <div className="min-h-[240px] min-w-0 flex-1 overflow-hidden">
          {selectedFile ? (
            <CodeEditorPane
              path={selectedFile.path}
              value={draftContent}
              onChange={onDraftChange}
              onSave={onSave}
              aiAutocompleteEnabled={aiAutocompleteEnabled}
              onSelectionContextChange={onSelectionContextChange}
              onAskAiSelection={onAskAiSelection}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
              <FileCode2 className="size-6 text-muted-foreground/50" />
              <div className="text-xs text-muted-foreground">
                Select a file from Explorer or create a new one
              </div>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  onShowTree();
                  setAddingFile(true);
                }}
              >
                <FilePlus2 className="size-3.5" />
                <span>New file</span>
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
