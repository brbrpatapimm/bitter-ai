"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  Activity,
  ArrowUpRight,
  FolderOpen,
  GitBranch,
  GitMerge,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SmoothScrollArea } from "@/components/ui/smooth-scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AgentHubDeck } from "@/components/app/agent-hub-deck";
import { AgentHubReview } from "@/components/app/agent-hub-review";
import { ModelSelector } from "@/components/app/model-selector/model-selector";
import type { AvailableModel } from "@/lib/models";
import type {
  BackgroundAgentSession,
  ConversationData,
  EngineeringHealthMetrics,
  EngineeringTaskData,
  EngineeringTaskPriority,
  EngineeringTaskStatus,
  WorkflowAutonomy,
  WorkflowPreset,
  WorkflowRunData,
  WorkspaceData,
} from "@/lib/types";

interface AgentsPaneProps {
  sessions: BackgroundAgentSession[];
  workspaces: WorkspaceData[];
  activeWorkspaceId: string;
  defaultLocalCwd?: string | null;
  models?: AvailableModel[];
  selectedModel?: string;
  conversations: ConversationData[];
  onSelectWorkspaceFolder?: (workspaceId: string) => Promise<void> | void;
  onOpenModelSettings?: () => void;
  onOpenCustomProviderSettings?: () => void;
  onLaunchBackgroundAgent: (
    workspaceId: string,
    prompt: string,
    useWorktree?: boolean
  ) => void;
  onOpenSession: (session: BackgroundAgentSession) => void;
  onStopSession: (key: string) => void;
  onDismissSession: (key: string) => void;
  onMergeWorktree?: (key: string) => Promise<void>;
  onDiscardWorktree?: (key: string) => Promise<void>;
  onSelectConversation: (conversationId: string) => void;
}

type HubSection = "overview" | "board" | "review" | "metrics" | "background";

const PRESET_LABELS: Record<WorkflowPreset, string> = {
  build_review_verify: "Build -> Review -> Verify",
  plan_build_review: "Plan -> Build -> Review",
  parallel_slices: "Parallel Worktree Slices",
  deep_audit: "Deep Audit (Read-Only)",
};

const BOARD_COLUMNS: Array<{
  key: EngineeringTaskStatus;
  label: string;
  dotClass: string;
}> = [
  { key: "backlog", label: "Backlog", dotClass: "bg-zinc-500" },
  { key: "in_progress", label: "Running", dotClass: "bg-[#8fa9c7]" },
  { key: "in_review", label: "In Review", dotClass: "bg-[#d6b277]" },
  { key: "done", label: "Done", dotClass: "bg-[#8ab89d]" },
];

