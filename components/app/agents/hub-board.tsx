"use client";

import * as React from "react";
import { Play, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { EngineeringTaskData, WorkflowRunData } from "@/lib/types";
import { maskBoardSensitiveText } from "@/lib/workflow/board-projection";
import { BOARD_COLUMNS } from "./types";

export function AgentHubBoard({
  tasks,
  runs,
  busyRunIds,
  onDeleteTask,
  onRunTask,
  onOpenReview,
}: {
  tasks: EngineeringTaskData[];
  runs: WorkflowRunData[];
  busyRunIds: Set<string>;
  onDeleteTask: (taskId: string) => void;
  onRunTask: (task: EngineeringTaskData) => void;
  onOpenReview: (runId: string) => void;
}) {
  return (
    <div
      role="region"
      aria-label="Multi-agent task board"
      className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4"
    >
      {BOARD_COLUMNS.map((col) => {
        const colTasks = tasks.filter((t) =>
          col.key === "backlog" ? t.status === "backlog" || t.status === "blocked" : t.status === col.key
        );
        return (
          <section
            key={col.key}
            aria-label={`${col.label} column (${colTasks.length})`}
            className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card/30 p-3"
          >
            <div className="flex items-center justify-between pb-1">
              <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
                <span className={cn("size-1.5 rounded-full", col.dotClass)} aria-hidden="true" />
                {col.label}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">{colTasks.length}</span>
            </div>

            {colTasks.map((task) => {
              const linkedRun = task.activeRunId ? runs.find((r) => r.id === task.activeRunId) : null;
              const isBusy = busyRunIds.has(task.id) || (linkedRun ? busyRunIds.has(linkedRun.id) : false);
              const activeStage = linkedRun?.stages.find(
                (s) => s.status === "running" || s.status === "waiting"
              );
              const modelActual =
                linkedRun?.stages.findLast?.((s) => Boolean(s.modelUsed))?.modelUsed ||
                linkedRun?.model ||
                "unknown";
              const safeSummary = maskBoardSensitiveText(
                linkedRun?.error || linkedRun?.reviewSummary || task.description || ""
              );
              return (
                <article
                  key={task.id}
                  aria-label={`Task ${task.title}`}
                  className="flex flex-col gap-2 rounded-lg border border-border bg-card/80 p-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium leading-snug text-foreground">
                        {maskBoardSensitiveText(task.title)}
                      </span>
                      {task.status === "blocked" && (
                        <span className="rounded border border-[#cf8a92]/35 bg-[#cf8a92]/10 px-1 py-0.2 font-mono text-[9.5px] text-[#cf8a92]">
                          blocked
                        </span>
                      )}
                      {linkedRun?.status === "awaiting_approval" && (
                        <span className="rounded border border-[#d6b277]/35 bg-[#d6b277]/10 px-1 py-0.2 font-mono text-[9.5px] text-[#d6b277]">
                          awaiting decision
                        </span>
                      )}
                      {linkedRun?.status === "stopped" && (
                        <span className="rounded border border-border bg-secondary px-1 py-0.2 font-mono text-[9.5px] text-muted-foreground">
                          cancelled
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onDeleteTask(task.id)}
                      className="shrink-0 text-muted-foreground/60 hover:text-foreground disabled:opacity-40"
                      title="Delete task"
                      aria-label={`Delete task ${task.title}`}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                  {safeSummary && (
                    <p className="line-clamp-2 text-[11px] text-muted-foreground">{safeSummary}</p>
                  )}
                  {linkedRun && (
                    <div
                      className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground"
                      data-decision-id={
                        String(
                          (
                            linkedRun.stages.find((s) => s.stageKey === "merge_gate")?.handoff
                              ?.verificationDecision as Record<string, unknown> | undefined
                          )?.decisionId ?? ""
                        ) || undefined
                      }
                      data-patch-fingerprint={
                        linkedRun.stages.find((s) => s.stageKey === "merge_gate")?.handoff
                          ?.patchFingerprint ?? undefined
                      }
                      data-decision-status={
                        String(
                          (
                            linkedRun.stages.find((s) => s.stageKey === "merge_gate")?.handoff
                              ?.verificationDecision as Record<string, unknown> | undefined
                          )?.status ??
                            (linkedRun.status === "stopped" || linkedRun.status === "discarded"
                              ? "cancelled"
                              : linkedRun.verifyStatus === "failed"
                                ? "failed"
                                : "untested")
                        )
                      }
                    >
                      <span>{activeStage?.role || linkedRun.currentStage || linkedRun.preset}</span>
                      <span>·</span>
                      <span>model: {modelActual}</span>
                      <span>·</span>
                      <span>attempt {(linkedRun.autoFixRounds ?? 0) + 1}</span>
                      <span>·</span>
                      <span>verify: {linkedRun.verifyStatus}</span>
                      {linkedRun.changedFiles.length > 0 && (
                        <>
                          <span>·</span>
                          <span>{linkedRun.changedFiles.length} file(s)</span>
                        </>
                      )}
                    </div>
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
                          disabled={isBusy}
                          onClick={() => onRunTask(task)}
                          aria-label={`Run task ${task.title}`}
                          className="h-6 gap-1 px-2 text-[10.5px]"
                        >
                          <Play className="size-2.5" />
                          Run
                        </Button>
                      )}
                      {linkedRun && (task.status === "in_review" || linkedRun.status === "awaiting_approval") && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => onOpenReview(linkedRun.id)}
                          aria-label={`Inspect evidence for ${task.title}`}
                          className="h-6 border-[#d6b277]/35 bg-[#d6b277]/10 px-2 text-[10.5px] text-[#d6b277]"
                        >
                          Review
                        </Button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}

            {colTasks.length === 0 && (
              <div className="rounded-lg border border-dashed border-border/50 px-2 py-5 text-center text-[11px] text-muted-foreground/70">
                Empty
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
