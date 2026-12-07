"use client";

import * as React from "react";
import {
  Activity,
  AlertCircle,
  ArrowUpCircle,
  Brain,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Minimize2,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import type { SkillUsedEntry } from "@/lib/types";

interface WorkspaceHealthSnapshot {
  available: boolean;
  cwd?: string;
  languages?: string[];
  packageManager?: string | null;
  branch?: string | null;
  dirtyCount?: number;
  changedFiles?: string[];
  lastCommit?: string | null;
}

export interface OverviewModifiedFile {
  path: string;
  name: string;
  dir?: string;
  status?: string;
}

export interface OverviewUploadItem {
  id: string;
  name: string;
  kind: string;
  subtitle?: string;
}

export interface OverviewSubagentItem {
  id: string;
  role: string;
  prompt: string;
  status: "running" | "done" | "failed";
  summary?: string;
  stepsCount: number;
  durationMs?: number;
  autoSpawned?: boolean;
  conversationTitle?: string;
}

export interface LiveContextStats {
  usedChars: number;
  maxChars: number;
  estTokens: number;
  maxTokens: number;
  usagePct: number;
  level: "ok" | "warm" | "critical";
}

export interface LiveIntelligenceEvent {
  id: string;
  kind: "fast_scout" | "critic" | "compaction" | "tournament" | "lsp" | "memory";
  label: string;
  detail?: string;
  ts: number;
}

interface IntelligenceSnapshot {
  ok: boolean;
  version: string;
  repoScope: string | null;
  repoRules: Array<{
    id: string;
    topicKey: string;
    content: string;
    hitCount: number;
    confidence: number;
    updatedAt: number;
  }>;
  traces: Array<{
    turnId: string;
    turnMode: string;
    startedAt: string;
    durationMs: number;
    modelUsed: string;
    outcome: string;
    stepsCount: number;
    toolsCount: number;
    recoveredErrors: number;
    unrecoveredErrors: number;
    guardsTriggered: string[];
  }>;
  doctorChecks: Array<{ id: string; label: string; ok: boolean; detail: string }>;
  update: {
    latestVersion: string | null;
    releaseUrl: string | null;
    hasUpdate: boolean;
  };
  memory?: {
    rssMb: number;
    heapUsedMb: number;
    readCacheFiles: number;
    activeTsLsp: number;
  };
  localLlm?: {
    localOnlyPrivacyMode: boolean;
    onlineEngines: Array<{ kind: string; name: string; modelCount: number; latencyMs: number }>;
    totalLocalModels: number;
    totalRamGb: number;
  };
}

interface OverviewPanelProps {
  modifiedFiles: OverviewModifiedFile[];
  uploads: OverviewUploadItem[];
  skillsUsed: SkillUsedEntry[];
  subagents?: OverviewSubagentItem[];
  localCwd?: string | null;
  workspaceId?: string;
  liveContextStats?: LiveContextStats | null;
  liveIntelligenceEvents?: LiveIntelligenceEvent[];
  onSelectModifiedFile?: (filePath: string) => void;
  onQuickPrompt?: (prompt: string) => void;
  onOpenFiles?: () => void;
  onInsertPrompt?: (prompt: string) => void;
}

export function buildPathDisplay(filePath: string): { name: string; dir?: string } {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length === 0) {
    return { name: filePath };
  }
  const name = parts[parts.length - 1] || filePath;
  const dirParts = parts.slice(0, -1);
  const dir =
    dirParts.length > 3
      ? `…/${dirParts.slice(-2).join("/")}`
      : dirParts.length > 0
        ? dirParts.join("/")
        : undefined;
  return { name, dir };
}

function getFolderLabel(cwd?: string | null): string {
  if (!cwd) return "Workspace";
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cwd;
}

function formatStatusMeta(status?: string): { label: string; dotClass: string } {
  if (!status || status === "pending") {
    return { label: "Pending", dotClass: "bg-amber-400" };
  }
  if (status === "applied") {
    return { label: "Saved", dotClass: "bg-emerald-400" };
  }
  if (status === "rejected") {
    return { label: "Skipped", dotClass: "bg-muted-foreground/60" };
  }
  return {
    label: status.charAt(0).toUpperCase() + status.slice(1),
    dotClass: "bg-muted-foreground",
  };
}

