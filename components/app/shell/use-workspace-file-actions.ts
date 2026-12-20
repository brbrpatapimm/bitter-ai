import { toast } from "sonner";
import type { WorkspaceFileData } from "@/lib/types";

import type { useWorkspacesState } from "./use-workspaces-state";
import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useConversationsState } from "./use-conversations-state";

interface WorkspaceFileActionsOptions {
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "activeWorkspace" | "activeWorkspaceId" | "setFiles" | "selectedFilePath" | "setSelectedFilePath">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "localCwd" | "defaultLocalDir" | "isDesktop">;
  conversation: Pick<ReturnType<typeof useConversationsState>, "setMessages">;
}

export function useWorkspaceFileActions({
  workspace,
  desktop,
  conversation,
}: WorkspaceFileActionsOptions) {
  const { activeWorkspace, activeWorkspaceId, setFiles, selectedFilePath, setSelectedFilePath } = workspace;
  const { localCwd, defaultLocalDir, isDesktop } = desktop;
  const { setMessages } = conversation;

  const handleSaveFile = async (path: string, content: string) => {
    const activeDir = activeWorkspace?.local_path || localCwd || defaultLocalDir;
    const res =
      isDesktop && activeDir
        ? await fetch("/api/local/files", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cwd: activeDir,
            workspaceId: activeWorkspaceId,
            path,
            content,
          }),
        })
        : await fetch(`/api/workspaces/${activeWorkspaceId}/files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path, content }),
        });
    if (!res.ok) {
      toast.error("Failed to save file");
      return;
    }
    const data = await res.json();
    const saved = data.file as WorkspaceFileData;
    setFiles((prev) => {
      const idx = prev.findIndex((f) => f.path === saved.path);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [...prev, saved].sort((a, b) => a.path.localeCompare(b.path));
    });
    toast.success(`Saved: ${saved.path}`);
  };

  const handleDeleteFile = async (path: string) => {
    const activeDir = activeWorkspace?.local_path || localCwd || defaultLocalDir;
    const res =
      isDesktop && activeDir
        ? await fetch(
          `/api/local/files?cwd=${encodeURIComponent(activeDir)}&path=${encodeURIComponent(path)}`,
          { method: "DELETE" }
        )
        : await fetch(
          `/api/workspaces/${activeWorkspaceId}/files?path=${encodeURIComponent(path)}`,
          { method: "DELETE" }
        );
    if (!res.ok) {
      toast.error("Failed to delete file");
      return;
    }
    setFiles((prev) => prev.filter((f) => f.path !== path));
    if (selectedFilePath === path) {
      setSelectedFilePath(null);
    }
  };

  const handleProposalAction = async (
    messageId: string,
    proposalId: string,
    action: "apply" | "reject"
  ) => {
    const activeDir = isDesktop ? (activeWorkspace?.local_path || localCwd || defaultLocalDir) : undefined;
    const res = await fetch("/api/proposals/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messageId,
        proposalId,
        action,
        ...(activeDir ? { localCwd: activeDir } : {}),
      }),
    });
    if (!res.ok) {
      toast.error("Failed to process change");
      return;
    }
    const data = await res.json();
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, tool_calls: data.tool_calls } : m
      )
    );
    if (data.file) {
      const saved = data.file as WorkspaceFileData;
      setFiles((prev) => {
        const idx = prev.findIndex((f) => f.path === saved.path);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = saved;
          return copy;
        }
        return [...prev, saved].sort((a, b) => a.path.localeCompare(b.path));
      });
      setSelectedFilePath(saved.path);
    }
    toast.success(action === "apply" ? "Changes applied" : "Changes rejected");
  };

  return {
    handleSaveFile,
    handleDeleteFile,
    handleProposalAction,
  };
}
