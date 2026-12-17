"use client";

import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  GitBranch,
  GitMerge,
  Loader2,
  MessageSquarePlus,
  Play,
  ShieldCheck,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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

function formatDurationMs(ms?: number | null, startedAt?: number | null): string {
  const effective =
    typeof ms === "number" && ms >= 0
      ? ms
      : startedAt
        ? Math.max(0, Date.now() - startedAt)
        : 0;
  const secs = Math.floor(effective / 1000);
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

function stageSubtitle(stage: WorkflowStageRun, run: WorkflowRunData): string {
  if (stage.error) return stage.error.slice(0, 72);
  if (stage.handoff?.summary) return stage.handoff.summary.slice(0, 72);
  switch (stage.stageKey) {
    case "plan":
    case "architect":
      return "Scope & file architecture";
    case "implement":
    case "implement_slices":
      return run.changedFiles.length > 0
        ? `${run.changedFiles.length} file(s) modified in worktree`
        : "Developer Agent";
    case "review":
      if (stage.status === "done") {
        const crit = run.reviewFindings.filter((f) => f.severity === "critical").length;
        const high = run.reviewFindings.filter((f) => f.severity === "high").length;
        return crit + high === 0
          ? "Passed — clean review"
          : `Changes requested (${crit} crit, ${high} high)`;
      }
      return "Reviewer Agent — read-only";
    case "autofix":
      if (stage.status === "skipped") return "Skipped (review & verify clean)";
      return run.autoFixRounds > 0
        ? `Re-review loop (${run.autoFixRounds} round${run.autoFixRounds > 1 ? "s" : ""})`
        : "Automatic repair on issues";
    case "verify":
      if (run.verifyStatus === "passed") return `${run.verifyCommand || "Build/Tests"} passed`;
      if (run.verifyStatus === "failed") return `${run.verifyCommand || "Build/Tests"} failed`;
      if (run.verifyStatus === "skipped") return "No test runner detected";
      return "Build · Tests · Lint";
    case "merge_gate":
      return run.status === "merged"
        ? "Merged cleanly into main"
        : "Human approval required";
    case "audit_domains":
      return "4 parallel read-only auditors";
    case "aggregate":
      return `${run.reviewFindings.length} ranked finding(s)`;
    case "report":
      return "Convert findings to Board tasks";
    default:
      return stage.role;
  }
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
    return (
      <div className="rounded-xl border border-border bg-card/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              Pipeline Command Deck
            </p>
            <h2 className="mt-1 text-sm font-semibold text-foreground">
              No active multi-agent pipeline yet
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Launch a staged workflow (Implement &rarr; Independent Review &rarr; Auto-Fix &rarr; Verify Gate &rarr; Approve &amp; Merge) in an isolated Git worktree.
            </p>
          </div>
          <Button size="sm" onClick={onOpenNewPipeline} className="gap-1.5">
            <Play className="size-3.5" />
            New Pipeline
          </Button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {[
            { num: "01", name: "Implement", desc: "Developer Agent" },
            { num: "02", name: "Independent Review", desc: "Reviewer — read-only" },
            { num: "03", name: "Auto-Fix", desc: "Re-review loop" },
            { num: "04", name: "Verify Gate", desc: "Build · Tests · Lint" },
            { num: "05", name: "Approve & Merge", desc: "Human approval gate" },
          ].map((item) => (
            <div
              key={item.num}
              className="rounded-lg border border-border/70 bg-background/50 px-3 py-2.5"
            >
              <div className="font-mono text-[10px] text-muted-foreground">{item.num}</div>
              <div className="mt-0.5 text-xs font-medium text-foreground/90">{item.name}</div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">{item.desc}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const isBusy = busyRunIds.has(run.id);
  const isRunning = run.status === "running" || run.status === "queued";
  const isAwaiting = run.status === "awaiting_approval";
  const isStoppedOrFailed = run.status === "failed" || run.status === "stopped";
  const isAudit = run.preset === "deep_audit";
  const inspectedStage =
    run.stages.find((s) => s.stageKey === selectedStageKey) ?? null;

  const statusBadge = (() => {
    switch (run.status) {
      case "running":
      case "queued":
        return (
          <Badge variant="outline" className="gap-1.5 border-[#3b5d85]/30 bg-[#3b5d85]/10 text-[#3b5d85] dark:border-[#8fa9c7]/30 dark:bg-[#8fa9c7]/10 dark:text-[#8fa9c7]">
            <Loader2 className="size-3 animate-spin" />
            Running · {run.currentStage || "starting"}
          </Badge>
        );
      case "awaiting_approval":
        return (
          <Badge variant="outline" className="gap-1.5 border-[#8f6626]/30 bg-[#8f6626]/10 text-[#8f6626] dark:border-[#d6b277]/35 dark:bg-[#d6b277]/10 dark:text-[#d6b277]">
            <ShieldCheck className="size-3" />
            {isAudit ? "Audit Ready" : "Human Approval Required"}
          </Badge>
        );
      case "merged":
        return (
          <Badge variant="outline" className="gap-1.5 border-[#2f6f4f]/30 bg-[#2f6f4f]/10 text-[#2f6f4f] dark:border-[#8ab89d]/35 dark:bg-[#8ab89d]/10 dark:text-[#8ab89d]">
            <CheckCircle2 className="size-3" />
            {isAudit ? "Completed" : "Merged"}
          </Badge>
        );
      case "failed":
        return (
          <Badge variant="outline" className="gap-1.5 border-[#a34855]/30 bg-[#a34855]/10 text-[#a34855] dark:border-[#cf8a92]/35 dark:bg-[#cf8a92]/10 dark:text-[#cf8a92]">
            <AlertCircle className="size-3" />
            Failed
          </Badge>
        );
      default:
        return (
          <Badge variant="outline" className="text-muted-foreground">
            {run.status}
          </Badge>
        );
    }
  })();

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
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {statusBadge}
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
              {formatDurationMs(
                run.finishedAt ? run.finishedAt - run.startedAt : null,
                run.startedAt
              )}
              {run.changedFiles.length > 0 ? ` · ${run.changedFiles.length} file(s)` : ""}
            </span>
          </div>
          <h2 className="mt-1.5 truncate text-sm font-semibold text-foreground">
            {run.title}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isRunning && (
            <Button
              size="sm"
              variant="outline"
              disabled={isBusy}
              onClick={() => onStop(run.id)}
              className="h-7 gap-1.5 text-xs"
            >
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
              <Button
                size="sm"
                variant="outline"
                disabled={isBusy}
                onClick={() => setRequestBoxOpen((v) => !v)}
                className="h-7 gap-1.5 text-xs"
              >
                <MessageSquarePlus className="size-3" />
                Request Changes
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={isBusy}
                onClick={onOpenReviewTab}
                className="h-7 text-xs text-muted-foreground"
              >
                Inspect Diff
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={isBusy}
                onClick={() => onDiscard(run.id)}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                title="Discard worktree"
              >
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
              <Button
                size="sm"
                variant="ghost"
                disabled={isBusy}
                onClick={() => onApproveMerge(run.id)}
                className="h-7 text-xs text-muted-foreground"
              >
                Mark Done
              </Button>
            </>
          )}
          {isStoppedOrFailed && (
            <>
              {run.worktreePath && !isAudit && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() => setRequestBoxOpen((v) => !v)}
                    className="h-7 gap-1.5 text-xs"
                  >
                    <MessageSquarePlus className="size-3" />
                    Resume Fix
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isBusy}
                    onClick={() => onDiscard(run.id)}
                    className="h-7 gap-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <Trash2 className="size-3" />
                    Discard Worktree
                  </Button>
                </>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={isBusy}
                onClick={() => onDelete(run.id)}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                title="Delete run"
              >
                Delete
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Inline Request Changes Bar */}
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
          <Button
            size="sm"
            disabled={!feedback.trim() || isBusy}
            onClick={() => void handleSendFeedback()}
            className="h-7 text-xs"
          >
            Send to Auto-Fixer
          </Button>
        </div>
      )}

      {/* Stage Rail Cards (03 Pipeline-First Command Deck) */}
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
          const isGate = stage.status === "waiting";
          const isDone = stage.status === "done";
          const isActive = stage.status === "running";
          const isFailed = stage.status === "failed";
          const isSkipped = stage.status === "skipped";

          return (
            <button
              key={stage.id}
              type="button"
              onClick={() =>
                setSelectedStageKey((cur) => (cur === stage.stageKey ? null : stage.stageKey))
              }
              className={cn(
                "flex flex-col gap-1 rounded-lg border p-2.5 text-left transition-colors",
                isGate
                  ? "border-[#d6b277]/40 bg-[#d6b277]/[0.05]"
                  : isActive
                    ? "border-[#8fa9c7]/40 bg-[#8fa9c7]/[0.06]"
                    : isDone
                      ? "border-[#8ab89d]/25 bg-background/60"
                      : isFailed
                        ? "border-[#cf8a92]/35 bg-[#cf8a92]/[0.05]"
                        : "border-border/70 bg-background/40",
                isSelected && "ring-1 ring-foreground/25",
                isSkipped && "opacity-60"
              )}
            >
              <div className="flex items-center justify-between font-mono text-[10px]">
                <span className="text-muted-foreground">0{idx + 1}</span>
                <span
                  className={cn(
                    isGate
                      ? "text-[#d6b277]"
                      : isActive
                        ? "text-[#8fa9c7]"
                        : isDone
                          ? "text-[#8ab89d]"
                          : isFailed
                            ? "text-[#cf8a92]"
                            : "text-muted-foreground"
                  )}
                >
                  {isActive
                    ? "LIVE"
                    : isGate
                      ? "GATE"
                      : isSkipped
                        ? "SKIP"
                        : isFailed
                          ? "FAIL"
                          : stage.durationMs
                            ? formatDurationMs(stage.durationMs)
                            : isDone
                              ? "OK"
                              : "—"}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                {isActive && <Loader2 className="size-3 shrink-0 animate-spin text-[#8fa9c7]" />}
                <span className="truncate">{stage.role}</span>
              </div>
              <div className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                {stageSubtitle(stage, run)}
              </div>
            </button>
          );
        })}
      </div>

      {/* Expandable Stage Handoff Detail */}
      {inspectedStage && (
        <div className="mt-3 rounded-lg border border-border/80 bg-background/70 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              Stage 0{inspectedStage.stageIndex + 1} · {inspectedStage.role}
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {inspectedStage.modelUsed ? `${inspectedStage.modelUsed} · ` : ""}
              {inspectedStage.stepsCount} step(s)
              {inspectedStage.durationMs ? ` · ${formatDurationMs(inspectedStage.durationMs)}` : ""}
            </span>
          </div>
          {inspectedStage.error && (
            <p className="mt-1.5 text-[#cf8a92]">{inspectedStage.error}</p>
          )}
          {inspectedStage.handoff?.summary && (
            <p className="mt-1.5 whitespace-pre-wrap text-muted-foreground">
              {inspectedStage.handoff.summary}
            </p>
          )}
          {inspectedStage.handoff?.findings && inspectedStage.handoff.findings.length > 0 && (
            <div className="mt-2.5 space-y-1.5">
              {inspectedStage.handoff.findings.slice(0, 12).map((f, fIdx) => (
                <div
                  key={`${inspectedStage.id}_f_${fIdx}`}
                  className="rounded-md border border-border/70 bg-card/60 px-2.5 py-1.5 text-[11.5px]"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded border border-border px-1 py-0.2 font-mono text-[9.5px] uppercase text-foreground/85">
                      {f.severity}
                    </span>
                    <span className="font-mono text-[11px] text-foreground/90">
                      {f.file}
                      {f.line ? `:${f.line}` : ""}
                    </span>
                  </div>
                  <div className="mt-0.5 text-muted-foreground">{f.issue}</div>
                  {f.fix && (
                    <div className="mt-0.5 text-[11px] text-muted-foreground/80">
                      Fix: {f.fix}
                    </div>
                  )}
                </div>
              ))}
              {inspectedStage.handoff.findings.length > 12 && (
                <div className="font-mono text-[10.5px] text-muted-foreground">
                  +{inspectedStage.handoff.findings.length - 12} more finding(s) in Review tab
                </div>
              )}
            </div>
          )}
          {inspectedStage.handoff?.rawReport && (
            <details className="mt-2">
              <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">
                View raw stage report
              </summary>
              <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap rounded border border-border bg-muted/40 p-2 font-mono text-[11px] text-muted-foreground dark:bg-black/40">
                {inspectedStage.handoff.rawReport}
              </pre>
            </details>
          )}
          {inspectedStage.handoff?.verification?.outputTail && (
            <pre className="mt-2 max-h-40 overflow-auto rounded border border-border bg-black/40 p-2 font-mono text-[11px] text-muted-foreground">
              {inspectedStage.handoff.verification.outputTail}
            </pre>
          )}
        </div>
      )}

      {run.error && (
        <div className="mt-2.5 rounded-lg border border-[#cf8a92]/30 bg-[#cf8a92]/10 px-3 py-2 text-xs text-[#cf8a92]">
          {run.error}
        </div>
      )}
    </div>
  );
}
