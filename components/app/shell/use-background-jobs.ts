import * as React from "react";
import { toast } from "sonner";
import type { ShellViewMode } from "./shell-types";
import type { BackgroundAgentSession } from "@/lib/types";

import type { useDesktopWorkspace } from "./use-desktop-workspace";
import type { useWorkspacesState } from "./use-workspaces-state";
import type { useBackgroundActivity } from "./use-background-activity";

interface BackgroundJobsOptions {
  workspace: Pick<ReturnType<typeof useWorkspacesState>, "sortedWorkspaces" | "activeWorkspace" | "activeWorkspaceId" | "loadWorkspaceFiles">;
  desktop: Pick<ReturnType<typeof useDesktopWorkspace>, "localCwd" | "defaultLocalDir" | "isDesktop" | "terminalMode">;
  background: Pick<ReturnType<typeof useBackgroundActivity>, "applyServerBgJobs" | "serverBgJobs" | "setBgSessions" | "setServerBgJobs" | "bgControllersRef">;
  selectedModel: string;
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
  handleSelectConversation: (id: string) => Promise<void>;
}

export function useBackgroundJobs({
  workspace,
  desktop,
  background,
  selectedModel,
  setViewMode,
  handleSelectConversation,
}: BackgroundJobsOptions) {
  const { sortedWorkspaces, activeWorkspace, activeWorkspaceId, loadWorkspaceFiles } = workspace;
  const { localCwd, defaultLocalDir, isDesktop, terminalMode } = desktop;
  const { applyServerBgJobs, serverBgJobs, setBgSessions, setServerBgJobs, bgControllersRef } = background;

  const handleLaunchBackgroundAgent = (
    targetWorkspaceId: string,
    prompt: string,
    useWorktree = true
  ) => {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;

    const ws = sortedWorkspaces.find((w) => w.id === targetWorkspaceId) ?? activeWorkspace;
    const wsId = ws?.id || activeWorkspaceId;
    const wsName = ws?.name || "Workspace";
    const wsDir = ws?.local_path || localCwd || defaultLocalDir;

    if (
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "default"
    ) {
      Notification.requestPermission().catch(() => { });
    }

    void (async () => {
      try {
        const res = await fetch("/api/background-jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "launch",
            workspaceId: wsId,
            workspaceName: wsName,
            prompt: cleanPrompt,
            localCwd: isDesktop && terminalMode === "local" ? wsDir : null,
            modelPreset: selectedModel,
            useWorktree,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          job?: BackgroundAgentSession;
          jobs?: BackgroundAgentSession[];
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        if (Array.isArray(data.jobs)) {
          applyServerBgJobs(data.jobs);
        }
        if (data.job?.status === "queued") {
          toast.success(`Background agent queued in ${wsName}`, {
            description: "3 agents are currently active — it will start automatically.",
            action: { label: "Agents", onClick: () => setViewMode("agents") },
          });
        } else {
          toast.success(`Background agent launched in ${wsName}`, {
            description: useWorktree
              ? "Running in an isolated Git worktree — keep chatting."
              : "Running asynchronously in the background.",
            action: { label: "Agents", onClick: () => setViewMode("agents") },
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to launch background agent";
        toast.error(msg);
      }
    })();
  };

  const handleStopBackgroundSession = (key: string) => {
    if (serverBgJobs.some((j) => j.key === key)) {
      void fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "stop", id: key }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { jobs?: BackgroundAgentSession[] } | null) => {
          if (data?.jobs) applyServerBgJobs(data.jobs);
        })
        .catch(() => { });
      return;
    }

    const ctrl = bgControllersRef.current.get(key);
    if (ctrl) {
      ctrl.abort();
      bgControllersRef.current.delete(key);
    }
    setBgSessions((prev) =>
      prev.map((s) =>
        s.key === key && s.status === "running"
          ? { ...s, status: "stopped", latestStep: null, finishedAt: Date.now(), updatedAt: Date.now() }
          : s
      )
    );
  };

  const handleDismissBackgroundSession = (key: string) => {
    if (serverBgJobs.some((j) => j.key === key)) {
      setServerBgJobs((prev) => prev.filter((s) => s.key !== key));
      void fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id: key }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { jobs?: BackgroundAgentSession[] } | null) => {
          if (data?.jobs) applyServerBgJobs(data.jobs);
        })
        .catch(() => { });
      return;
    }
    setBgSessions((prev) => prev.filter((s) => s.key !== key));
  };

  const handleMergeBackgroundWorktree = async (key: string) => {
    try {
      const res = await fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "merge", id: key }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        jobs?: BackgroundAgentSession[];
      };
      if (Array.isArray(data.jobs)) {
        applyServerBgJobs(data.jobs);
      }
      if (data.ok) {
        toast.success(data.message || "Worktree changes merged into workspace");
        void loadWorkspaceFiles(activeWorkspaceId);
      } else {
        toast.error(data.message || "Failed to merge worktree changes");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to merge worktree");
    }
  };

  const handleDiscardBackgroundWorktree = async (key: string) => {
    try {
      const res = await fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "discard", id: key }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        jobs?: BackgroundAgentSession[];
      };
      if (Array.isArray(data.jobs)) {
        applyServerBgJobs(data.jobs);
      }
      if (data.ok) {
        toast.success(data.message || "Worktree changes discarded");
      } else {
        toast.error(data.message || "Failed to discard worktree");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to discard worktree");
    }
  };

  const handleOpenBackgroundSession = (session: BackgroundAgentSession) => {
    setBgSessions((prev) =>
      prev.map((s) => (s.key === session.key ? { ...s, unread: false } : s))
    );
    if (session.serverJobId) {
      void fetch("/api/background-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_read" }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { jobs?: BackgroundAgentSession[] } | null) => {
          if (data?.jobs) applyServerBgJobs(data.jobs);
        })
        .catch(() => { });
    }
    if (session.conversationId) {
      void handleSelectConversation(session.conversationId);
    }
  };

  return {
    handleLaunchBackgroundAgent,
    handleStopBackgroundSession,
    handleDismissBackgroundSession,
    handleMergeBackgroundWorktree,
    handleDiscardBackgroundWorktree,
    handleOpenBackgroundSession,
  };
}
