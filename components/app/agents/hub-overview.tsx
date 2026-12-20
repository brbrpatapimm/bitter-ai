"use client";

import * as React from "react";
import { Play } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { EngineeringHealthMetrics, EngineeringTaskData, WorkflowRunData } from "@/lib/types";
import { formatElapsed, type HubSection } from "./types";

function runStatusBadgeClass(status: WorkflowRunData["status"]): string {
  if (status === "awaiting_approval") return "border-[#d6b277]/35 bg-[#d6b277]/10 text-[#d6b277]";
  if (status === "merged") return "border-[#8ab89d]/35 bg-[#8ab89d]/10 text-[#8ab89d]";
  if (status === "running") return "border-[#8fa9c7]/35 bg-[#8fa9c7]/10 text-[#8fa9c7]";
  if (status === "failed") return "border-[#cf8a92]/35 bg-[#cf8a92]/10 text-[#cf8a92]";
  return "text-muted-foreground";
}

function formatWorkingTreeStatus(metrics: EngineeringHealthMetrics | null): string {
  if (!metrics?.repo.isGitRepo) return "Not a Git repo";
  return metrics.repo.dirtyFileCount === 0 ? "Clean" : `${metrics.repo.dirtyFileCount} modified`;
}

export function AgentHubOverview({
  runs,
  tasks,
  heroRunId,
  metrics,
  pendingReviewCount,
  busyRunIds,
  onSelectRun,
  onOpenSection,
  onRunTask,
}: {
  runs: WorkflowRunData[];
  tasks: EngineeringTaskData[];
  heroRunId: string | null;
  metrics: EngineeringHealthMetrics | null;
  pendingReviewCount: number;
  busyRunIds: Set<string>;
  onSelectRun: (runId: string) => void;
  onOpenSection: (section: HubSection) => void;
  onRunTask: (task: EngineeringTaskData) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.35fr_1fr]">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Pipelines &amp; Task Queue
          </span>
          <button
            type="button"
            onClick={() => onOpenSection("board")}
            className="text-[11px] text-muted-foreground hover:text-foreground"
          >
            Open full Board &rarr;
          </button>
        </div>

        {runs.slice(0, 5).map((r) => (
          <div
            key={r.id}
            onClick={() => onSelectRun(r.id)}
            className={cn(
              "flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 transition-colors",
              heroRunId === r.id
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
            <Badge variant="outline" className={cn("shrink-0 text-[10.5px]", runStatusBadgeClass(r.status))}>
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
                  <span className="truncate text-xs font-medium text-foreground/90">{t.title}</span>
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
                onClick={() => onRunTask(t)}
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

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            Repo &amp; Agent Health Pulse (7d)
          </span>
          <button
            type="button"
            onClick={() => onOpenSection("metrics")}
            className="text-[11px] text-muted-foreground hover:text-foreground"
          >
            Details &rarr;
          </button>
        </div>

        <div className="rounded-xl border border-border bg-card/50 p-4">
          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Turn Success Rate</span>
              <span className="font-mono font-medium text-[#8ab89d]">{metrics?.agent.turnSuccessRate ?? 100}%</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">First-Pass Verification</span>
              <span className="font-mono font-medium text-foreground">{metrics?.agent.firstPassVerifyRate ?? 100}%</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Pre-Merge Bugs Caught</span>
              <span className="font-mono font-medium text-foreground">{metrics?.board.bugsCaughtByReviewer ?? 0}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Pending Merge Reviews</span>
              <span className="font-mono font-medium text-[#d6b277]">{pendingReviewCount}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Isolated Worktrees</span>
              <span className="font-mono font-medium text-foreground">
                {metrics?.repo.activeWorktrees ?? 0} active
                {(metrics?.repo.staleWorktrees ?? 0) > 0 ? ` (${metrics?.repo.staleWorktrees} stale)` : ""}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">Working Tree</span>
              <span className="font-mono text-muted-foreground">{formatWorkingTreeStatus(metrics)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
