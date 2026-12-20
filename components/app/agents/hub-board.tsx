"use client";

import * as React from "react";
import { Play, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import type { EngineeringTaskData, WorkflowRunData } from "@/lib/types";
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
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
      {BOARD_COLUMNS.map((col) => {
        const colTasks = tasks.filter((t) =>
          col.key === "backlog" ? t.status === "backlog" || t.status === "blocked" : t.status === col.key
        );
        return (
          <div key={col.key} className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card/30 p-3">
            <div className="flex items-center justify-between pb-1">
              <span className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
                <span className={cn("size-1.5 rounded-full", col.dotClass)} />
                {col.label}
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">{colTasks.length}</span>
            </div>

            {colTasks.map((task) => {
              const linkedRun = task.activeRunId ? runs.find((r) => r.id === task.activeRunId) : null;
              return (
                <div key={task.id} className="flex flex-col gap-2 rounded-lg border border-border bg-card/80 p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <span className="text-xs font-medium leading-snug text-foreground">{task.title}</span>
                      {task.status === "blocked" && (
                        <span className="rounded border border-[#cf8a92]/35 bg-[#cf8a92]/10 px-1 py-0.2 font-mono text-[9.5px] text-[#cf8a92]">
                          blocked
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteTask(task.id)}
                      className="shrink-0 text-muted-foreground/60 hover:text-foreground"
                      title="Delete task"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                  {task.description && (
                    <p className="line-clamp-2 text-[11px] text-muted-foreground">{task.description}</p>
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
                          onClick={() => onRunTask(task)}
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
                          onClick={() => onOpenReview(linkedRun.id)}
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
  );
}
