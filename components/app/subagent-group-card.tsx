"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import { presets } from "@/lib/motion";
import type { SubagentRunResult } from "@/lib/types";

export function SubagentGroupCard({
  agents,
  autoSpawned,
}: {
  agents: SubagentRunResult[];
  autoSpawned?: boolean;
}) {
  const [expandedIds, setExpandedIds] = React.useState<Record<string, boolean>>({});
  if (!agents || agents.length === 0) return null;

  const doneCount = agents.filter((a) => a.status === "done").length;
  const runningCount = agents.filter((a) => a.status === "running").length;

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/25 px-3.5 py-2 text-xs">
        <div className="flex items-center gap-2">
          <TablerSubtaskIcon className="size-3.5 text-foreground" />
          <span className="font-medium text-foreground">
            Parallel Sub-Agents ({agents.length})
          </span>
          {autoSpawned && (
            <span className="rounded-sm border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
              Auto
            </span>
          )}
        </div>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {runningCount > 0
            ? `${doneCount}/${agents.length} completed · running`
            : `${doneCount}/${agents.length} completed`}
        </span>
      </div>

      <div className="divide-y divide-border">
        {agents.map((agent) => {
          const isOpen = Boolean(expandedIds[agent.id]);
          const secs =
            typeof agent.durationMs === "number"
              ? `${(agent.durationMs / 1000).toFixed(1)}s`
              : null;

          return (
            <div key={agent.id} className="text-xs">
              <button
                type="button"
                onClick={() =>
                  setExpandedIds((prev) => ({ ...prev, [agent.id]: !prev[agent.id] }))
                }
                className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-secondary/30"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {agent.status === "running" ? (
                    <Loader2 className="size-3.5 shrink-0 animate-spin text-foreground" />
                  ) : agent.status === "failed" ? (
                    <AlertCircle className="size-3.5 shrink-0 text-destructive" />
                  ) : (
                    <CheckCircle2 className="size-3.5 shrink-0 text-positive" />
                  )}
                  <span className="truncate font-medium text-foreground">
                    {agent.role}
                  </span>
                  {agent.stepsCount > 0 && (
                    <span className="shrink-0 rounded-sm border border-border bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {agent.stepsCount} step{agent.stepsCount === 1 ? "" : "s"}
                    </span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground">
                  {secs && <span className="font-mono tabular-nums">{secs}</span>}
                  {isOpen ? (
                    <ChevronDown className="size-3.5" />
                  ) : (
                    <ChevronRight className="size-3.5" />
                  )}
                </div>
              </button>

              <AnimatePresence initial={false}>
                {isOpen && (
                  <motion.div
                    {...presets.collapse}
                    className="overflow-hidden border-t border-border bg-background/50 px-3.5 py-2.5"
                  >
                    <p className="text-[11px] text-muted-foreground">
                      <span className="font-medium text-text-secondary">Task:</span>{" "}
                      {agent.prompt}
                    </p>
                    {agent.summary && (
                      <div
                        className={cn(
                          "mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-card p-2.5 text-[11.5px] leading-relaxed",
                          agent.status === "failed"
                            ? "text-destructive"
                            : "text-text-secondary"
                        )}
                      >
                        {agent.summary}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>
    </div>
  );
}
