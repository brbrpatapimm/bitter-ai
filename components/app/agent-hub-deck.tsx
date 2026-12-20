"use client";

import * as React from "react";
import {
  GitBranch,
  GitMerge,
  Loader2,
  MessageSquarePlus,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  DeckEmptyState,
  DeckStatusBadge,
  StageHandoffDetail,
  formatDurationMs,
  stageSubtitle,
} from "@/components/app/agents/deck-helpers";
import type { WorkflowRunData, WorkflowStageRun } from "@/lib/types";

interface AgentHubDeckProps {
  run: WorkflowRunData | null;
  busyRunIds: Set<string>;
  onApproveMerge: (runId: string) => void;
  onRequestChanges: (runId: string, feedback: string) => Promise<boolean>;
  onDiscard: (runId: string) => void;
  onDelete: (runId: string) => void;
  onStop: (runId: string) => void;
  onConvertAuditToTasks: (runId: string) => void;
  onOpenNewPipeline: () => void;
  onOpenReviewTab: () => void;
}

function getStageToneClasses(status: WorkflowStageRun["status"]): { card: string; badge: string } {
  if (status === "waiting") return { card: "border-[#d6b277]/40 bg-[#d6b277]/[0.05]", badge: "text-[#d6b277]" };
  if (status === "running") return { card: "border-[#8fa9c7]/40 bg-[#8fa9c7]/[0.06]", badge: "text-[#8fa9c7]" };
  if (status === "done") return { card: "border-[#8ab89d]/25 bg-background/60", badge: "text-[#8ab89d]" };
  if (status === "failed") return { card: "border-[#cf8a92]/35 bg-[#cf8a92]/[0.05]", badge: "text-[#cf8a92]" };
  return { card: "border-border/70 bg-background/40", badge: "text-muted-foreground" };
}

function getStageStatusText(stage: WorkflowStageRun): string {
  if (stage.status === "running") return "LIVE";
  if (stage.status === "waiting") return "GATE";
  if (stage.status === "skipped") return "SKIP";
  if (stage.status === "failed") return "FAIL";
  if (stage.durationMs) return formatDurationMs(stage.durationMs);
  return stage.status === "done" ? "OK" : "—";
}

function DeckHeaderActions({
  run,
  isBusy,
  isAudit,
  onStop,
  onApproveMerge,
  onToggleRequestBox,
  onOpenReviewTab,
  onDiscard,
  onConvertAuditToTasks,
  onDelete,
}: {
  run: WorkflowRunData;
  isBusy: boolean;
  isAudit: boolean;
  onStop: (runId: string) => void;
  onApproveMerge: (runId: string) => void;
  onToggleRequestBox: () => void;
  onOpenReviewTab: () => void;
  onDiscard: (runId: string) => void;
  onConvertAuditToTasks: (runId: string) => void;
  onDelete: (runId: string) => void;
}) {
  const isRunning = run.status === "running" || run.status === "queued";
  const isAwaiting = run.status === "awaiting_approval";
  const isStoppedOrFailed = run.status === "failed" || run.status === "stopped";

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {isRunning && (
        <Button size="sm" variant="outline" disabled={isBusy} onClick={() => onStop(run.id)} className="h-7 gap-1.5 text-xs">
          <Square className="size-3" />
          Stop
        </Button>
      )}
      {isAwaiting && !isAudit && (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => onApproveMerge(run.id)}
            className="h-7 gap-1.5 border-[#2f6f4f]/30 bg-[#2f6f4f]/10 text-xs text-[#2f6f4f] hover:bg-[#2f6f4f]/15 dark:border-[#8ab89d]/35 dark:bg-[#8ab89d]/10 dark:text-[#8ab89d] dark:hover:bg-[#8ab89d]/20 dark:hover:text-[#a8d0b8]"
          >
            {isBusy ? <Loader2 className="size-3 animate-spin" /> : <GitMerge className="size-3" />}
            Approve &amp; Merge
          </Button>
          <Button size="sm" variant="outline" disabled={isBusy} onClick={onToggleRequestBox} className="h-7 gap-1.5 text-xs">
            <MessageSquarePlus className="size-3" />
            Request Changes
          </Button>
          <Button size="sm" variant="ghost" disabled={isBusy} onClick={onOpenReviewTab} className="h-7 text-xs text-muted-foreground">
            Inspect Diff
          </Button>
          <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => onDiscard(run.id)} className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground" title="Discard worktree">
            <Trash2 className="size-3.5" />
          </Button>
        </>
      )}
      {isAwaiting && isAudit && (
        <>
          <Button
            size="sm"
            variant="outline"
            disabled={isBusy || run.reviewFindings.length === 0}
            onClick={() => onConvertAuditToTasks(run.id)}
            className="h-7 gap-1.5 border-[#8ab89d]/35 bg-[#8ab89d]/10 text-xs text-[#8ab89d] hover:bg-[#8ab89d]/20"
          >
            <Wrench className="size-3" />
            Convert Findings to Tasks ({run.reviewFindings.length})
          </Button>
          <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => onApproveMerge(run.id)} className="h-7 text-xs text-muted-foreground">
            Mark Done
          </Button>
        </>
      )}
      {isStoppedOrFailed && (
        <>
          {run.worktreePath && !isAudit && (
            <>
              <Button size="sm" variant="outline" disabled={isBusy} onClick={onToggleRequestBox} className="h-7 gap-1.5 text-xs">
                <MessageSquarePlus className="size-3" />
                Resume Fix
              </Button>
              <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => onDiscard(run.id)} className="h-7 gap-1 text-xs text-muted-foreground hover:text-foreground">
                <Trash2 className="size-3" />
                Discard Worktree
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => onDelete(run.id)} className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground" title="Delete run">
            Delete
          </Button>
        </>
      )}
    </div>
  );
}

