import * as React from "react";
import { toast } from "sonner";
import { pickLocalFolder } from "@/lib/tauri";
import { loadAllWorkspaceMeta, removeWorkspaceMeta, updateWorkspaceMeta, type WorkspaceLocalMeta } from "@/lib/workspace-meta";
import type { WorkspaceData, WorkspaceFileData } from "@/lib/types";

import type { ShellViewMode } from "./shell-types";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useConversationsState } from "./use-conversations-state";

interface WorkspacesStateOptions {
  initialWorkspaces: WorkspaceData[];
  initialFiles: WorkspaceFileData[];
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "isDesktop" | "defaultLocalDir" | "setLocalCwd">;
  conversationState: Pick<ReturnType<typeof useConversationsState>, "setConversations" | "setActiveConversationId" | "setMessages">;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
}

export function useWorkspacesState({
  initialWorkspaces,
  initialFiles,
  desktop,
  conversationState,
  setViewMode,
}: WorkspacesStateOptions) {
  const { isDesktop, defaultLocalDir, setLocalCwd } = desktop;
  const { setConversations, setActiveConversationId, setMessages } = conversationState;

  const [workspaces, setWorkspaces] = React.useState<WorkspaceData[]>(initialWorkspaces);
  const [activeWorkspaceId, setActiveWorkspaceId] = React.useState<string>(
    initialWorkspaces[0]?.id ?? ""
  );

  const [files, setFiles] = React.useState<WorkspaceFileData[]>(initialFiles);
  const [selectedFilePath, setSelectedFilePath] = React.useState<string | null>(
    initialFiles[0]?.path ?? null
  );

  const [wsMetaMap, setWsMetaMap] = React.useState<Record<string, WorkspaceLocalMeta>>({});

  React.useEffect(() => {
    setWsMetaMap(loadAllWorkspaceMeta());
  }, []);

  const sortedWorkspaces = React.useMemo<WorkspaceData[]>(() => {
    const merged = workspaces.map((ws) => {
      const meta = wsMetaMap[ws.id];
      return {
        ...ws,
        local_path: meta?.localPath ?? ws.local_path ?? null,
        pinned: Boolean(meta?.pinned ?? ws.pinned),
      };
    });
    return [...merged].sort((a, b) => {
      const pinA = a.pinned ? 1 : 0;
      const pinB = b.pinned ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;
      if (a.pinned && b.pinned) {
        return (wsMetaMap[b.id]?.pinnedAt ?? 0) - (wsMetaMap[a.id]?.pinnedAt ?? 0);
      }
      return 0;
    });
  }, [workspaces, wsMetaMap]);

  const activeWorkspace =
    sortedWorkspaces.find((w) => w.id === activeWorkspaceId) ?? sortedWorkspaces[0];

  const loadWorkspaceFiles = React.useCallback(
    async (workspaceId: string, overrideLocalPath?: string | null) => {
      const targetCwd =
        overrideLocalPath !== undefined
          ? overrideLocalPath || defaultLocalDir
          : wsMetaMap[workspaceId]?.localPath || defaultLocalDir;

      if (isDesktop && targetCwd) {
        const res = await fetch(
          `/api/local/files?cwd=${encodeURIComponent(targetCwd)}&workspaceId=${encodeURIComponent(workspaceId)}`,
          { cache: "no-store" }
        );
        if (res.ok) {
          const data = await res.json();
          const list = (data.files ?? []) as WorkspaceFileData[];
          setFiles(list);
          setSelectedFilePath(list[0]?.path ?? null);
          return;
        }
      }

      const res = await fetch(`/api/workspaces/${workspaceId}/files`);
      if (!res.ok) return;
      const data = await res.json();
      const list = (data.files ?? []) as WorkspaceFileData[];
      setFiles(list);
      setSelectedFilePath(list[0]?.path ?? null);
    },
    [isDesktop, defaultLocalDir, wsMetaMap]
  );

  // Sync localCwd & Right Panel File Explorer whenever active workspace or its linked folder changes
  React.useEffect(() => {
    if (!isDesktop || !activeWorkspace) return;
    const targetDir = activeWorkspace.local_path || defaultLocalDir;
    if (!targetDir) return;
    setLocalCwd(targetDir);
    loadWorkspaceFiles(activeWorkspace.id, targetDir).catch(() => { });
  }, [isDesktop, activeWorkspace?.id, activeWorkspace?.local_path, defaultLocalDir]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectWorkspace = async (workspaceId: string) => {
    setActiveWorkspaceId(workspaceId);
    const linked = wsMetaMap[workspaceId]?.localPath || defaultLocalDir;
    if (isDesktop && linked) {
      setLocalCwd(linked);
    }
    await loadWorkspaceFiles(workspaceId, linked);
  };

  const handleCreateWorkspace = async (name: string, localPath?: string | null) => {
    const res = await fetch("/api/workspaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      toast.error("Failed to create workspace");
      return;
    }
    const data = await res.json();
    const created = data.workspace as WorkspaceData;
    setWorkspaces((prev) => [...prev, created]);

    const cleanPath = localPath?.trim() || null;
    if (cleanPath) {
      setWsMetaMap(updateWorkspaceMeta(created.id, { localPath: cleanPath }));
    }

    setActiveWorkspaceId(created.id);
    const targetDir = cleanPath || defaultLocalDir;
    if (isDesktop && targetDir) {
      setLocalCwd(targetDir);
    }
    await loadWorkspaceFiles(created.id, targetDir);
    toast.success(`Workspace "${created.name}" created`);
  };

  const handleUpdateWorkspace = async (
    workspaceId: string,
    patch: { name?: string; local_path?: string | null; pinned?: boolean }
  ) => {
    if (patch.name !== undefined) {
      const cleaned = patch.name.trim();
      if (cleaned) {
        const res = await fetch(`/api/workspaces/${workspaceId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: cleaned }),
        });
        if (!res.ok) {
          toast.error("Failed to update workspace");
          return;
        }
        setWorkspaces((prev) =>
          prev.map((w) => (w.id === workspaceId ? { ...w, name: cleaned } : w))
        );
      }
    }

    const metaPatch: Partial<WorkspaceLocalMeta> = {};
    if (patch.local_path !== undefined) metaPatch.localPath = patch.local_path;
    if (patch.pinned !== undefined) metaPatch.pinned = patch.pinned;
    if (Object.keys(metaPatch).length > 0) {
      setWsMetaMap(updateWorkspaceMeta(workspaceId, metaPatch));
    }

    if (workspaceId === activeWorkspaceId && patch.local_path !== undefined) {
      const nextDir = patch.local_path || defaultLocalDir;
      if (isDesktop && nextDir) {
        setLocalCwd(nextDir);
        await loadWorkspaceFiles(workspaceId, nextDir);
      }
    }

    toast.success("Workspace updated");
  };

  const handleTogglePinWorkspace = (workspaceId: string) => {
    const current = sortedWorkspaces.find((w) => w.id === workspaceId);
    const nextPinned = !current?.pinned;
    setWsMetaMap(updateWorkspaceMeta(workspaceId, { pinned: nextPinned }));
    toast.success(nextPinned ? "Workspace pinned" : "Workspace unpinned");
  };

  const handleSelectWorkspaceFolder = async (workspaceId: string) => {
    const current = sortedWorkspaces.find((w) => w.id === workspaceId);
    const picked = await pickLocalFolder(
      current?.local_path || defaultLocalDir || undefined
    );
    if (!picked) return;
    setWsMetaMap(updateWorkspaceMeta(workspaceId, { localPath: picked }));
    if (workspaceId === activeWorkspaceId && isDesktop) {
      setLocalCwd(picked);
      await loadWorkspaceFiles(workspaceId, picked);
    }
    toast.success(`Folder linked: ${picked.split(/[\\/]/).filter(Boolean).pop() || picked}`);
  };

  const handleDeleteWorkspace = async (workspaceId: string) => {
    const res = await fetch(`/api/workspaces/${workspaceId}`, { method: "DELETE" });
    if (!res.ok) {
      toast.error("Failed to delete workspace");
      return;
    }

    setWsMetaMap(removeWorkspaceMeta(workspaceId));
    const remaining = workspaces.filter((w) => w.id !== workspaceId);
    setWorkspaces(remaining);
    setConversations((prev) => prev.filter((c) => c.workspace_id !== workspaceId));

    if (activeWorkspaceId === workspaceId) {
      const nextWs = remaining[0];
      setActiveWorkspaceId(nextWs?.id ?? "");
      setActiveConversationId(null);
      setMessages([]);
      setViewMode("inbox");
      if (nextWs) {
        const nextDir = wsMetaMap[nextWs.id]?.localPath || defaultLocalDir;
        if (isDesktop && nextDir) setLocalCwd(nextDir);
        await loadWorkspaceFiles(nextWs.id, nextDir);
      } else {
        setFiles([]);
        setSelectedFilePath(null);
      }
    }

    toast.success("Workspace deleted");
  };

  return {
    activeWorkspaceId,
    setActiveWorkspaceId,
    sortedWorkspaces,
    activeWorkspace,
    files,
    setFiles,
    selectedFilePath,
    setSelectedFilePath,
    wsMetaMap,
    loadWorkspaceFiles,
    handleSelectWorkspace,
    handleCreateWorkspace,
    handleUpdateWorkspace,
    handleTogglePinWorkspace,
    handleSelectWorkspaceFolder,
    handleDeleteWorkspace,
  };
}
