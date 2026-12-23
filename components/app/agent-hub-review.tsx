"use client";

import * as React from "react";
import {
  CheckCircle2,
  FileDiff,
  GitBranch,
  GitMerge,
  Loader2,
  MessageSquarePlus,
  ShieldCheck,
  Trash2,
  Wrench,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import type { WorkflowReviewFinding, WorkflowRunData } from "@/lib/types";

interface AgentHubReviewProps {
  runs: WorkflowRunData[];
  busyRunIds: Set<string>;
  onApproveMerge: (runId: string) => void;
  onRequestChanges: (runId: string, feedback: string) => Promise<boolean>;
  onDiscard: (runId: string) => void;
  onConvertAuditToTasks: (runId: string) => void;
}

function severityClasses(sev: WorkflowReviewFinding["severity"]): string {
  switch (sev) {
    case "critical":
    case "high":
      return "border-[#cf8a92]/35 bg-[#cf8a92]/10 text-[#cf8a92]";
    case "medium":
      return "border-[#d6b277]/35 bg-[#d6b277]/10 text-[#d6b277]";
    default:
      return "border-border bg-secondary/40 text-muted-foreground";
  }
}

export function AgentHubReview({
  runs,
  busyRunIds,
  onApproveMerge,
  onRequestChanges,
  onDiscard,
  onConvertAuditToTasks,
}: AgentHubReviewProps) {
  const [feedbackByRun, setFeedbackByRun] = React.useState<Record<string, string>>({});
  const [openFeedbackId, setOpenFeedbackId] = React.useState<string | null>(null);

  const pendingRuns = runs.filter((r) => r.status === "awaiting_approval");

  if (pendingRuns.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-card/30 px-6 py-12 text-center">
        <ShieldCheck className="size-7 text-muted-foreground/60" />
        <p className="mt-2.5 text-sm font-medium text-foreground">Review Queue is clear</p>
        <p className="mt-1 max-w-md text-xs text-muted-foreground">
          Completed semi-automatic pipelines pause here after Independent Review and Verify Gate so you can inspect diffs and click Approve &amp; Merge.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {pendingRuns.map((run) => {
        const isBusy = busyRunIds.has(run.id);
        const isAudit = run.preset === "deep_audit";
        const critCount = run.reviewFindings.filter((f) => f.severity === "critical").length;
        const highCount = run.reviewFindings.filter((f) => f.severity === "high").length;
        const feedback = feedbackByRun[run.id] ?? "";
        const allDiffLines = run.diffPreview ? run.diffPreview.split(/\r?\n/) : [];
        const mergeStage = run.stages.find((s) => s.stageKey === "merge_gate");
        const rawDec = mergeStage?.handoff?.verificationDecision as
          | {
              decisionId?: string;
              status?: string;
              allowMerge?: boolean;
              patchFingerprint?: string;
              reasons?: string[];
            }
          | null
          | undefined;
        const decisionId = rawDec?.decisionId ?? null;
        const decisionStatus = rawDec?.status ?? (run.verifyStatus === "failed" ? "failed" : "untested");
        const decisionFingerprint =
          rawDec?.patchFingerprint ?? mergeStage?.handoff?.patchFingerprint ?? null;
        const decisionReasons = Array.isArray(rawDec?.reasons) ? rawDec.reasons : [];
        const mergeBlockedByDecision = Boolean(rawDec && rawDec.allowMerge === false);

        return (
          <div
            key={run.id}
            data-decision-id={decisionId ?? undefined}
            data-patch-fingerprint={decisionFingerprint ?? undefined}
            data-decision-status={decisionStatus}
            className="rounded-xl border border-border bg-card/60 p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-foreground">{run.title}</h3>
                  <span className="rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
                    {run.preset}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                  {run.worktreeBranch && (
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="size-3" />
                      {run.worktreeBranch}
                    </span>
                  )}
                  <span>{run.changedFiles.length} file(s) changed</span>
                  {run.autoFixRounds > 0 && (
                    <span>· {run.autoFixRounds} auto-fix round(s)</span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <Badge
                  variant="outline"
                  className={cn(
                    critCount + highCount === 0
                      ? "border-[#8ab89d]/35 bg-[#8ab89d]/10 text-[#8ab89d]"
                      : "border-[#d6b277]/35 bg-[#d6b277]/10 text-[#d6b277]"
                  )}
                >
                  Reviewer: {critCount} crit · {highCount} high
                </Badge>
                <Badge
                  variant="outline"
                  className={cn(
                    run.verifyStatus === "passed"
                      ? "border-[#8ab89d]/35 bg-[#8ab89d]/10 text-[#8ab89d]"
                      : run.verifyStatus === "failed"
                        ? "border-[#cf8a92]/35 bg-[#cf8a92]/10 text-[#cf8a92]"
                        : "text-muted-foreground"
                  )}
                >
                  Verify: {run.verifyStatus}
                </Badge>
                <Badge
                  variant="outline"
                  className={cn(
                    decisionStatus === "verified"
                      ? "border-[#8ab89d]/35 bg-[#8ab89d]/10 text-[#8ab89d]"
                      : decisionStatus === "failed"
                        ? "border-[#cf8a92]/35 bg-[#cf8a92]/10 text-[#cf8a92]"
                        : decisionStatus === "stale" || decisionStatus === "blocked"
                          ? "border-[#d6b277]/35 bg-[#d6b277]/10 text-[#d6b277]"
                          : "text-muted-foreground"
                  )}
                >
                  Gate: {decisionStatus}
                  {decisionId ? ` (${decisionId.slice(0, 10)})` : ""}
                </Badge>
              </div>
            </div>

            {decisionReasons.length > 0 && decisionStatus !== "verified" && (
              <div
                role="alert"
                className="mt-2 rounded-lg border border-[#d6b277]/35 bg-[#d6b277]/10 px-2.5 py-1.5 text-[11px] text-[#d6b277]"
              >
                {decisionReasons.join(" ")}
              </div>
            )}

            {run.reviewSummary && (
              <p className="mt-2.5 whitespace-pre-wrap text-xs text-muted-foreground">
                {run.reviewSummary}
              </p>
            )}

            {/* Reviewer Findings */}
            {run.reviewFindings.length > 0 && (
              <div className="mt-3 space-y-1.5">
                {run.reviewFindings.slice(0, 15).map((f, idx) => (
                  <div
                    key={`${run.id}_f_${idx}`}
                    className="flex items-start gap-2 rounded-lg border border-border/70 bg-background/60 px-2.5 py-2 text-xs"
                  >
                    <span
                      className={cn(
                        "mt-0.5 shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase",
                        severityClasses(f.severity)
                      )}
                    >
                      {f.severity}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-mono text-[11px] text-foreground/90">
                        {f.file}
                        {f.line ? `:${f.line}` : ""}
                      </div>
                      <div className="mt-0.5 text-muted-foreground">{f.issue}</div>
                      {f.fix && (
                        <div className="mt-0.5 text-[11px] text-muted-foreground/80">
                          Fix: {f.fix}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {run.reviewFindings.length > 15 && (
                  <div className="px-1 font-mono text-[11px] text-muted-foreground">
                    +{run.reviewFindings.length - 15} more finding(s)
                  </div>
                )}
              </div>
            )}

            {/* Diff Preview */}
            {run.diffPreview && (
              <div className="mt-3 overflow-hidden rounded-lg border border-border bg-muted/45 dark:bg-[#0c0c0f]">
                <div className="flex items-center justify-between border-b border-border/60 px-3 py-1.5 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <FileDiff className="size-3.5" />
                    Worktree Diff Preview
                  </span>
                  <span className="font-mono text-[10.5px]">
                    {run.changedFiles.slice(0, 3).join(", ")}
                    {run.changedFiles.length > 3 ? ` +${run.changedFiles.length - 3}` : ""}
                  </span>
                </div>
                <pre className="max-h-56 overflow-auto p-2.5 font-mono text-[11px] leading-relaxed">
                  {allDiffLines.slice(0, 120).map((line, i) => (
                    <div
                      key={i}
                      className={cn(
                        "px-1",
                        line.startsWith("+") && !line.startsWith("+++")
                          ? "bg-emerald-500/10 text-emerald-800 dark:bg-[#8ab89d]/10 dark:text-[#b7d7c4]"
                          : line.startsWith("-") && !line.startsWith("---")
                            ? "bg-rose-500/10 text-rose-800 dark:bg-[#cf8a92]/10 dark:text-[#dfb1b6]"
                            : "text-muted-foreground"
                      )}
                    >
                      {line}
                    </div>
                  ))}
                  {allDiffLines.length > 120 && (
                    <div className="mt-1 px-1 text-[10.5px] text-muted-foreground">
                      ... +{allDiffLines.length - 120} more diff line(s)
                    </div>
                  )}
                </pre>
              </div>
            )}

            {/* Actions */}
            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {!isAudit ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isBusy || mergeBlockedByDecision}
                      title={mergeBlockedByDecision ? decisionReasons.join(" ") : undefined}
                      onClick={() => onApproveMerge(run.id)}
                      className="h-7 gap-1.5 border-[#2f6f4f]/30 bg-[#2f6f4f]/10 text-xs text-[#2f6f4f] hover:bg-[#2f6f4f]/15 dark:border-[#8ab89d]/35 dark:bg-[#8ab89d]/10 dark:text-[#8ab89d] dark:hover:bg-[#8ab89d]/20 dark:hover:text-[#a8d0b8]"
                    >
                      {isBusy ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <GitMerge className="size-3" />
                      )}
                      Approve &amp; Merge
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() =>
                        setOpenFeedbackId((cur) => (cur === run.id ? null : run.id))
                      }
                      className="h-7 gap-1.5 text-xs"
                    >
                      <MessageSquarePlus className="size-3" />
                      Request Changes
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => onDiscard(run.id)}
                      className="h-7 gap-1.5 text-xs text-muted-foreground"
                    >
                      <Trash2 className="size-3" />
                      Discard
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isBusy || run.reviewFindings.length === 0}
                      onClick={() => onConvertAuditToTasks(run.id)}
                      className="h-7 gap-1.5 border-[#8ab89d]/35 bg-[#8ab89d]/10 text-xs text-[#8ab89d] hover:bg-[#8ab89d]/20"
                    >
                      <Wrench className="size-3" />
                      Convert to Board Tasks
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() => onApproveMerge(run.id)}
                      className="h-7 gap-1.5 text-xs text-muted-foreground"
                    >
                      <CheckCircle2 className="size-3" />
                      Mark Complete
                    </Button>
                  </>
                )}
              </div>
              {run.verifyCommand && (
                <span className="font-mono text-[11px] text-muted-foreground">
                  {run.verifyCommand}
                </span>
              )}
            </div>

            {openFeedbackId === run.id && (
              <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-border bg-background/80 p-2">
                <input
                  type="text"
                  value={feedback}
                  onChange={(e) =>
                    setFeedbackByRun((prev) => ({ ...prev, [run.id]: e.target.value }))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && feedback.trim() && !isBusy) {
                      void onRequestChanges(run.id, feedback.trim()).then((ok) => {
                        if (ok) {
                          setFeedbackByRun((prev) => ({ ...prev, [run.id]: "" }));
                          setOpenFeedbackId(null);
                        }
                      });
                    }
                  }}
                  placeholder="Describe requested changes (resumes Auto-Fixer in this worktree)..."
                  className="flex-1 bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                <Button
                  size="sm"
                  disabled={!feedback.trim() || isBusy}
                  onClick={() => {
                    void onRequestChanges(run.id, feedback.trim()).then((ok) => {
                      if (ok) {
                        setFeedbackByRun((prev) => ({ ...prev, [run.id]: "" }));
                        setOpenFeedbackId(null);
                      }
                    });
                  }}
                  className="h-7 text-xs"
                >
                  Send to Fixer
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
