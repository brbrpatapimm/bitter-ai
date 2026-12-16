"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TablerSubtaskIcon } from "@/components/ui/tabler-icons";
import { presets } from "@/lib/motion";
import type { SubagentRunResult } from "@/lib/types";

/**
 * 01 · Quiet Monolith Strip — restrained native Bitter AI monochrome card
 * with whisper-ghost borders and a subtle filament shimmer while running.
 */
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
    <div
      data-subagent-style="quiet-monolith"
      className="overflow-hidden rounded-[10px] border border-foreground/[0.08] bg-foreground/[0.025] dark:border-white/[0.07] dark:bg-white/[0.025]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-foreground/[0.07] px-3 py-2 text-xs dark:border-white/[0.06]">
        <div className="flex items-center gap-2 text-foreground">
          <TablerSubtaskIcon className="size-3.5 text-muted-foreground" />
          <span className="font-medium">
            Sub-agents{agents.length > 1 ? ` (${agents.length})` : ""}
          </span>
          {autoSpawned && (
            <span className="font-mono text-[10px] text-muted-foreground">
              auto
            </span>
          )}
        </div>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {runningCount > 0
            ? `${doneCount}/${agents.length} running`
            : `${doneCount}/${agents.length} done`}
        </span>
      </div>

      {runningCount > 0 && (
        <div className="relative h-[1.5px] w-full overflow-hidden bg-border/60">
          <div className="bitter-update-filament-line absolute inset-y-0 w-[38%] bg-gradient-to-r from-transparent via-foreground/55 to-transparent" />
        </div>
      )}

      <div className="divide-y divide-foreground/[0.06] dark:divide-white/[0.055]">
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
                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors duration-150 hover:bg-foreground/[0.04] dark:hover:bg-white/[0.04]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  {agent.status === "running" ? (
                    <Loader2 className="size-3.5 shrink-0 animate-spin text-foreground" />
                  ) : agent.status === "failed" ? (
                    <AlertCircle className="size-3.5 shrink-0 text-destructive" />
                  ) : (
                    <Check className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-medium text-foreground">
                    {agent.role}
                  </span>
                  {agent.stepsCount > 0 && (
                    <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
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
                    className="overflow-hidden border-t border-foreground/[0.06] bg-background px-3 py-2.5 dark:border-white/[0.055]"
                  >
                    <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                      <span className="font-medium text-foreground/85">Task:</span>{" "}
                      {agent.prompt}
                    </p>
                    {agent.summary && (
                      <div
                        className={cn(
                          "mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-card/70 p-2.5 text-[11.5px] leading-relaxed",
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