export function OverviewPanel({
  modifiedFiles,
  uploads,
  skillsUsed,
  subagents = [],
  localCwd,
  workspaceId,
  liveContextStats = null,
  liveIntelligenceEvents = [],
  onSelectModifiedFile,
  onQuickPrompt,
  onOpenFiles,
  onInsertPrompt,
}: OverviewPanelProps) {
  const [health, setHealth] = React.useState<WorkspaceHealthSnapshot | null>(null);
  const [loadingHealth, setLoadingHealth] = React.useState(false);
  const [expandedSubagents, setExpandedSubagents] = React.useState<Record<string, boolean>>({});
  const [intel, setIntel] = React.useState<IntelligenceSnapshot | null>(null);
  const [showRules, setShowRules] = React.useState(false);
  const [showDoctor, setShowDoctor] = React.useState(false);
  const [deletingRuleId, setDeletingRuleId] = React.useState<string | null>(null);
  const [trimmingRam, setTrimmingRam] = React.useState(false);
  const [togglingPrivacy, setTogglingPrivacy] = React.useState(false);
  const runningSubagentsCount = React.useMemo(
    () => subagents.filter((a) => a.status === "running").length,
    [subagents]
  );

  const fetchIntel = React.useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (localCwd) qs.set("cwd", localCwd);
      if (workspaceId) qs.set("workspaceId", workspaceId);
      const res = await fetch(`/api/intelligence?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as IntelligenceSnapshot;
      if (data?.ok) setIntel(data);
    } catch {
      // Non-fatal
    }
  }, [localCwd, workspaceId]);

  React.useEffect(() => {
    void fetchIntel();
  }, [fetchIntel]);

  const handleDeleteRule = async (ruleId: string) => {
    setDeletingRuleId(ruleId);
    try {
      const res = await fetch(`/api/intelligence?id=${encodeURIComponent(ruleId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setIntel((prev) =>
          prev
            ? { ...prev, repoRules: prev.repoRules.filter((r) => r.id !== ruleId) }
            : prev
        );
      }
    } finally {
      setDeletingRuleId(null);
    }
  };

  const handleTrimRam = async () => {
    setTrimmingRam(true);
    try {
      await fetch("/api/intelligence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "trim_memory" }),
      });
      await fetchIntel();
    } finally {
      setTrimmingRam(false);
    }
  };

  const handleTogglePrivacyMode = async () => {
    if (!intel?.localLlm) return;
    setTogglingPrivacy(true);
    try {
      await fetch("/api/local-llm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          localOnlyPrivacyMode: !intel.localLlm.localOnlyPrivacyMode,
        }),
      });
      await fetchIntel();
    } finally {
      setTogglingPrivacy(false);
    }
  };

  const fetchHealth = React.useCallback(async () => {
    if (!localCwd) {
      setHealth(null);
      return;
    }
    setLoadingHealth(true);
    try {
      const res = await fetch(
        `/api/local/workspace-health?cwd=${encodeURIComponent(localCwd)}`,
        { cache: "no-store" }
      );
      if (!res.ok) {
        setHealth(null);
        return;
      }
      const data = (await res.json()) as WorkspaceHealthSnapshot;
      setHealth(data);
    } catch {
      setHealth(null);
    } finally {
      setLoadingHealth(false);
    }
  }, [localCwd]);

  React.useEffect(() => {
    void fetchHealth();
  }, [fetchHealth]);

  const folderName = getFolderLabel(health?.cwd || localCwd);
  const dirtyCount = health?.dirtyCount ?? 0;

  return (
    <div className="h-full min-h-0 w-full flex-1 overflow-x-hidden overflow-y-auto bg-background">
      <div className="divide-y divide-border/60">
        {/* Workspace Header Strip */}
        <section className="space-y-2.5 px-4 py-3.5">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  health?.available
                    ? dirtyCount === 0
                      ? "bg-emerald-400/90"
                      : "bg-amber-400/90"
                    : "bg-muted-foreground/50"
                )}
              />
              <span
                className="truncate text-[13px] font-medium tracking-[-0.01em] text-foreground"
                title={health?.cwd || localCwd || undefined}
              >
                {folderName}
              </span>
            </div>

            {localCwd && (
              <button
                type="button"
                onClick={() => void fetchHealth()}
                disabled={loadingHealth}
                title="Refresh workspace status"
                aria-label="Refresh workspace status"
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-45"
              >
                <RefreshCw className={cn("size-3.5", loadingHealth && "animate-spin")} />
              </button>
            )}
          </div>

          {/* Inline Workspace Metadata & Compact Session Counters */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            {health?.branch && (
              <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-secondary/70 px-2 py-0.5 font-mono text-[10.5px] text-foreground/90">
                <GitBranch className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{health.branch}</span>
              </span>
            )}
            {health?.available && (
              <span className="rounded-md bg-secondary/50 px-2 py-0.5 text-[10.5px]">
                {dirtyCount === 0 ? "Clean" : `${dirtyCount} dirty`}
              </span>
            )}
            {health?.packageManager && (
              <span className="rounded-md bg-secondary/50 px-2 py-0.5 text-[10.5px]">
                {health.packageManager}
              </span>
            )}
            {health?.languages?.slice(0, 2).map((lang) => (
              <span
                key={lang}
                className="rounded-md bg-secondary/50 px-2 py-0.5 text-[10.5px]"
              >
                {lang}
              </span>
            ))}
            {!health?.available && (
              <span className="text-[11px] text-muted-foreground">
                {loadingHealth
                  ? "Checking workspace…"
                  : `${modifiedFiles.length} modified · ${skillsUsed.length} skills`}
              </span>
            )}
          </div>

          {health?.lastCommit && (
            <div
              className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground/85"
              title={health.lastCommit}
            >
              <GitCommitHorizontal className="size-3 shrink-0" />
              <span className="truncate">{health.lastCommit}</span>
            </div>
          )}
        </section>

        {/* Minimalist 2x2 Quick Actions */}
        <section className="px-4 py-3.5">
          <div className="mb-2 text-[11px] font-medium text-muted-foreground">
            Quick actions
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() =>
                onQuickPrompt?.("Verify the workspace and run the relevant checks or tests.")
              }
              disabled={!onQuickPrompt}
              className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-secondary/35 px-2.5 text-left text-xs font-medium text-foreground/90 transition-all duration-150 hover:border-border hover:bg-secondary/80 hover:text-foreground disabled:opacity-45"
            >
              <ShieldCheck className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">Verify</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onQuickPrompt?.("Review current git diff and highlight potential issues.")
              }
              disabled={!onQuickPrompt}
              className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-secondary/35 px-2.5 text-left text-xs font-medium text-foreground/90 transition-all duration-150 hover:border-border hover:bg-secondary/80 hover:text-foreground disabled:opacity-45"
            >
              <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">Review Diff</span>
            </button>
            <button
              type="button"
              onClick={() => onInsertPrompt?.("/control-device ")}
              disabled={!onInsertPrompt}
              className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-secondary/35 px-2.5 text-left text-xs font-medium text-foreground/90 transition-all duration-150 hover:border-border hover:bg-secondary/80 hover:text-foreground disabled:opacity-45"
            >
              <MonitorSmartphone className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">Control PC</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenFiles?.()}
              disabled={!onOpenFiles}
              className="flex h-9 min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-secondary/35 px-2.5 text-left text-xs font-medium text-foreground/90 transition-all duration-150 hover:border-border hover:bg-secondary/80 hover:text-foreground disabled:opacity-45"
            >
              <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">Files</span>
            </button>
          </div>
        </section>

        {/* Active Sub-Agents (Live + Recent in Session) */}
        <section className="px-4 py-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <TablerSubtaskIcon className="size-3.5" />
              <span>Sub-agents</span>
              {runningSubagentsCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-blue-500/30 bg-blue-500/10 px-1.5 py-0.2 text-[10px] font-medium text-blue-600 dark:text-[#60A5FA]">
                  <span className="size-1.5 animate-pulse rounded-full bg-blue-500 dark:bg-[#60A5FA]" />
                  <span>{runningSubagentsCount} active</span>
                </span>
              )}
            </span>
            <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
              {subagents.length}
            </span>
          </div>

          {subagents.length === 0 ? (
            <p className="text-xs text-muted-foreground/75">
              No active sub-agents in this session.
            </p>
          ) : (
            <div className="space-y-1.5">
              {subagents.map((agent) => {
                const isOpen = Boolean(expandedSubagents[agent.id]);
                const secs =
                  typeof agent.durationMs === "number"
                    ? `${(agent.durationMs / 1000).toFixed(1)}s`
                    : null;
                return (
                  <div
                    key={agent.id}
                    className={cn(
                      "overflow-hidden rounded-lg border transition-colors",
                      agent.status === "running"
                        ? "border-blue-500/35 bg-blue-500/[0.04]"
                        : "border-border/65 bg-secondary/20"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedSubagents((prev) => ({
                          ...prev,
                          [agent.id]: !prev[agent.id],
                        }))
                      }
                      className="flex w-full min-w-0 items-start gap-2 px-2.5 py-2 text-left transition-colors hover:bg-secondary/50"
                    >
                      <span className="mt-0.5 shrink-0">
                        {agent.status === "running" ? (
                          <Loader2 className="size-3.5 animate-spin text-blue-500 dark:text-[#60A5FA]" />
                        ) : agent.status === "failed" ? (
                          <AlertCircle className="size-3.5 text-destructive" />
                        ) : (
                          <CheckCircle2 className="size-3.5 text-emerald-500 dark:text-emerald-400" />
                        )}
                      </span>

                      <div className="min-w-0 flex-1 overflow-hidden">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-foreground">
                            {agent.role}
                          </span>
                          {agent.autoSpawned && (
                            <span className="shrink-0 rounded-sm border border-border bg-background/80 px-1 py-0.2 font-mono text-[9.5px] font-medium uppercase text-muted-foreground">
                              Auto
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate text-[10.5px] text-muted-foreground">
                          {agent.prompt}
                        </div>
                        {agent.conversationTitle && (
                          <div className="mt-0.5 truncate font-mono text-[10px] text-blue-600/90 dark:text-[#60A5FA]/90">
                            {agent.conversationTitle}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5 pt-0.5 text-[10.5px] text-muted-foreground">
                        {agent.status === "running" ? (
                          <span className="font-mono text-[10px] text-blue-600 dark:text-[#60A5FA]">
                            live
                          </span>
                        ) : (
                          secs && <span className="font-mono tabular-nums">{secs}</span>
                        )}
                        {isOpen ? (
                          <ChevronDown className="size-3" />
                        ) : (
                          <ChevronRight className="size-3" />
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div className="space-y-1.5 border-t border-border/60 bg-background/60 px-2.5 py-2 text-[11px]">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
                          <span>Status: {agent.status}</span>
                          {agent.stepsCount > 0 && (
                            <span>
                              · {agent.stepsCount} step{agent.stepsCount === 1 ? "" : "s"}
                            </span>
                          )}
                          {secs && <span>· {secs}</span>}
                        </div>
                        <p className="text-muted-foreground">
                          <span className="font-medium text-foreground/85">Task:</span>{" "}
                          {agent.prompt}
                        </p>
                        {agent.summary && (
                          <div
                            className={cn(
                              "max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/70 bg-card p-2 text-[11px] leading-relaxed",
                              agent.status === "failed"
                                ? "text-destructive"
                                : "text-muted-foreground"
                            )}
                          >
                            {agent.summary}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Modified Files (Flat List — Zero Clipping) */}
        <section className="px-4 py-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[11px] font-medium text-muted-foreground">
              Modified files
            </span>
            <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
              {modifiedFiles.length}
            </span>
          </div>

          {modifiedFiles.length === 0 ? (
            <p className="text-xs text-muted-foreground/75">
              No files edited in this session yet.
            </p>
          ) : (
            <div className="space-y-1">
              {modifiedFiles.map((file) => {
                const statusMeta = formatStatusMeta(file.status);
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => onSelectModifiedFile?.(file.path)}
                    title={file.path}
                    className="group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-secondary/65"
                  >
                    <FileCode2 className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
                    <div className="min-w-0 flex-1 overflow-hidden">
                      <div className="truncate text-xs font-medium text-foreground">
                        {file.name}
                      </div>
                      {file.dir && (
                        <div className="truncate font-mono text-[10.5px] text-muted-foreground/80">
                          {file.dir}
                        </div>
                      )}
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-secondary/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      <span className={cn("size-1.5 rounded-full", statusMeta.dotClass)} />
                      {statusMeta.label}
                    </span>
                    <ChevronRight className="size-3 shrink-0 text-muted-foreground/50 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground/70" />
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Captures & Uploads — only shown when present to keep Overview uncluttered */}
        {uploads.length > 0 && (
          <section className="px-4 py-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-medium text-muted-foreground">
                Captures &amp; uploads
              </span>
              <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                {uploads.length}
              </span>
            </div>
            <div className="space-y-1">
              {uploads.slice(0, 8).map((item) => (
                <div
                  key={item.id}
                  className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5"
                >
                  {item.kind === "image" ? (
                    <Camera className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <div className="min-w-0 flex-1 overflow-hidden">
                    <div className="truncate text-xs font-medium text-foreground">
                      {item.name}
                    </div>
                    {item.subtitle && (
                      <div className="truncate text-[10.5px] text-muted-foreground">
                        {item.subtitle}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Active Skills */}
        {skillsUsed.length > 0 && (
          <section className="px-4 py-3.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                <Sparkles className="size-3" />
                Active skills
              </span>
              <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                {skillsUsed.length}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {skillsUsed.map((skill) => (
                <span
                  key={skill.slug}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-secondary/40 px-2.5 py-0.5 text-[11px] text-foreground/90"
                  title={skill.sourceLabel || skill.slug}
                >
                  <span className="truncate font-medium">{skill.name}</span>
                  <span className="shrink-0 text-[9.5px] font-medium tracking-wide text-muted-foreground uppercase">
                    {skill.mode}
                  </span>
                </span>
              ))}
            </div>
          </section>
        )}

        {/* Intelligence, Context Meter, Learned Repo Rules & System Doctor (v0.2.0) */}
        <section className="space-y-3 px-4 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
              <Brain className="size-3" />
              Intelligence
              {intel?.version && (
                <span className="rounded bg-secondary/70 px-1.5 py-px font-mono text-[9.5px] text-foreground/75">
                  v{intel.version}
                </span>
              )}
            </span>
            <div className="flex items-center gap-1.5">
              {intel?.update?.hasUpdate && intel.update.releaseUrl && (
                <a
                  href={intel.update.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-500 hover:bg-emerald-500/20"
                  title={`Download Bitter AI v${intel.update.latestVersion}`}
                >
                  <ArrowUpCircle className="size-3" />
                  v{intel.update.latestVersion}
                </a>
              )}
              <button
                type="button"
                onClick={() => void fetchIntel()}
                className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
                title="Refresh intelligence telemetry"
              >
                <RefreshCw className="size-3" />
              </button>
            </div>
          </div>

          {/* Live Context Budget Meter + 1-click /compact */}
          <div className="space-y-1.5 rounded-lg border border-border/60 bg-secondary/20 px-2.5 py-2">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-muted-foreground">Context budget</span>
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-[10.5px] tabular-nums text-foreground/85">
                  {liveContextStats
                    ? `${liveContextStats.usagePct}% (${(liveContextStats.estTokens / 1000).toFixed(1)}k)`
                    : "Ready"}
                </span>
                {onQuickPrompt && (
                  <button
                    type="button"
                    onClick={() => onQuickPrompt("/compact")}
                    className="inline-flex items-center gap-1 rounded border border-border/70 bg-background/80 px-1.5 py-0.5 text-[10px] font-medium text-foreground/85 transition-colors hover:bg-secondary"
                    title="Compact long session context (/compact)"
                  >
                    <Minimize2 className="size-2.5" />
                    Compact
                  </button>
                )}
              </div>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-300",
                  liveContextStats?.level === "critical"
                    ? "bg-red-500"
                    : liveContextStats?.level === "warm"
                      ? "bg-amber-500"
                      : "bg-emerald-500/80"
                )}
                style={{ width: `${Math.max(4, liveContextStats?.usagePct ?? 4)}%` }}
              />
            </div>
          </div>

          {/* Local Offline Privacy Mode + Runtime RAM Strip (v0.3.0) */}
          {intel && (
            <div className="grid grid-cols-2 gap-1.5 text-[10.5px]">
              <button
                type="button"
                disabled={togglingPrivacy}
                onClick={() => void handleTogglePrivacyMode()}
                className={cn(
                  "flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1.5 text-left transition-colors",
                  intel.localLlm?.localOnlyPrivacyMode
                    ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-500"
                    : "border-border/60 bg-secondary/20 text-muted-foreground hover:bg-secondary/40 hover:text-foreground"
                )}
                title={
                  intel.localLlm?.localOnlyPrivacyMode
                    ? "Strict Air-Gapped Local-Only Mode ON (blocks all cloud LLMs & outbound web tools). Click to disable."
                    : `Local offline engines: ${intel.localLlm?.onlineEngines.length ?? 0} online (${intel.localLlm?.totalLocalModels ?? 0} models). Click to enforce Local-Only Privacy Mode.`
                }
              >
                <span className="inline-flex min-w-0 items-center gap-1 truncate font-medium">
                  <ShieldCheck className="size-3 shrink-0" />
                  <span className="truncate">
                    {intel.localLlm?.localOnlyPrivacyMode ? "Local-Only ON" : "Local LLMs"}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums">
                  {intel.localLlm?.totalLocalModels ?? 0}
                </span>
              </button>

              <button
                type="button"
                disabled={trimmingRam}
                onClick={() => void handleTrimRam()}
                className="flex items-center justify-between gap-1.5 rounded-lg border border-border/60 bg-secondary/20 px-2 py-1.5 text-left text-muted-foreground transition-colors hover:bg-secondary/40 hover:text-foreground"
                title="Click to release idle TypeScript LSP services, file read cache, and SQLite handles."
              >
                <span className="inline-flex min-w-0 items-center gap-1 truncate font-medium">
                  <Cpu className="size-3 shrink-0" />
                  <span className="truncate">{trimmingRam ? "Trimming..." : "RAM"}</span>
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-foreground/80">
                  {intel.memory ? `${Math.round(intel.memory.rssMb)}MB` : "—"}
                </span>
              </button>
            </div>
          )}

          {/* Live Intelligence Event Stream (Fast-Scout, Critic, Compaction, Tournament) */}
          {liveIntelligenceEvents.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {liveIntelligenceEvents.slice(-5).map((ev) => (
                <span
                  key={ev.id}
                  className="inline-flex max-w-full items-center gap-1 rounded-full border border-border/70 bg-secondary/40 px-2 py-0.5 text-[10.5px] text-foreground/90"
                  title={ev.detail || ev.label}
                >
                  <Activity className="size-2.5 shrink-0 text-emerald-500" />
                  <span className="truncate font-medium">{ev.label}</span>
                </span>
              ))}
            </div>
          )}

          {/* Learned Repo Rules Inspector */}
          {intel && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setShowRules((v) => !v)}
                className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {showRules ? (
                    <ChevronDown className="size-3" />
                  ) : (
                    <ChevronRight className="size-3" />
                  )}
                  Learned repo rules
                </span>
                <span className="font-mono text-[10.5px] tabular-nums">
                  {intel.repoRules.length}
                </span>
              </button>
              {showRules && (
                <div className="space-y-1 pl-1">
                  {intel.repoRules.length === 0 ? (
                    <p className="px-2 py-1 text-[10.5px] text-muted-foreground">
                      No learned operational rules for this repo yet — Bitter AI records verified test commands and recovered pitfalls automatically.
                    </p>
                  ) : (
                    intel.repoRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="group flex items-start justify-between gap-1.5 rounded-md border border-border/50 bg-secondary/20 px-2 py-1.5 text-[10.5px]"
                      >
                        <span className="min-w-0 flex-1 leading-snug text-foreground/85">
                          {rule.content}
                        </span>
                        <button
                          type="button"
                          disabled={deletingRuleId === rule.id}
                          onClick={() => void handleDeleteRule(rule.id)}
                          className="shrink-0 rounded p-0.5 text-muted-foreground opacity-60 hover:bg-destructive/15 hover:text-destructive group-hover:opacity-100"
                          title="Forget this repo rule"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* System Doctor & Recent Turn Traces */}
              <button
                type="button"
                onClick={() => setShowDoctor((v) => !v)}
                className="flex w-full items-center justify-between rounded-md px-1.5 py-1 text-left text-[11px] text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {showDoctor ? (
                    <ChevronDown className="size-3" />
                  ) : (
                    <ChevronRight className="size-3" />
                  )}
                  <Cpu className="size-3" />
                  System doctor &amp; traces
                </span>
                <span className="font-mono text-[10.5px] tabular-nums">
                  {intel.doctorChecks.filter((c) => c.ok).length}/{intel.doctorChecks.length}
                </span>
              </button>
              {showDoctor && (
                <div className="space-y-2 pl-1">
                  <div className="space-y-1">
                    {intel.doctorChecks.map((chk) => (
                      <div
                        key={chk.id}
                        className="flex items-center justify-between gap-2 rounded px-2 py-1 text-[10.5px]"
                        title={chk.detail}
                      >
                        <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-foreground/85">
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              chk.ok ? "bg-emerald-500" : "bg-amber-500/80"
                            )}
                          />
                          <span className="truncate">{chk.label}</span>
                        </span>
                        <span className="max-w-[46%] shrink-0 truncate font-mono text-[9.5px] text-muted-foreground">
                          {chk.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                  {intel.traces.length > 0 && (
                    <div className="space-y-1 border-t border-border/50 pt-1.5">
                      <div className="px-2 text-[10px] font-medium text-muted-foreground">
                        Recent traces
                      </div>
                      {intel.traces.slice(0, 4).map((tr) => (
                        <div
                          key={tr.turnId}
                          className="flex items-center justify-between gap-2 rounded px-2 py-0.5 font-mono text-[10px] text-muted-foreground"
                          title={`${tr.modelUsed} · guards: ${tr.guardsTriggered.join(", ") || "none"}`}
                        >
                          <span className="truncate">
                            {tr.outcome === "success" ? "OK" : tr.outcome.toUpperCase()} · {tr.toolsCount}t · {tr.stepsCount}s
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {(tr.durationMs / 1000).toFixed(1)}s
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Uncommitted Git Files (subtle collapsible footer when repo has dirty files) */}
        {Array.isArray(health?.changedFiles) && health.changedFiles.length > 0 && (
          <section className="px-4 py-3.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium text-muted-foreground">
                Git changes
              </span>
              <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                {dirtyCount}
              </span>
            </div>
            <div className="space-y-0.5">
              {health.changedFiles.slice(0, 5).map((filePath) => (
                <div
                  key={filePath}
                  className="truncate rounded px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
                  title={filePath}
                >
                  {filePath}
                </div>
              ))}
              {dirtyCount > 5 && (
                <div className="px-1.5 pt-0.5 text-[10.5px] text-muted-foreground/75">
                  +{dirtyCount - 5} more files
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
