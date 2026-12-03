"use client";

import * as React from "react";
import {
  ExternalLink,
  FolderOpen,
  FolderSearch,
  Loader2,
  Pin,
  PinOff,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { openInExplorer, pickLocalFolder } from "@/lib/tauri";
import type { WorkspaceData } from "@/lib/types";

interface WorkspaceSettingsDialogProps {
  workspace: WorkspaceData | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultLocalDir: string;
  onSave: (
    workspaceId: string,
    patch: { name: string; local_path: string | null; pinned: boolean }
  ) => Promise<void>;
  onRequestDelete: (workspace: WorkspaceData) => void;
}

export function WorkspaceSettingsDialog({
  workspace,
  open,
  onOpenChange,
  defaultLocalDir,
  onSave,
  onRequestDelete,
}: WorkspaceSettingsDialogProps) {
  const [name, setName] = React.useState(workspace?.name ?? "");
  const [localPath, setLocalPath] = React.useState<string | null>(
    workspace?.local_path ?? null
  );
  const [pinned, setPinned] = React.useState(Boolean(workspace?.pinned));
  const [picking, setPicking] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (workspace && open) {
      setName(workspace.name);
      setLocalPath(workspace.local_path ?? null);
      setPinned(Boolean(workspace.pinned));
    }
  }, [workspace, open]);

  const handleBrowse = async () => {
    setPicking(true);
    try {
      const picked = await pickLocalFolder(localPath || defaultLocalDir || undefined);
      if (picked) {
        setLocalPath(picked);
      }
    } finally {
      setPicking(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspace) return;
    const cleaned = name.trim();
    if (!cleaned || saving) return;
    setSaving(true);
    try {
      await onSave(workspace.id, {
        name: cleaned,
        local_path: localPath?.trim() || null,
        pinned,
      });
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open && Boolean(workspace)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>Workspace settings</DialogTitle>
          <DialogDescription>
            Configure project name, local directory, and sidebar pin state.
          </DialogDescription>
        </DialogHeader>

        {workspace && (
          <form onSubmit={handleSubmit} className="min-w-0 space-y-4">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="ws-settings-name" className="text-xs font-normal text-muted-foreground">
                Workspace name
              </Label>
              <Input
                id="ws-settings-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Project name"
                maxLength={60}
                className="w-full"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label className="text-xs font-normal text-muted-foreground">
                Local folder
              </Label>
              <div className="flex min-w-0 items-center gap-2 overflow-hidden rounded-lg border border-border bg-background/60 px-2.5 py-2">
                <FolderOpen className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
                <span
                  className="block min-w-0 flex-1 truncate font-mono text-xs text-foreground"
                  title={localPath || defaultLocalDir || "Default (Downloads)"}
                >
                  {localPath || `Default (${defaultLocalDir || "Downloads"})`}
                </span>
                {localPath && (
                  <button
                    type="button"
                    aria-label="Reset to default folder"
                    title="Reset to default folder"
                    onClick={() => setLocalPath(null)}
                    className="shrink-0 rounded-sm p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={picking}
                  onClick={handleBrowse}
                >
                  {picking ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <FolderSearch className="size-3.5" />
                  )}
                  <span>Select folder...</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => openInExplorer(localPath || defaultLocalDir)}
                >
                  <ExternalLink className="size-3.5" />
                  <span>Open in Explorer</span>
                </Button>
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Agent tools, integrated PowerShell terminal, and the Files explorer automatically sync to this folder.
              </p>
            </div>

            <div className="flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border bg-background/50 px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">Pin workspace</div>
                <div className="text-[11px] text-muted-foreground">
                  Keep this project at the top of your sidebar
                </div>
              </div>
              <Button
                type="button"
                variant={pinned ? "secondary" : "outline"}
                size="xs"
                className="shrink-0"
                onClick={() => setPinned((p) => !p)}
              >
                {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                <span>{pinned ? "Pinned" : "Pin"}</span>
              </Button>
            </div>

            <Separator />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => {
                  onOpenChange(false);
                  window.requestAnimationFrame(() => onRequestDelete(workspace));
                }}
              >
                <Trash2 className="size-3.5" />
                <span>Delete workspace</span>
              </Button>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={!name.trim() || saving}>
                  {saving && <Loader2 className="size-3.5 animate-spin" />}
                  <span>Save</span>
                </Button>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface DeleteWorkspaceDialogProps {
  workspace: WorkspaceData | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirmDelete: (workspaceId: string) => Promise<void>;
}

export function DeleteWorkspaceDialog({
  workspace,
  open,
  onOpenChange,
  onConfirmDelete,
}: DeleteWorkspaceDialogProps) {
  const [deleting, setDeleting] = React.useState(false);

  const handleConfirm = async () => {
    if (!workspace || deleting) return;
    setDeleting(true);
    try {
      await onConfirmDelete(workspace.id);
      onOpenChange(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open && Boolean(workspace)} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>Delete &ldquo;{workspace?.name}&rdquo;?</DialogTitle>
          <DialogDescription>
            This removes the workspace and its conversation history from Bitter AI. Your local folders and files on disk will remain completely safe and untouched.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={deleting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={deleting}
            onClick={handleConfirm}
          >
            {deleting && <Loader2 className="size-3.5 animate-spin" />}
            <span>Delete workspace</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
