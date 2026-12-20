"use client";

import * as React from "react";
import { AlertCircle, CheckCircle2, Loader2, Play, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { WorkflowRunData, WorkflowStageRun } from "@/lib/types";

export function formatDurationMs(ms?: number | null, startedAt?: number | null): string {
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

const STATIC_STAGE_SUBTITLES: Record<string, string> = {
  plan: "Scope & file architecture",
  architect: "Scope & file architecture",
  audit_domains: "4 parallel read-only auditors",
  report: "Convert findings to Board tasks",
};

function reviewStageSubtitle(stage: WorkflowStageRun, run: WorkflowRunData): string {
  if (stage.status !== "done") return "Reviewer Agent — read-only";
  const crit = run.reviewFindings.filter((f) => f.severity === "critical").length;
  const high = run.reviewFindings.filter((f) => f.severity === "high").length;
  return crit + high === 0
    ? "Passed — clean review"
    : `Changes requested (${crit} crit, ${high} high)`;
}

function verifyStageSubtitle(run: WorkflowRunData): string {
  const cmd = run.verifyCommand || "Build/Tests";
  if (run.verifyStatus === "passed") return `${cmd} passed`;
  if (run.verifyStatus === "failed") return `${cmd} failed`;
  if (run.verifyStatus === "skipped") return "No test runner detected";
  return "Build · Tests · Lint";
}

function autofixStageSubtitle(stage: WorkflowStageRun, run: WorkflowRunData): string {
  if (stage.status === "skipped") return "Skipped (review & verify clean)";
  if (run.autoFixRounds <= 0) return "Automatic repair on issues";
  return `Re-review loop (${run.autoFixRounds} round${run.autoFixRounds > 1 ? "s" : ""})`;
}

export function stageSubtitle(stage: WorkflowStageRun, run: WorkflowRunData): string {
  if (stage.error) return stage.error.slice(0, 72);
  if (stage.handoff?.summary) return stage.handoff.summary.slice(0, 72);
  if (stage.stageKey in STATIC_STAGE_SUBTITLES) return STATIC_STAGE_SUBTITLES[stage.stageKey];
  if (stage.stageKey === "implement" || stage.stageKey === "implement_slices") {
    return run.changedFiles.length > 0
      ? `${run.changedFiles.length} file(s) modified in worktree`
      : "Developer Agent";
  }
  if (stage.stageKey === "review") return reviewStageSubtitle(stage, run);
  if (stage.stageKey === "autofix") return autofixStageSubtitle(stage, run);
  if (stage.stageKey === "verify") return verifyStageSubtitle(run);
  if (stage.stageKey === "merge_gate") {
    return run.status === "merged" ? "Merged cleanly into main" : "Human approval required";
  }
  if (stage.stageKey === "aggregate") return `${run.reviewFindings.length} ranked finding(s)`;
  return stage.role;
}

export function DeckEmptyState({ onOpenNewPipeline }: { onOpenNewPipeline: () => void }) {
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

export function DeckStatusBadge({ run, isAudit }: { run: WorkflowRunData; isAudit: boolean }) {
  switch (run.status) {
    case "running":
    case "queued":
      return (
        <Badge
          variant="outline"
          className="gap-1.5 border-[#3b5d85]/30 bg-[#3b5d85]/10 text-[#3b5d85] dark:border-[#8fa9c7]/30 dark:bg-[#8fa9c7]/10 dark:text-[#8fa9c7]"
        >
          <Loader2 className="size-3 animate-spin" />
          Running · {run.currentStage || "starting"}
        </Badge>
      );
    case "awaiting_approval":
      return (
        <Badge
          variant="outline"
          className="gap-1.5 border-[#8f6626]/30 bg-[#8f6626]/10 text-[#8f6626] dark:border-[#d6b277]/35 dark:bg-[#d6b277]/10 dark:text-[#d6b277]"
        >
          <ShieldCheck className="size-3" />
          {isAudit ? "Audit Ready" : "Human Approval Required"}
        </Badge>
      );
    case "merged":
      return (
        <Badge
          variant="outline"
          className="gap-1.5 border-[#2f6f4f]/30 bg-[#2f6f4f]/10 text-[#2f6f4f] dark:border-[#8ab89d]/35 dark:bg-[#8ab89d]/10 dark:text-[#8ab89d]"
        >
          <CheckCircle2 className="size-3" />
          {isAudit ? "Completed" : "Merged"}
        </Badge>
      );
    case "failed":
      return (
        <Badge
          variant="outline"
          className="gap-1.5 border-[#a34855]/30 bg-[#a34855]/10 text-[#a34855] dark:border-[#cf8a92]/35 dark:bg-[#cf8a92]/10 dark:text-[#cf8a92]"
        >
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
}

export function StageHandoffDetail({ stage }: { stage: WorkflowStageRun }) {
  return (
    <div className="mt-3 rounded-lg border border-border/80 bg-background/70 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          Stage 0{stage.stageIndex + 1} · {stage.role}
        </span>
        <span className="font-mono text-[11px] text-muted-foreground">
          {stage.modelUsed ? `${stage.modelUsed} · ` : ""}
          {stage.stepsCount} step(s)
          {stage.durationMs ? ` · ${formatDurationMs(stage.durationMs)}` : ""}
        </span>
      </div>
      {stage.error && <p className="mt-1.5 text-[#cf8a92]">{stage.error}</p>}
      {stage.handoff?.summary && (
        <p className="mt-1.5 whitespace-pre-wrap text-muted-foreground">{stage.handoff.summary}</p>
      )}
      {stage.handoff?.findings && stage.handoff.findings.length > 0 && (
        <div className="mt-2.5 space-y-1.5">
          {stage.handoff.findings.slice(0, 12).map((f, fIdx) => (
            <div
              key={`${stage.id}_f_${fIdx}`}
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
              {f.fix && <div className="mt-0.5 text-[11px] text-muted-foreground/80">Fix: {f.fix}</div>}
            </div>
          ))}
          {stage.handoff.findings.length > 12 && (
            <div className="font-mono text-[10.5px] text-muted-foreground">
              +{stage.handoff.findings.length - 12} more finding(s) in Review tab
            </div>
          )}
        </div>
      )}
      {stage.handoff?.rawReport && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">
            View raw stage report
          </summary>
          <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap rounded border border-border bg-muted/40 p-2 font-mono text-[11px] text-muted-foreground dark:bg-black/40">
            {stage.handoff.rawReport}
          </pre>
        </details>
      )}
      {stage.handoff?.verification?.outputTail && (
        <pre className="mt-2 max-h-40 overflow-auto rounded border border-border bg-black/40 p-2 font-mono text-[11px] text-muted-foreground">
          {stage.handoff.verification.outputTail}
        </pre>
      )}
    </div>
  );
}
