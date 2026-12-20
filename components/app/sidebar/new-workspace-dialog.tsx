"use client";

import * as React from "react";
import { FolderOpen, FolderSearch, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { pickLocalFolder } from "@/lib/tauri";

interface NewWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultLocalDir: string;
  onCreateWorkspace: (name: string, localPath?: string | null) => Promise<void>;
}

export function NewWorkspaceDialog({
  open,
  onOpenChange,
  defaultLocalDir,
  onCreateWorkspace,
}: NewWorkspaceDialogProps) {
  const [wsName, setWsName] = React.useState("");
  const [wsFolder, setWsFolder] = React.useState<string | null>(null);
  const [pickingCreateFolder, setPickingCreateFolder] = React.useState(false);
  const [creatingWs, setCreatingWs] = React.useState(false);

  const handleBrowseCreateFolder = async () => {
    setPickingCreateFolder(true);
    try {
      const picked = await pickLocalFolder(wsFolder || defaultLocalDir || undefined);
      if (picked) {
        setWsFolder(picked);
        if (!wsName.trim()) {
          const base = picked.split(/[\\/]/).filter(Boolean).pop();
          if (base) setWsName(base);
        }
      }
    } finally {
      setPickingCreateFolder(false);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedName =
      wsName.trim() || wsFolder?.split(/[\\/]/).filter(Boolean).pop() || "";
    if (!resolvedName || creatingWs) return;
    setCreatingWs(true);
    try {
      await onCreateWorkspace(resolvedName, wsFolder);
      setWsName("");
      setWsFolder(null);
      onOpenChange(false);
    } finally {
      setCreatingWs(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
        if (!nextOpen) {
          setWsName("");
          setWsFolder(null);
        }
      }}
    >
      <DialogContent className="sm:max-w-[420px]">
        <DialogHeader>
          <DialogTitle>New workspace</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleCreateWorkspace} className="min-w-0 space-y-4">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor="new-ws-name" className="text-xs font-normal text-muted-foreground">
              Workspace name
            </Label>
            <Input
              id="new-ws-name"
              autoFocus
              placeholder="Workspace name"
              value={wsName}
              onChange={(e) => setWsName(e.target.value)}
              className="w-full"
            />
          </div>

          <div className="min-w-0 space-y-1.5">
            <Label className="text-xs font-normal text-muted-foreground">
              Local folder (optional)
            </Label>
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-9 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-lg border border-border bg-background/60 px-2.5">
                <FolderOpen className="size-3.5 shrink-0 stroke-[1.5] text-muted-foreground" />
                <span
                  className="block min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                  title={wsFolder || defaultLocalDir || "Default (Downloads)"}
                >
                  {wsFolder || "Default (Downloads)"}
                </span>
                {wsFolder && (
                  <button
                    type="button"
                    aria-label="Clear folder"
                    onClick={() => setWsFolder(null)}
                    className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-9 shrink-0"
                disabled={pickingCreateFolder}
                onClick={handleBrowseCreateFolder}
              >
                {pickingCreateFolder ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <FolderSearch className="size-3.5" />
                )}
                <span>Select folder</span>
              </Button>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={(!wsName.trim() && !wsFolder) || creatingWs}>
              {creatingWs && <Loader2 className="size-3.5 animate-spin" />}
              <span>Create</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
