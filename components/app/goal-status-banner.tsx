"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  CheckCircle2,
  ChevronDown,
  Pause,
  Play,
  ShieldAlert,
  Square,
  Target,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { springs } from "@/lib/motion";
import {
  formatGoalRoundLabel,
  type GoalStatus,
  type PersistedGoalState,
} from "@/lib/chat/goal-mode";

const STATUS_META: Record<
  GoalStatus,
  { label: string; dotClass: string; badgeClass: string }
> = {
  active: {
    label: "Running",
    dotClass: "bg-emerald-500 animate-pulse",
    badgeClass: "border-emerald-500/30 text-emerald-600 dark:text-emerald-400",
  },
  paused: {
    label: "Paused",
    dotClass: "bg-amber-500",
    badgeClass: "border-amber-500/30 text-amber-600 dark:text-amber-400",
  },
  completed: {
    label: "Completed",
    dotClass: "bg-emerald-500",
    badgeClass: "border-emerald-500/30 text-emerald-600 dark:text-emerald-400",
  },
  cancelled: {
    label: "Cancelled",
    dotClass: "bg-muted-foreground",
    badgeClass: "border-border text-muted-foreground",
  },
  blocked: {
    label: "Blocked",
    dotClass: "bg-rose-500",
    badgeClass: "border-rose-500/30 text-rose-600 dark:text-rose-400",
  },
  failed: {
    label: "Failed",
    dotClass: "bg-rose-500",
    badgeClass: "border-rose-500/30 text-rose-600 dark:text-rose-400",
  },
  max_rounds_reached: {
    label: "Max rounds",
    dotClass: "bg-amber-500",
    badgeClass: "border-amber-500/30 text-amber-600 dark:text-amber-400",
  },
};

export interface GoalStatusBannerProps {
  goal: PersistedGoalState | null;
  isStreaming: boolean;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onDismiss: () => void;
  onUpdateMaxRounds?: (maxRounds: number | null) => void;
}

const ROUND_LIMIT_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: "6 rounds", value: 6 },
  { label: "12 rounds", value: 12 },
  { label: "24 rounds", value: 24 },
  { label: "Unlimited (∞)", value: null },
];

export const GoalStatusBanner = React.memo(function GoalStatusBanner({
  goal,
  isStreaming,
  onPause,
  onResume,
  onCancel,
  onDismiss,
  onUpdateMaxRounds,
}: GoalStatusBannerProps) {
  const show = Boolean(goal);
  const meta = goal ? STATUS_META[goal.status] : STATUS_META.active;
  const isResumable =
    goal?.status === "paused" ||
    goal?.status === "blocked" ||
    goal?.status === "max_rounds_reached" ||
    goal?.status === "failed";
  const isTerminal = goal?.status === "completed" || goal?.status === "cancelled";

  return (
    <AnimatePresence initial={false}>
      {show && goal && (
        <motion.div
          initial={{ opacity: 0, y: 6, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 4, scale: 0.99 }}
          transition={springs.snappy}
          data-goal-status-banner={goal.status}
          className="mx-auto mb-2 max-w-[680px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-card/90 px-3 py-2 text-xs shadow-sm backdrop-blur-sm">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="relative flex size-5 shrink-0 items-center justify-center rounded-md bg-secondary/70">
                {goal.status === "completed" ? (
                  <CheckCircle2 className="size-3.5 text-emerald-500" />
                ) : goal.status === "blocked" || goal.status === "failed" ? (
                  <ShieldAlert className="size-3.5 text-rose-500" />
                ) : (
                  <Target className="size-3.5 text-foreground/80" />
                )}
                <span
                  className={cn(
                    "absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-card",
                    meta.dotClass
                  )}
                />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[11px] font-medium text-foreground">
                    /goal
                  </span>
                  <Badge
                    variant="outline"
                    className={cn("h-4 px-1.5 font-mono text-[9.5px]", meta.badgeClass)}
                  >
                    {meta.label}
                  </Badge>
                  {!isTerminal && onUpdateMaxRounds ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          title="Change max autonomous rounds"
                          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-mono text-[10px] tabular-nums text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                        >
                          <span>{formatGoalRoundLabel(goal)}</span>
                          <ChevronDown className="size-2.5 opacity-70" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" side="top" className="w-36">
                        {ROUND_LIMIT_OPTIONS.map((opt) => (
                          <DropdownMenuItem
                            key={String(opt.value)}
                            onSelect={() => onUpdateMaxRounds(opt.value)}
                            className={cn(
                              "text-xs",
                              goal.maxRounds === opt.value && "font-medium text-foreground"
                            )}
                          >
                            {opt.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                      {formatGoalRoundLabel(goal)}
                    </span>
                  )}
                  <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                    · {goal.totalSteps} step{goal.totalSteps === 1 ? "" : "s"} · {goal.totalToolCalls} tool{goal.totalToolCalls === 1 ? "" : "s"}
                  </span>
                  {goal.lastVerificationStatus !== "pending" && (
                    <span
                      className={cn(
                        "hidden font-mono text-[10px] sm:inline",
                        goal.lastVerificationStatus === "passed"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : goal.lastVerificationStatus === "failed"
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-muted-foreground"
                      )}
                    >
                      · verify:{goal.lastVerificationStatus}
                    </span>
                  )}
                </div>
                <p
                  title={goal.objective}
                  className="truncate text-[11.5px] text-muted-foreground"
                >
                  {goal.objective}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {goal.status === "active" && (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={onPause}
                    title="Pause autonomous goal loop"
                    className="h-6 gap-1 rounded-md px-2 text-[11px]"
                  >
                    <Pause className="size-3" />
                    <span>Pause</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={onCancel}
                    title="Cancel goal"
                    className="h-6 gap-1 rounded-md px-2 text-[11px] text-muted-foreground hover:text-rose-500"
                  >
                    <Square className="size-2.5 fill-current" />
                    <span>Cancel</span>
                  </Button>
                </>
              )}
              {isResumable && (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={isStreaming}
                    onClick={onResume}
                    title="Resume goal from checkpoint"
                    className="h-6 gap-1 rounded-md px-2 text-[11px]"
                  >
                    <Play className="size-3 fill-current" />
                    <span>{goal.status === "max_rounds_reached" ? "Continue" : "Resume"}</span>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={onCancel}
                    title="Cancel goal"
                    className="h-6 rounded-md px-1.5 text-[11px] text-muted-foreground hover:text-rose-500"
                  >
                    Cancel
                  </Button>
                </>
              )}
              {isTerminal && (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  onClick={onDismiss}
                  aria-label="Dismiss goal status"
                  title="Dismiss"
                  className="size-6 rounded-md text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </Button>
              )}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
});
