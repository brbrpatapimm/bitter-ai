"use client";

import * as React from "react";
import {
  FileCode2,
  FilePlus2,
  FileText,
  FolderTree,
  MessageSquarePlus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { CodeEditorPane, type EditorSelectionContext } from "@/components/app/monaco-panel";
import { useKeybindLabels } from "@/lib/use-keybinds";
import type { WorkspaceFileData } from "@/lib/types";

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
}: RightPanelFilesBarProps) {
  const { saveLabel, getLabel } = useKeybindLabels();
  const focusLabel = getLabel("focusInput");
  return (
    <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-border/60 bg-secondary/20 px-2.5">
      <div className="flex min-w-0 items-center gap-1">
        <Button
          type="button"
          variant={showTree ? "secondary" : "ghost"}
          size="icon-xs"
          aria-label="Toggle explorer"
          title="Toggle explorer"
          onClick={onToggleTree}
        >
          <FolderTree className="size-3.5" />
        </Button>
        {selectedFile && (
          <span className="truncate font-mono text-[11px] text-muted-foreground" title={selectedFile.path}>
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
              {editorSelection.endLine !== editorSelection.startLine ? `-${editorSelection.endLine}` : ""}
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
          onClick={onToggleAutocomplete}
          className="gap-1 px-2 text-[11px]"
        >
          <Sparkles className="size-3" />
          <span className="hidden xl:inline">Tab AI</span>
        </Button>
        {isDirty && (
          <Button type="button" size="xs" onClick={onSave} disabled={saving}>
            <Save className="size-3" />
            <span>Save</span>
            <Kbd className="ml-0.5 hidden h-4 border-primary-foreground/20 bg-primary-foreground/15 px-1 text-[10px] text-primary-foreground shadow-none xl:inline-flex">
              {saveLabel}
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
  );
}

interface RightPanelFilesTabProps {
  showTree: boolean;
  onShowTree: () => void;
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
  const [newFilePath, setNewFilePath] = React.useState("");
  const [fileQuery, setFileQuery] = React.useState("");
  const [addingFile, setAddingFile] = React.useState(false);

  const filteredFiles = React.useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files;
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

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
      {showTree && (
        <div className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden border-b border-border/60 bg-sidebar/30 sm:w-44 sm:border-r sm:border-b-0">
          <div className="flex h-8 shrink-0 items-center justify-between px-2.5">
            <span className="text-[11px] font-medium text-muted-foreground">Explorer</span>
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
                      <span className="truncate font-mono text-[11px]">{file.path}</span>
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
            onChange={onDraftChange}
            onSave={onSave}
            aiAutocompleteEnabled={aiAutocompleteEnabled}
            onSelectionContextChange={onSelectionContextChange}
            onAskAiSelection={onAskAiSelection}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
            <FileCode2 className="size-6 text-muted-foreground/50" />
            <div className="text-xs text-muted-foreground">Select a file or create a new one</div>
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
    </div>
  );
}
