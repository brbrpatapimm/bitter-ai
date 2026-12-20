"use client";

import * as React from "react";
import { toast } from "sonner";
import type {
  EngineeringHealthMetrics,
  EngineeringTaskData,
  EngineeringTaskPriority,
  WorkflowAutonomy,
  WorkflowPreset,
  WorkflowRunData,
  WorkspaceData,
} from "@/lib/types";
import type { HubSection } from "./types";

interface HubActionResponse {
  ok?: boolean;
  message?: string;
  error?: string;
  tasks?: EngineeringTaskData[];
  runs?: WorkflowRunData[];
  run?: WorkflowRunData;
  metrics?: EngineeringHealthMetrics;
}

function loadSavedHubModel(fallback: string): string {
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem("bitter_agent_hub_model");
    if (saved && saved.trim()) return saved.trim();
  }
  return fallback || "smartest";
}

export function useAgentsHub(params: {
  workspaces: WorkspaceData[];
  activeWorkspaceId: string;
  defaultLocalCwd: string | null;
  selectedModel: string;
}) {
  const { workspaces, activeWorkspaceId, defaultLocalCwd, selectedModel } = params;
  const [selectedWsId, setSelectedWsId] = React.useState(activeWorkspaceId || workspaces[0]?.id || "");
  const [hubModel, setHubModel] = React.useState<string>(() => loadSavedHubModel(selectedModel));
  const [section, setSection] = React.useState<HubSection>("overview");
  const [tasks, setTasks] = React.useState<EngineeringTaskData[]>([]);
  const [runs, setRuns] = React.useState<WorkflowRunData[]>([]);
  const [metrics, setMetrics] = React.useState<EngineeringHealthMetrics | null>(null);
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [busyRunIds, setBusyRunIds] = React.useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = React.useState(false);

  const requestSeqRef = React.useRef(0);
  const fetchAbortRef = React.useRef<AbortController | null>(null);
  const inFlightPostsRef = React.useRef(0);

  const [composerMode, setComposerMode] = React.useState<"none" | "task" | "pipeline">("none");
  const [draftTitle, setDraftTitle] = React.useState("");
  const [draftPrompt, setDraftPrompt] = React.useState("");
  const [draftPreset, setDraftPreset] = React.useState<WorkflowPreset>("build_review_verify");
  const [draftPriority, setDraftPriority] = React.useState<EngineeringTaskPriority>("p1");
  const [draftAutonomy, setDraftAutonomy] = React.useState<WorkflowAutonomy>("semi_auto");

  const handleSelectHubModel = React.useCallback((next: string) => {
    setHubModel(next);
    try {
      window.localStorage.setItem("bitter_agent_hub_model", next);
    } catch {
      // Ignore storage quota issues
    }
  }, []);

  React.useEffect(() => {
    if (activeWorkspaceId) setSelectedWsId(activeWorkspaceId);
  }, [activeWorkspaceId]);

  React.useEffect(() => {
    setSelectedWsId((cur) => (cur && workspaces.some((w) => w.id === cur) ? cur : workspaces[0]?.id || ""));
  }, [workspaces]);

  React.useEffect(() => {
    setSelectedRunId(null);
  }, [selectedWsId]);

  const currentWorkspace = React.useMemo(
    () => workspaces.find((w) => w.id === selectedWsId) ?? workspaces[0] ?? null,
    [workspaces, selectedWsId]
  );

  const effectiveLocalCwd = React.useMemo(
    () => currentWorkspace?.local_path || defaultLocalCwd || null,
    [currentWorkspace?.local_path, defaultLocalCwd]
  );

  const effectiveFolderLabel = React.useMemo(() => {
    if (!effectiveLocalCwd) return null;
    const parts = effectiveLocalCwd.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || effectiveLocalCwd;
  }, [effectiveLocalCwd]);

  const applyHubSnapshot = React.useCallback((data: HubActionResponse | null, selectRun = false) => {
    if (!data) return;
    if (Array.isArray(data.tasks)) setTasks(data.tasks);
    if (Array.isArray(data.runs)) setRuns(data.runs);
    if (data.metrics) setMetrics(data.metrics);
    if (selectRun && data.run?.id) setSelectedRunId(data.run.id);
  }, []);

  const fetchHubState = React.useCallback(
    async (silent = false) => {
      if (!selectedWsId || (silent && inFlightPostsRef.current > 0)) return;
      fetchAbortRef.current?.abort();
      const ac = new AbortController();
      fetchAbortRef.current = ac;
      const mySeq = ++requestSeqRef.current;

      if (!silent) setLoading(true);
      try {
        const search = new URLSearchParams({ workspaceId: selectedWsId, windowDays: "7" });
        if (effectiveLocalCwd) search.set("localCwd", effectiveLocalCwd);
        const res = await fetch(`/api/engineering?${search.toString()}`, { signal: ac.signal });
        if (mySeq !== requestSeqRef.current) return;
        const data = (await res.json().catch(() => null)) as HubActionResponse | null;
        if (mySeq !== requestSeqRef.current) return;
        if (!res.ok) {
          setLoadError(data?.error || `Failed to load Agent Hub (${res.status})`);
          return;
        }
        setLoadError(null);
        applyHubSnapshot(data);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (mySeq === requestSeqRef.current && !silent) setLoadError("Unable to reach Agent Hub backend.");
      } finally {
        if (!silent && mySeq === requestSeqRef.current) setLoading(false);
      }
    },
    [selectedWsId, effectiveLocalCwd, applyHubSnapshot]
  );

  React.useEffect(() => {
    void fetchHubState(false);
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [fetchHubState]);

  const hasActiveRuns = React.useMemo(
    () => runs.some((r) => r.status === "running" || r.status === "queued"),
    [runs]
  );

  React.useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = window.setInterval(() => void fetchHubState(true), 3500);
    return () => window.clearInterval(timer);
  }, [hasActiveRuns, fetchHubState]);

  const setRunBusy = React.useCallback((runKey: string | undefined, busy: boolean) => {
    if (!runKey) return;
    setBusyRunIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(runKey);
      else next.delete(runKey);
      return next;
    });
  }, []);

  const postHubAction = React.useCallback(
    async (payload: Record<string, unknown>, runKey?: string): Promise<boolean> => {
      setRunBusy(runKey, true);
      inFlightPostsRef.current += 1;
      fetchAbortRef.current?.abort();
      const mySeq = ++requestSeqRef.current;

      try {
        const res = await fetch("/api/engineering", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: selectedWsId || "default",
            workspaceName: currentWorkspace?.name || "Workspace",
            localCwd: effectiveLocalCwd,
            model: hubModel,
            ...payload,
          }),
        });
        const data = (await res.json().catch(() => null)) as HubActionResponse | null;
        if (mySeq === requestSeqRef.current) applyHubSnapshot(data, true);
        if (!res.ok || data?.ok === false) {
          toast.error(data?.message || data?.error || "Agent Hub action failed");
          return false;
        }
        setLoadError(null);
        if (data?.message) toast.success(data.message);
        return true;
      } catch {
        toast.error("Failed to reach Agent Hub backend");
        return false;
      } finally {
        inFlightPostsRef.current = Math.max(0, inFlightPostsRef.current - 1);
        setRunBusy(runKey, false);
      }
    },
    [selectedWsId, currentWorkspace, effectiveLocalCwd, hubModel, applyHubSnapshot, setRunBusy]
  );

  const heroRun = React.useMemo(() => {
    if (selectedRunId) {
      const exact = runs.find((r) => r.id === selectedRunId);
      if (exact) return exact;
    }
    return (
      runs.find((r) => r.status === "running" || r.status === "queued") ??
      runs.find((r) => r.status === "awaiting_approval") ??
      runs[0] ??
      null
    );
  }, [runs, selectedRunId]);

  const pendingReviewCount = React.useMemo(
    () => runs.filter((r) => r.status === "awaiting_approval").length,
    [runs]
  );
  const runningCount = React.useMemo(
    () => runs.filter((r) => r.status === "running" || r.status === "queued").length,
    [runs]
  );

  const handleSubmitComposer = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      if (composerMode === "task") {
        if (!draftTitle.trim()) return;
        const ok = await postHubAction({
          action: "create_task",
          title: draftTitle.trim(),
          description: draftPrompt.trim(),
          priority: draftPriority,
          workflowPreset: draftPreset,
        });
        if (ok) {
          setDraftTitle("");
          setDraftPrompt("");
          setComposerMode("none");
          toast.success("Task added to Agent Hub Board");
        }
        return;
      }
      if (composerMode === "pipeline") {
        const promptText = draftPrompt.trim() || draftTitle.trim();
        if (!promptText) return;
        const ok = await postHubAction({
          action: "run_workflow",
          title: draftTitle.trim() || promptText.slice(0, 90),
          prompt: promptText,
          preset: draftPreset,
          autonomy: draftAutonomy,
        });
        if (ok) {
          setDraftTitle("");
          setDraftPrompt("");
          setComposerMode("none");
          toast.success("Multi-agent pipeline launched");
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  return {
    selectedWsId, setSelectedWsId, hubModel, handleSelectHubModel, section, setSection,
    tasks, runs, metrics, selectedRunId, setSelectedRunId, loading, loadError, busyRunIds,
    submitting, composerMode, setComposerMode, draftTitle, setDraftTitle, draftPrompt, setDraftPrompt,
    draftPreset, setDraftPreset, draftPriority, setDraftPriority, draftAutonomy, setDraftAutonomy,
    currentWorkspace, effectiveLocalCwd, effectiveFolderLabel, fetchHubState, postHubAction,
    heroRun, pendingReviewCount, runningCount, handleSubmitComposer,
  };
}