function formatElapsed(startedAt: number, finishedAt?: number | null): string {
  const secs = Math.max(0, Math.floor(((finishedAt ?? Date.now()) - startedAt) / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

export function AgentsPane({
  sessions,
  workspaces,
  activeWorkspaceId,
  defaultLocalCwd = null,
  models = [],
  selectedModel = "smartest",
  onSelectWorkspaceFolder,
  onOpenModelSettings,
  onOpenCustomProviderSettings,
  onLaunchBackgroundAgent,
  onOpenSession,
  onStopSession,
  onDismissSession,
  onMergeWorktree,
  onDiscardWorktree,
}: AgentsPaneProps) {
  const [selectedWsId, setSelectedWsId] = React.useState(
    activeWorkspaceId || workspaces[0]?.id || ""
  );
  const [hubModel, setHubModel] = React.useState<string>(() => {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem("bitter_agent_hub_model");
      if (saved && saved.trim()) return saved.trim();
    }
    return selectedModel || "smartest";
  });
  const handleSelectHubModel = React.useCallback((next: string) => {
    setHubModel(next);
    try {
      window.localStorage.setItem("bitter_agent_hub_model", next);
    } catch {
      // Ignore storage quota issues
    }
  }, []);
  const [section, setSection] = React.useState<HubSection>("overview");
  const [tasks, setTasks] = React.useState<EngineeringTaskData[]>([]);
  const [runs, setRuns] = React.useState<WorkflowRunData[]>([]);
  const [metrics, setMetrics] = React.useState<EngineeringHealthMetrics | null>(null);
  const [selectedRunId, setSelectedRunId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [busyRunIds, setBusyRunIds] = React.useState<Set<string>>(() => new Set());
  const [submitting, setSubmitting] = React.useState(false);

  // Monotonic request sequence + AbortController prevents stale GET polls / workspace switches from overwriting fresh state
  const requestSeqRef = React.useRef(0);
  const fetchAbortRef = React.useRef<AbortController | null>(null);
  const inFlightPostsRef = React.useRef(0);

  // Quick composers (New Task / New Pipeline)
  const [composerMode, setComposerMode] = React.useState<"none" | "task" | "pipeline">("none");
  const [draftTitle, setDraftTitle] = React.useState("");
  const [draftPrompt, setDraftPrompt] = React.useState("");
  const [draftPreset, setDraftPreset] = React.useState<WorkflowPreset>("build_review_verify");
  const [draftPriority, setDraftPriority] = React.useState<EngineeringTaskPriority>("p1");
  const [draftAutonomy, setDraftAutonomy] = React.useState<WorkflowAutonomy>("semi_auto");

  // Legacy single-agent background launcher
  const [bgPrompt, setBgPrompt] = React.useState("");
  const [bgUseWorktree, setBgUseWorktree] = React.useState(true);

  // Follow parent activeWorkspaceId changes without overriding manual dropdown selection
  React.useEffect(() => {
    if (activeWorkspaceId) {
      setSelectedWsId(activeWorkspaceId);
    }
  }, [activeWorkspaceId]);

  // Ensure a valid workspace is selected once workspaces load or if current workspace is removed
  React.useEffect(() => {
    setSelectedWsId((cur) =>
      cur && workspaces.some((w) => w.id === cur) ? cur : workspaces[0]?.id || ""
    );
  }, [workspaces]);

  // Clear selected run when switching workspaces so Hero Deck always reflects the active workspace
  React.useEffect(() => {
    setSelectedRunId(null);
  }, [selectedWsId]);

  const currentWorkspace = React.useMemo(
    () => workspaces.find((w) => w.id === selectedWsId) ?? workspaces[0] ?? null,
    [workspaces, selectedWsId]
  );

  // Match Chat/Overview behavior: use workspace's linked local_path, falling back to active desktop defaultLocalCwd
  const effectiveLocalCwd = React.useMemo(
    () => currentWorkspace?.local_path || defaultLocalCwd || null,
    [currentWorkspace?.local_path, defaultLocalCwd]
  );

  const effectiveFolderLabel = React.useMemo(() => {
    if (!effectiveLocalCwd) return null;
    const parts = effectiveLocalCwd.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || effectiveLocalCwd;
  }, [effectiveLocalCwd]);

  const fetchHubState = React.useCallback(
    async (silent = false) => {
      if (!selectedWsId) return;
      // Never let a background poll race against an in-flight POST mutation and drop its response snapshot
      if (silent && inFlightPostsRef.current > 0) return;
      fetchAbortRef.current?.abort();
      const ac = new AbortController();
      fetchAbortRef.current = ac;
      const mySeq = ++requestSeqRef.current;

      if (!silent) setLoading(true);
      try {
        const params = new URLSearchParams({ workspaceId: selectedWsId, windowDays: "7" });
        if (effectiveLocalCwd) {
          params.set("localCwd", effectiveLocalCwd);
        }
        const res = await fetch(`/api/engineering?${params.toString()}`, {
          signal: ac.signal,
        });
        if (mySeq !== requestSeqRef.current) return;
        if (!res.ok) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          setLoadError(errBody?.error || `Failed to load Agent Hub (${res.status})`);
          return;
        }
        const data = (await res.json()) as {
          tasks?: EngineeringTaskData[];
          runs?: WorkflowRunData[];
          metrics?: EngineeringHealthMetrics;
        };
        if (mySeq !== requestSeqRef.current) return;
        setLoadError(null);
        if (Array.isArray(data.tasks)) setTasks(data.tasks);
        if (Array.isArray(data.runs)) setRuns(data.runs);
        if (data.metrics) setMetrics(data.metrics);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (mySeq === requestSeqRef.current && !silent) {
          setLoadError("Unable to reach Agent Hub backend.");
        }
      } finally {
        if (!silent && mySeq === requestSeqRef.current) setLoading(false);
      }
    },
    [selectedWsId, effectiveLocalCwd]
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

  // Poll only while a workflow is actively running/queued (0 idle CPU overhead)
  React.useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = window.setInterval(() => {
      void fetchHubState(true);
    }, 3500);
    return () => window.clearInterval(timer);
  }, [hasActiveRuns, fetchHubState]);

  const postHubAction = React.useCallback(
    async (payload: Record<string, unknown>, runKey?: string): Promise<boolean> => {
      if (runKey) {
        setBusyRunIds((prev) => {
          const next = new Set(prev);
          next.add(runKey);
          return next;
        });
      }
      // Abort any in-flight GET poll and bump sequence so older polls cannot overwrite this mutation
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
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          message?: string;
          error?: string;
          tasks?: EngineeringTaskData[];
          runs?: WorkflowRunData[];
          run?: WorkflowRunData;
          metrics?: EngineeringHealthMetrics;
        } | null;

        if (mySeq === requestSeqRef.current) {
          if (data?.tasks) setTasks(data.tasks);
          if (data?.runs) setRuns(data.runs);
          if (data?.metrics) setMetrics(data.metrics);
          if (data?.run?.id) setSelectedRunId(data.run.id);
        }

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
        if (runKey) {
          setBusyRunIds((prev) => {
            const next = new Set(prev);
            next.delete(runKey);
            return next;
          });
        }
      }
    },
    [selectedWsId, currentWorkspace, effectiveLocalCwd, hubModel]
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

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 px-5 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-sm font-semibold tracking-tight text-foreground">Agent Hub</h1>
          <Select value={selectedWsId} onValueChange={setSelectedWsId}>
            <SelectTrigger className="h-7 w-[170px] border-border bg-secondary/40 text-xs">
              <SelectValue placeholder="Workspace" />
            </SelectTrigger>
            <SelectContent>
              {workspaces.map((ws) => (
                <SelectItem key={ws.id} value={ws.id} className="text-xs">
                  {ws.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {onSelectWorkspaceFolder && selectedWsId && (
            <button
              type="button"
              onClick={() => void onSelectWorkspaceFolder(selectedWsId)}
              title={
                effectiveLocalCwd
                  ? `Target folder: ${effectiveLocalCwd} (click to change)`
                  : "Click to link a local project folder for this workspace"
              }
              className={cn(
                "inline-flex h-7 max-w-[200px] items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors",
                currentWorkspace?.local_path
                  ? "border-border/70 bg-secondary/20 text-muted-foreground hover:bg-secondary/50 hover:text-foreground"
                  : "border-border bg-secondary/40 text-foreground/85 hover:bg-secondary/70"
              )}
            >
              <FolderOpen className="size-3 shrink-0" />
              <span className="truncate font-mono">
                {effectiveFolderLabel || "Link folder..."}
              </span>
            </button>
          )}
          {metrics?.repo.isGitRepo && metrics.repo.branch && (
            <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-secondary/20 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
              <GitBranch className="size-3" />
              {metrics.repo.branch}
              {metrics.repo.activeWorktrees > 0
                ? ` · ${metrics.repo.activeWorktrees} wt`
                : ""}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {models.length > 0 && (
            <ModelSelector
              value={hubModel}
              models={models}
              onChange={handleSelectHubModel}
              onOpenGatewaySettings={onOpenModelSettings}
              onOpenCustomProviderSettings={onOpenCustomProviderSettings}
              side="bottom"
              align="end"
              triggerClassName="h-7 border border-border bg-secondary/40 text-foreground/90 hover:bg-secondary/70"
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void fetchHubState(false)}
            className="h-7 w-7 p-0 text-muted-foreground"
            title="Refresh Agent Hub"
          >
            <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setComposerMode((m) => (m === "task" ? "none" : "task"))
            }
            className="h-7 gap-1.5 text-xs"
          >
            <Plus className="size-3.5" />
            New Task
          </Button>
          <Button
            size="sm"
            onClick={() =>
              setComposerMode((m) => (m === "pipeline" ? "none" : "pipeline"))
            }
            className="h-7 gap-1.5 bg-secondary text-xs text-foreground hover:bg-secondary/80"
          >
            <Play className="size-3" />
            New Pipeline
          </Button>
        </div>
      </div>

      {/* Inline Task / Pipeline Composer */}
      {composerMode !== "none" && (
        <div className="border-b border-border/70 bg-card/50 px-5 py-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-foreground">
              {composerMode === "pipeline"
                ? "Launch Multi-Agent Workflow Pipeline"
                : "Create Engineering Board Task"}
            </span>
            <button
              type="button"
              onClick={() => setComposerMode("none")}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
          <div className="mt-2.5 grid gap-2">
            <input
              type="text"
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              placeholder={
                composerMode === "pipeline"
                  ? "Pipeline title (optional)..."
                  : "Task title (e.g. Fix SQLite lock timeout in prompt queue)..."
              }
              className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
            />
            <textarea
              value={draftPrompt}
              onChange={(e) => setDraftPrompt(e.target.value)}
              rows={2}
              placeholder="Scope, files, acceptance criteria, or instructions..."
              className="rounded-md border border-border bg-background px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-foreground/20"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={draftPreset}
                  onValueChange={(v) => setDraftPreset(v as WorkflowPreset)}
                >
                  <SelectTrigger className="h-7 w-[205px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(PRESET_LABELS) as WorkflowPreset[]).map((p) => (
                      <SelectItem key={p} value={p} className="text-xs">
                        {PRESET_LABELS[p]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {composerMode === "task" ? (
                  <Select
                    value={draftPriority}
                    onValueChange={(v) => setDraftPriority(v as EngineeringTaskPriority)}
                  >
                    <SelectTrigger className="h-7 w-[92px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="p0" className="text-xs">P0 Urgent</SelectItem>
                      <SelectItem value="p1" className="text-xs">P1 Normal</SelectItem>
                      <SelectItem value="p2" className="text-xs">P2 Low</SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <Select
                    value={draftAutonomy}
                    onValueChange={(v) => setDraftAutonomy(v as WorkflowAutonomy)}
                  >
                    <SelectTrigger className="h-7 w-[198px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="semi_auto" className="text-xs">Semi-Auto (Merge Gate)</SelectItem>
                      <SelectItem value="full_auto" className="text-xs">Full Auto (Auto-Merge)</SelectItem>
                    </SelectContent>
                  </Select>
                )}
                {composerMode === "pipeline" && models.length > 0 && (
                  <ModelSelector
                    value={hubModel}
                    models={models}
                    onChange={handleSelectHubModel}
                    onOpenGatewaySettings={onOpenModelSettings}
                    onOpenCustomProviderSettings={onOpenCustomProviderSettings}
                    side="bottom"
                    align="start"
                    triggerClassName="h-7 border border-border bg-background text-foreground/90 hover:bg-secondary/60"
                  />
                )}
              </div>
              <Button
                size="sm"
                disabled={submitting}
                onClick={() => void handleSubmitComposer()}
                className="h-7 text-xs"
              >
                {composerMode === "pipeline" ? "Launch Pipeline" : "Add to Board"}
              </Button>
            </div>
          </div>
        </div>
      )}

      <SmoothScrollArea className="flex-1 min-h-0">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-5 py-4">
          {loadError && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#cf8a92]/35 bg-[#cf8a92]/10 px-3 py-2 text-xs text-[#cf8a92]">
              <span>{loadError}</span>
              <button
                type="button"
                onClick={() => void fetchHubState(false)}
                className="underline underline-offset-2"
              >
                Retry
              </button>
            </div>
          )}

          {/* HERO: 03 · Pipeline-First Command Deck */}
          <AgentHubDeck
            run={heroRun}
            busyRunIds={busyRunIds}
            onApproveMerge={(id) => void postHubAction({ action: "approve_merge", runId: id }, id)}
            onRequestChanges={(id, fb) =>
              postHubAction({ action: "request_changes", runId: id, feedback: fb }, id)
            }
            onDiscard={(id) => void postHubAction({ action: "discard_workflow", runId: id }, id)}
            onDelete={(id) => void postHubAction({ action: "delete_workflow", runId: id }, id)}
            onStop={(id) => void postHubAction({ action: "stop_workflow", runId: id }, id)}
            onConvertAuditToTasks={(id) =>
              void postHubAction({ action: "convert_audit_to_tasks", runId: id }, id)
            }
            onOpenNewPipeline={() => setComposerMode("pipeline")}
            onOpenReviewTab={() => setSection("review")}
          />

          {/* Lower Workspace Sub-Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
            <div className="inline-flex rounded-lg border border-border bg-card/50 p-0.5">
              {(
                [
                  { id: "overview", label: "Overview", count: runs.length },
                  { id: "board", label: "Board", count: tasks.length },
                  { id: "review", label: "Review", count: pendingReviewCount, amber: true },
                  { id: "metrics", label: "Metrics" },
                  { id: "background", label: "Background", count: sessions.length },
                ] as Array<{ id: HubSection; label: string; count?: number; amber?: boolean }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSection(tab.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                    section === tab.id
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === "number" && tab.count > 0 && (
                    <span
                      className={cn(
                        "rounded px-1 font-mono text-[10px]",
                        tab.amber
                          ? "bg-[#d6b277]/15 text-[#d6b277]"
                          : "bg-background/70 text-muted-foreground"
                      )}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 font-mono text-[11px] text-muted-foreground">
              {runningCount > 0 && (
                <span className="inline-flex items-center gap-1.5 text-[#8fa9c7]">
                  <Loader2 className="size-3 animate-spin" />
                  {runningCount} active
                </span>
              )}
              <span>7d success: {metrics?.agent.turnSuccessRate ?? 100}%</span>
            </div>
          </div>

          {/* SECTION 1: Overview (Default Ref 03 Lower Split: Pipeline & Task Queue + Repo Health Pulse) */}
          {section === "overview" && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.35fr_1fr]">
              {/* Left: Recent Pipelines + Backlog Queue */}
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Pipelines &amp; Task Queue
                  </span>
                  <button
                    type="button"
                    onClick={() => setSection("board")}
                    className="text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    Open full Board &rarr;
                  </button>
                </div>

                {runs.slice(0, 5).map((r) => (
                  <div
                    key={r.id}
                    onClick={() => setSelectedRunId(r.id)}
                    className={cn(
                      "flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 transition-colors",
                      heroRun?.id === r.id
                        ? "border-foreground/20 bg-card"
                        : "border-border/70 bg-card/40 hover:bg-card/70"
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">{r.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[10.5px] text-muted-foreground">
                        <span>{r.preset}</span>
                        <span>· {formatElapsed(r.startedAt, r.finishedAt)}</span>
                        {r.changedFiles.length > 0 && <span>· {r.changedFiles.length} files</span>}
                      </div>
                    </div>
                    <Badge
                      variant="outline"
                      className={cn(
                        "shrink-0 text-[10.5px]",
                        r.status === "awaiting_approval"
                          ? "border-[#d6b277]/35 bg-[#d6b277]/10 text-[#d6b277]"
                          : r.status === "merged"
                            ? "border-[#8ab89d]/35 bg-[#8ab89d]/10 text-[#8ab89d]"
                            : r.status === "running"
                              ? "border-[#8fa9c7]/35 bg-[#8fa9c7]/10 text-[#8fa9c7]"
                              : r.status === "failed"
                                ? "border-[#cf8a92]/35 bg-[#cf8a92]/10 text-[#cf8a92]"
                                : "text-muted-foreground"
                      )}
                    >
                      {r.status === "awaiting_approval" ? "Merge Gate" : r.status}
                    </Badge>
                  </div>
                ))}

                {tasks
                  .filter((t) => t.status === "backlog" || t.status === "blocked")
                  .slice(0, 4)
                  .map((t) => (
                    <div
                      key={t.id}
                      className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/30 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground/90">
                            {t.title}
                          </span>
                          {t.status === "blocked" && (
                            <span className="shrink-0 rounded border border-[#cf8a92]/35 bg-[#cf8a92]/10 px-1 py-0.2 font-mono text-[9.5px] text-[#cf8a92]">
                              blocked
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                          {t.priority.toUpperCase()} · {t.workflowPreset}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyRunIds.has(t.id)}
                        onClick={() =>
                          void postHubAction(
                            {
                              action: "run_workflow",
                              taskId: t.id,
                              preset: t.workflowPreset,
                            },
                            t.id
                          )
                        }
                        className="h-6 gap-1 px-2 text-[11px]"
                      >
                        <Play className="size-2.5" />
                        Run
                      </Button>
                    </div>
                  ))}

                {runs.length === 0 && tasks.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border/70 px-4 py-8 text-center text-xs text-muted-foreground">
                    Create a task or launch a pipeline to orchestrate Implement &rarr; Review &rarr; Auto-Fix &rarr; Verify.
                  </div>
                )}
              </div>

              {/* Right: Repo & Agent Health Pulse (7d) */}
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Repo &amp; Agent Health Pulse (7d)
                  </span>
                  <button
                    type="button"
                    onClick={() => setSection("metrics")}
                    className="text-[11px] text-muted-foreground hover:text-foreground"
                  >
                    Details &rarr;
                  </button>
                </div>

                <div className="rounded-xl border border-border bg-card/50 p-4">
                  <div className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Turn Success Rate</span>
                      <span className="font-mono font-medium text-[#8ab89d]">
                        {metrics?.agent.turnSuccessRate ?? 100}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">First-Pass Verification</span>
                      <span className="font-mono font-medium text-foreground">
                        {metrics?.agent.firstPassVerifyRate ?? 100}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Pre-Merge Bugs Caught</span>
                      <span className="font-mono font-medium text-foreground">
                        {metrics?.board.bugsCaughtByReviewer ?? 0}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Pending Merge Reviews</span>
                      <span className="font-mono font-medium text-[#d6b277]">
                        {pendingReviewCount}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Isolated Worktrees</span>
                      <span className="font-mono font-medium text-foreground">
                        {metrics?.repo.activeWorktrees ?? 0} active
                        {(metrics?.repo.staleWorktrees ?? 0) > 0
                          ? ` (${metrics?.repo.staleWorktrees} stale)`
                          : ""}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Working Tree</span>
                      <span className="font-mono text-muted-foreground">
                        {!metrics?.repo.isGitRepo
                          ? "Not a Git repo"
                          : metrics.repo.dirtyFileCount === 0
                            ? "Clean"
                            : `${metrics.repo.dirtyFileCount} modified`}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SECTION 2: 4-Column Kanban Board */}
          {section === "board" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
              {BOARD_COLUMNS.map((col) => {
                const colTasks = tasks.filter((t) =>
                  col.key === "backlog"
                    ? t.status === "backlog" || t.status === "blocked"
                    : t.status === col.key
                );
                return (
                  <div
                    key={col.key}
                    className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card/30 p-3"
                  >
                    <div className="flex items-center justify-between pb-1">
                      <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
                        <span className={cn("size-1.5 rounded-full", col.dotClass)} />
                        {col.label}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {colTasks.length}
                      </span>
                    </div>

                    {colTasks.map((task) => {
                      const linkedRun = task.activeRunId
                        ? runs.find((r) => r.id === task.activeRunId)
                        : null;
                      return (
                        <div
                          key={task.id}
                          className="flex flex-col gap-2 rounded-lg border border-border bg-card/80 p-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                              <span className="text-xs font-medium leading-snug text-foreground">
                                {task.title}
                              </span>
                              {task.status === "blocked" && (
                                <span className="rounded border border-[#cf8a92]/35 bg-[#cf8a92]/10 px-1 py-0.2 font-mono text-[9.5px] text-[#cf8a92]">
                                  blocked
                                </span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void postHubAction({ action: "delete_task", id: task.id })
                              }
                              className="shrink-0 text-muted-foreground/60 hover:text-foreground"
                              title="Delete task"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                          {task.description && (
                            <p className="line-clamp-2 text-[11px] text-muted-foreground">
                              {task.description}
                            </p>
                          )}
                          <div className="flex items-center justify-between gap-1.5 pt-0.5">
                            <span className="rounded border border-border/70 bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                              {task.priority.toUpperCase()} · {task.workflowPreset}
                            </span>
                            <div className="flex items-center gap-1">
                              {(task.status === "backlog" || task.status === "blocked") && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busyRunIds.has(task.id)}
                                  onClick={() =>
                                    void postHubAction(
                                      {
                                        action: "run_workflow",
                                        taskId: task.id,
                                        preset: task.workflowPreset,
                                      },
                                      task.id
                                    )
                                  }
                                  className="h-6 gap-1 px-2 text-[10.5px]"
                                >
                                  <Play className="size-2.5" />
                                  Run
                                </Button>
                              )}
                              {task.status === "in_review" && linkedRun && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => {
                                    setSelectedRunId(linkedRun.id);
                                    setSection("review");
                                  }}
                                  className="h-6 border-[#d6b277]/35 bg-[#d6b277]/10 px-2 text-[10.5px] text-[#d6b277]"
                                >
                                  Review
                                </Button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    {colTasks.length === 0 && (
                      <div className="rounded-lg border border-dashed border-border/50 px-2 py-5 text-center text-[11px] text-muted-foreground/70">
                        Empty
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* SECTION 3: Merge Review Queue */}
          {section === "review" && (
            <AgentHubReview
              runs={runs}
              busyRunIds={busyRunIds}
              onApproveMerge={(id) =>
                void postHubAction({ action: "approve_merge", runId: id }, id)
              }
              onRequestChanges={(id, fb) =>
                postHubAction({ action: "request_changes", runId: id, feedback: fb }, id)
              }
              onDiscard={(id) =>
                void postHubAction({ action: "discard_workflow", runId: id }, id)
              }
              onConvertAuditToTasks={(id) =>
                void postHubAction({ action: "convert_audit_to_tasks", runId: id }, id)
              }
            />
          )}

          {/* SECTION 4: Repo Health & Agent Performance Metrics */}
          {section === "metrics" && (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-border bg-card/50 p-4">
                  <div className="text-[11px] text-muted-foreground">Turn Success Rate (7d)</div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-foreground">
                    {metrics?.agent.turnSuccessRate ?? 100}%
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {metrics?.agent.totalTurns ?? 0} total turns recorded
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card/50 p-4">
                  <div className="text-[11px] text-muted-foreground">First-Pass Verification</div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-foreground">
                    {metrics?.agent.firstPassVerifyRate ?? 100}%
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    Loop/cap guard rate: {metrics?.agent.loopBreakerRate ?? 0}%
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card/50 p-4">
                  <div className="text-[11px] text-muted-foreground">Workflows Merged</div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-foreground">
                    {metrics?.board.mergedRuns ?? 0}
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {metrics?.board.bugsCaughtByReviewer ?? 0} crit/high findings caught
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card/50 p-4">
                  <div className="text-[11px] text-muted-foreground">Worktree Hygiene</div>
                  <div className="mt-1 font-mono text-2xl font-semibold text-foreground">
                    {metrics?.repo.activeWorktrees ?? 0}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>{metrics?.repo.staleWorktrees ?? 0} stale</span>
                    {(metrics?.repo.staleWorktrees ?? 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => void postHubAction({ action: "prune_worktrees" })}
                        className="text-foreground underline underline-offset-2"
                      >
                        Prune
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {metrics && metrics.agent.topModifiedFiles.length > 0 && (
                <div className="rounded-xl border border-border bg-card/50 p-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <Activity className="size-3.5 text-muted-foreground" />
                    Code Churn Hotspots (7d)
                  </div>
                  <div className="mt-3 space-y-2">
                    {metrics.agent.topModifiedFiles.map((f) => (
                      <div
                        key={f.path}
                        className="flex items-center justify-between font-mono text-xs"
                      >
                        <span className="truncate text-muted-foreground">{f.path}</span>
                        <span className="shrink-0 text-foreground">{f.touches} edits</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SECTION 5: Classic Single-Agent Background Sessions (Full Legacy Preservation) */}
          {section === "background" && (
            <div className="flex flex-col gap-3">
              <div className="rounded-xl border border-border bg-card/50 p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={bgPrompt}
                    onChange={(e) => setBgPrompt(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && bgPrompt.trim() && selectedWsId) {
                        onLaunchBackgroundAgent(selectedWsId, bgPrompt.trim(), bgUseWorktree);
                        setBgPrompt("");
                      }
                    }}
                    placeholder="Launch quick single background agent..."
                    className="h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                  <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={bgUseWorktree}
                      onChange={(e) => setBgUseWorktree(e.target.checked)}
                    />
                    Git worktree
                  </label>
                  <Button
                    size="sm"
                    disabled={!bgPrompt.trim() || !selectedWsId}
                    onClick={() => {
                      onLaunchBackgroundAgent(selectedWsId, bgPrompt.trim(), bgUseWorktree);
                      setBgPrompt("");
                    }}
                    className="h-8 text-xs"
                  >
                    Launch
                  </Button>
                </div>
              </div>

              {sessions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/70 px-4 py-8 text-center text-xs text-muted-foreground">
                  <Layers className="mx-auto size-5 text-muted-foreground/60" />
                  <p className="mt-2">No background agent sessions running.</p>
                </div>
              ) : (
                sessions.map((s) => (
                  <div
                    key={s.key}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/50 px-3.5 py-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {s.title}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {s.status}
                        </Badge>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <FolderOpen className="size-3" />
                          {s.workspaceName}
                        </span>
                        <span>· {s.latestStep}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {s.worktreeState === "active" && onMergeWorktree && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void onMergeWorktree(s.key)}
                          className="h-7 gap-1 text-xs"
                        >
                          <GitMerge className="size-3" />
                          Merge
                        </Button>
                      )}
                      {s.worktreeState === "active" && onDiscardWorktree && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void onDiscardWorktree(s.key)}
                          className="h-7 text-xs text-muted-foreground"
                        >
                          Discard
                        </Button>
                      )}
                      {s.status === "running" && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onStopSession(s.key)}
                          className="h-7 text-xs"
                        >
                          <Square className="size-3" />
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onOpenSession(s)}
                        className="h-7 gap-1 text-xs"
                      >
                        Open
                        <ArrowUpRight className="size-3" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onDismissSession(s.key)}
                        className="h-7 px-1.5 text-muted-foreground"
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </SmoothScrollArea>
    </div>
  );
}
