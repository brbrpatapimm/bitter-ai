"use client";

import * as React from "react";
import { Activity, ArrowUpRight, FolderOpen, GitMerge, Layers, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { BackgroundAgentSession, EngineeringHealthMetrics } from "@/lib/types";

function MetricCard({ label, value, footer }: { label: string; value: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card/50 p-4">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-1 font-mono text-2xl font-semibold text-foreground">{value}</div>
      <div className="mt-1 text-[11px] text-muted-foreground">{footer}</div>
    </div>
  );
}

function normalizeHubMetrics(metrics: EngineeringHealthMetrics | null) {
  return {
    turnSuccessRate: metrics?.agent.turnSuccessRate ?? 100,
    totalTurns: metrics?.agent.totalTurns ?? 0,
    firstPassVerifyRate: metrics?.agent.firstPassVerifyRate ?? 100,
    loopBreakerRate: metrics?.agent.loopBreakerRate ?? 0,
    mergedRuns: metrics?.board.mergedRuns ?? 0,
    bugsCaught: metrics?.board.bugsCaughtByReviewer ?? 0,
    activeWorktrees: metrics?.repo.activeWorktrees ?? 0,
    staleWorktrees: metrics?.repo.staleWorktrees ?? 0,
    topFiles: metrics?.agent.topModifiedFiles ?? [],
  };
}

export function AgentHubMetrics({
  metrics,
  onPruneWorktrees,
}: {
  metrics: EngineeringHealthMetrics | null;
  onPruneWorktrees: () => void;
}) {
  const m = normalizeHubMetrics(metrics);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label="Turn Success Rate (7d)" value={`${m.turnSuccessRate}%`} footer={`${m.totalTurns} total turns recorded`} />
        <MetricCard label="First-Pass Verification" value={`${m.firstPassVerifyRate}%`} footer={`Loop/cap guard rate: ${m.loopBreakerRate}%`} />
        <MetricCard label="Workflows Merged" value={m.mergedRuns} footer={`${m.bugsCaught} crit/high findings caught`} />
        <MetricCard
          label="Worktree Hygiene"
          value={m.activeWorktrees}
          footer={
            <div className="flex items-center justify-between">
              <span>{m.staleWorktrees} stale</span>
              {m.staleWorktrees > 0 && (
                <button type="button" onClick={onPruneWorktrees} className="text-foreground underline underline-offset-2">
                  Prune
                </button>
              )}
            </div>
          }
        />
      </div>

      {m.topFiles.length > 0 && (
        <div className="rounded-xl border border-border bg-card/50 p-4">
          <div className="flex items-center gap-2 text-xs font-medium text-foreground">
            <Activity className="size-3.5 text-muted-foreground" />
            Code Churn Hotspots (7d)
          </div>
          <div className="mt-3 space-y-2">
            {m.topFiles.map((f) => (
              <div key={f.path} className="flex items-center justify-between font-mono text-xs">
                <span className="truncate text-muted-foreground">{f.path}</span>
                <span className="shrink-0 text-foreground">{f.touches} edits</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function AgentHubBackground({
  sessions,
  selectedWsId,
  onLaunchBackgroundAgent,
  onOpenSession,
  onStopSession,
  onDismissSession,
  onMergeWorktree,
  onDiscardWorktree,
}: {
  sessions: BackgroundAgentSession[];
  selectedWsId: string;
  onLaunchBackgroundAgent: (workspaceId: string, prompt: string, useWorktree?: boolean) => void;
  onOpenSession: (session: BackgroundAgentSession) => void;
  onStopSession: (key: string) => void;
  onDismissSession: (key: string) => void;
  onMergeWorktree?: (key: string) => Promise<void>;
  onDiscardWorktree?: (key: string) => Promise<void>;
}) {
  const [bgPrompt, setBgPrompt] = React.useState("");
  const [bgUseWorktree, setBgUseWorktree] = React.useState(true);

  const launch = () => {
    if (!bgPrompt.trim() || !selectedWsId) return;
    onLaunchBackgroundAgent(selectedWsId, bgPrompt.trim(), bgUseWorktree);
    setBgPrompt("");
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl border border-border bg-card/50 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={bgPrompt}
            onChange={(e) => setBgPrompt(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") launch(); }}
            placeholder="Launch quick single background agent..."
            className="h-8 flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <input type="checkbox" checked={bgUseWorktree} onChange={(e) => setBgUseWorktree(e.target.checked)} />
            Git worktree
          </label>
          <Button size="sm" disabled={!bgPrompt.trim() || !selectedWsId} onClick={launch} className="h-8 text-xs">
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
                <span className="truncate text-xs font-medium text-foreground">{s.title}</span>
                <Badge variant="outline" className="text-[10px]">{s.status}</Badge>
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
                <Button size="sm" variant="outline" onClick={() => void onMergeWorktree(s.key)} className="h-7 gap-1 text-xs">
                  <GitMerge className="size-3" />
                  Merge
                </Button>
              )}
              {s.worktreeState === "active" && onDiscardWorktree && (
                <Button size="sm" variant="ghost" onClick={() => void onDiscardWorktree(s.key)} className="h-7 text-xs text-muted-foreground">
                  Discard
                </Button>
              )}
              {s.status === "running" && (
                <Button size="sm" variant="outline" onClick={() => onStopSession(s.key)} className="h-7 text-xs">
                  <Square className="size-3" />
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => onOpenSession(s)} className="h-7 gap-1 text-xs">
                Open
                <ArrowUpRight className="size-3" />
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onDismissSession(s.key)} className="h-7 px-1.5 text-muted-foreground">
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