export function AgentHubDeck({
  run,
  busyRunIds,
  onApproveMerge,
  onRequestChanges,
  onDiscard,
  onDelete,
  onStop,
  onConvertAuditToTasks,
  onOpenNewPipeline,
  onOpenReviewTab,
}: AgentHubDeckProps) {
  const [selectedStageKey, setSelectedStageKey] = React.useState<string | null>(null);
  const [requestBoxOpen, setRequestBoxOpen] = React.useState(false);
  const [feedback, setFeedback] = React.useState("");

  React.useEffect(() => {
    setSelectedStageKey(null);
    setRequestBoxOpen(false);
    setFeedback("");
  }, [run?.id]);

  if (!run) {
    return <DeckEmptyState onOpenNewPipeline={onOpenNewPipeline} />;
  }

  const isBusy = busyRunIds.has(run.id);
  const isAudit = run.preset === "deep_audit";
  const inspectedStage = run.stages.find((s) => s.stageKey === selectedStageKey) ?? null;

  const handleSendFeedback = async () => {
    const clean = feedback.trim();
    if (!clean || isBusy) return;
    const ok = await onRequestChanges(run.id, clean);
    if (ok) {
      setFeedback("");
      setRequestBoxOpen(false);
    }
  };

  return (
    <div className="rounded-xl border border-border bg-card/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <DeckStatusBadge run={run} isAudit={isAudit} />
            <span className="rounded border border-border/80 bg-background/60 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
              {run.preset}
            </span>
            {run.model && (
              <span
                className="max-w-[180px] truncate rounded border border-border/80 bg-background/60 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground"
                title={`Model: ${run.model}`}
              >
                {run.model.replace(/^custom:/, "").replace(/^[^:]+::/, "")}
              </span>
            )}
            {run.worktreeBranch && (
              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
                <GitBranch className="size-3" />
                {run.worktreeBranch}
              </span>
            )}
            <span className="font-mono text-[11px] text-muted-foreground">
              {formatDurationMs(run.finishedAt ? run.finishedAt - run.startedAt : null, run.startedAt)}
              {run.changedFiles.length > 0 ? ` · ${run.changedFiles.length} file(s)` : ""}
            </span>
          </div>
          <h2 className="mt-1.5 truncate text-sm font-semibold text-foreground">{run.title}</h2>
        </div>

        <DeckHeaderActions
          run={run}
          isBusy={isBusy}
          isAudit={isAudit}
          onStop={onStop}
          onApproveMerge={onApproveMerge}
          onToggleRequestBox={() => setRequestBoxOpen((v) => !v)}
          onOpenReviewTab={onOpenReviewTab}
          onDiscard={onDiscard}
          onConvertAuditToTasks={onConvertAuditToTasks}
          onDelete={onDelete}
        />
      </div>

      {requestBoxOpen && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-border bg-background/80 p-2">
          <input
            type="text"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isBusy) void handleSendFeedback();
            }}
            placeholder="Describe changes for Auto-Fixer (resumes in the same worktree)..."
            className="flex-1 bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <Button size="sm" disabled={!feedback.trim() || isBusy} onClick={() => void handleSendFeedback()} className="h-7 text-xs">
            Send to Auto-Fixer
          </Button>
        </div>
      )}

      <div
        className={cn(
          "mt-3.5 grid gap-2",
          run.stages.length <= 3
            ? "grid-cols-1 sm:grid-cols-3"
            : run.stages.length === 5
              ? "grid-cols-2 sm:grid-cols-5"
              : "grid-cols-2 sm:grid-cols-3 lg:grid-cols-6"
        )}
      >
        {run.stages.map((stage, idx) => {
          const isSelected = selectedStageKey === stage.stageKey;
          const tone = getStageToneClasses(stage.status);
          return (
            <button
              key={stage.id}
              type="button"
              onClick={() => setSelectedStageKey((cur) => (cur === stage.stageKey ? null : stage.stageKey))}
              className={cn(
                "flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
                tone.card,
                isSelected && "ring-1 ring-foreground/25",
                stage.status === "skipped" && "opacity-60"
              )}
            >
              <div className="flex items-center justify-between font-mono text-[10px]">
                <span className="text-muted-foreground">0{idx + 1}</span>
                <span className={tone.badge}>{getStageStatusText(stage)}</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                {stage.status === "running" && <Loader2 className="size-3 shrink-0 animate-spin text-[#8fa9c7]" />}
                <span className="truncate">{stage.role}</span>
              </div>
              <div className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                {stageSubtitle(stage, run)}
              </div>
            </button>
          );
        })}
      </div>

      {inspectedStage && <StageHandoffDetail stage={inspectedStage} />}

      {run.error && (
        <div className="mt-2.5 rounded-lg border border-[#cf8a92]/30 bg-[#cf8a92]/10 px-3 py-2 text-xs text-[#cf8a92]">
          {run.error}
        </div>
      )}
    </div>
  );
}
