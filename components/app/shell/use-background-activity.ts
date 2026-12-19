import * as React from "react";
import { toast } from "sonner";
import type { BackgroundAgentSession } from "@/lib/types";

import type { ShellViewMode } from "./shell-types";

interface BackgroundActivityOptions {
  setViewMode: React.Dispatch<React.SetStateAction<ShellViewMode>>;
}

function notifyFinishedJob(job: BackgroundAgentSession, openAgents: () => void) {
  const isOk = job.status === "completed";
  const label = isOk
    ? `Background agent finished: ${job.title}`
    : `Background agent failed: ${job.title}`;
  if (isOk) {
    toast.success(label, {
      description:
        job.worktreeState === "active" && job.changedFiles?.length
          ? `${job.changedFiles.length} file(s) ready to review & merge`
          : job.preview || "Open Agents to view full report",
      action: {
        label: "View",
        onClick: openAgents,
      },
    });
  } else {
    toast.error(label, {
      description: job.error || "Open Agents for details",
      action: {
        label: "View",
        onClick: openAgents,
      },
    });
  }
  if (
    typeof window !== "undefined" &&
    "Notification" in window &&
    Notification.permission === "granted" &&
    document.hidden
  ) {
    try {
      const notif = new Notification(
        isOk ? "Bitter AI — Background Agent Finished" : "Bitter AI — Background Agent Failed",
        {
          body: job.title,
          silent: false,
        }
      );
      notif.onclick = () => {
        window.focus();
        openAgents();
      };
    } catch {
      // ignore notification API errors in restricted webviews
    }
  }
}

export function useBackgroundActivity({
  setViewMode,
}: BackgroundActivityOptions) {
  const [bgSessions, setBgSessions] = React.useState<BackgroundAgentSession[]>([]);

  const [serverBgJobs, setServerBgJobs] = React.useState<BackgroundAgentSession[]>([]);
  const prevServerJobStatusRef = React.useRef<Map<string, string>>(new Map());
  const serverBgInitializedRef = React.useRef(false);
  const bgControllersRef = React.useRef<Map<string, AbortController>>(new Map());

  const mergedBgSessions = React.useMemo(() => {
    const serverIds = new Set(serverBgJobs.map((j) => j.key));
    const localOnly = bgSessions.filter((s) => !s.serverJobId && !serverIds.has(s.key));
    return [...serverBgJobs, ...localOnly].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [serverBgJobs, bgSessions]);

  const applyServerBgJobs = React.useCallback((jobs: BackgroundAgentSession[]) => {
    const prevMap = prevServerJobStatusRef.current;
    if (serverBgInitializedRef.current) {
      for (const job of jobs) {
        const prevStatus = prevMap.get(job.key);
        if (
          (prevStatus === "running" || prevStatus === "queued") &&
          (job.status === "completed" || job.status === "error")
        ) {
          notifyFinishedJob(job, () => setViewMode("agents"));
        }
      }
    }
    const nextMap = new Map<string, string>();
    for (const job of jobs) {
      nextMap.set(job.key, job.status);
    }
    prevServerJobStatusRef.current = nextMap;
    serverBgInitializedRef.current = true;
    setServerBgJobs(jobs);
  }, [setViewMode]);

  const refreshServerBgJobs = React.useCallback(async () => {
    try {
      const res = await fetch("/api/background-jobs");
      if (!res.ok) return;
      const data = (await res.json()) as { jobs?: BackgroundAgentSession[] };
      if (Array.isArray(data.jobs)) {
        applyServerBgJobs(data.jobs);
      }
    } catch {
      // ignore transient network errors
    }
  }, [applyServerBgJobs]);

  const hasActiveServerBgJobs = React.useMemo(
    () => serverBgJobs.some((j) => j.status === "running" || j.status === "queued"),
    [serverBgJobs]
  );

  React.useEffect(() => {
    void refreshServerBgJobs();
  }, [refreshServerBgJobs]);

  React.useEffect(() => {
    const intervalMs = hasActiveServerBgJobs ? 3000 : 60_000;
    const timer = window.setInterval(() => {
      if (document.hidden && !hasActiveServerBgJobs) return;
      void refreshServerBgJobs();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [hasActiveServerBgJobs, refreshServerBgJobs]);

  return {
    setBgSessions,
    serverBgJobs,
    setServerBgJobs,
    bgControllersRef,
    mergedBgSessions,
    applyServerBgJobs,
  };
}
