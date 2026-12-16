"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  MinusCircle,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { presets, springs } from "@/lib/motion";
import type { PlanStep } from "@/lib/types";

function FourDotSpinner({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={cn("ui-spinner-spin size-3.5 shrink-0 text-foreground/75", className)}
    >
      <circle cx="5" cy="5" r="1.65" opacity="0.95" />
      <circle cx="11" cy="5" r="1.65" opacity="0.55" />
      <circle cx="11" cy="11" r="1.65" opacity="0.35" />
      <circle cx="5" cy="11" r="1.65" opacity="0.75" />
    </svg>
  );
}

function StepStatusIcon({ status }: { status: PlanStep["status"] }) {
  switch (status) {
    case "done":
      return (
        <CheckCircle2
          strokeWidth={1.5}
          className="mt-[2px] size-4 shrink-0 text-muted-foreground/55"
        />
      );
    case "in_progress":
      return <FourDotSpinner className="mt-[2.5px] size-3.5 text-foreground/80" />;
    case "skipped":
      return (
        <MinusCircle
          strokeWidth={1.5}
          className="mt-[2px] size-4 shrink-0 text-muted-foreground/45"
        />
      );
    case "failed":
      return (
        <XCircle
          strokeWidth={1.65}
          className="mt-[2px] size-4 shrink-0 text-rose-500/85 dark:text-rose-400"
        />
      );
    default:
      return (
        <Circle
          strokeWidth={1.5}
          className="mt-[2px] size-4 shrink-0 text-muted-foreground/50"
        />
      );
  }
}

export const AgentPlanCard = React.memo(function AgentPlanCard({
  steps,
  className,
}: {
  steps: PlanStep[];
  className?: string;
}) {
  const hasActive = Boolean(steps?.some((s) => s.status === "in_progress"));
  const hasFailed = Boolean(steps?.some((s) => s.status === "failed"));
  const allDone =
    Boolean(steps && steps.length > 0) &&
    steps.every((s) => s.status === "done" || s.status === "skipped");

  // Start collapsed for already-finished history items; start open while actively running
  const [open, setOpen] = React.useState<boolean>(() => !allDone || hasFailed);
  const userToggledRef = React.useRef(false);
  const wasActiveRef = React.useRef(hasActive);

  React.useEffect(() => {
    if (hasActive) {
      wasActiveRef.current = true;
    }
  }, [hasActive]);

  // Smoothly auto-collapse into the compact pill when a live run finishes cleanly
  React.useEffect(() => {
    if (userToggledRef.current) return;
    if (hasActive) {
      setOpen(true);
      return;
    }
    if (allDone && !hasFailed && wasActiveRef.current) {
      const timer = setTimeout(() => {
        if (!userToggledRef.current) {
          setOpen(false);
        }
      }, 320);
      return () => clearTimeout(timer);
    }
  }, [hasActive, allDone, hasFailed]);

  if (!steps || steps.length === 0) return null;

  const doneCount = steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  const activeStep = steps.find((s) => s.status === "in_progress");
  const rightMeta = `${doneCount}/${steps.length}`;

  const handleToggle = () => {
    userToggledRef.current = true;
    setOpen((prev) => !prev);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={springs.smooth}
      role="region"
      aria-label="Task progress"
      className={cn("space-y-1.5", className)}
    >
      {/* Compact Monochrome Split Pill Header */}
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        className="inline-flex max-w-full items-center overflow-hidden rounded-full border border-border bg-card text-xs shadow-[var(--surface-highlight)] transition-colors hover:border-control-border-hover"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 px-3 py-1 font-medium text-foreground">
          {activeStep ? (
            <FourDotSpinner className="size-3 text-muted-foreground" />
          ) : hasFailed ? (
            <XCircle className="size-3.5 shrink-0 text-rose-500/90 dark:text-rose-400" />
          ) : allDone ? (
            <Check className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <Circle className="size-3.5 shrink-0 text-muted-foreground/60" />
          )}
          <span className="truncate">
            {activeStep
              ? `${doneCount}/${steps.length} steps`
              : hasFailed
                ? `Stopped · ${doneCount}/${steps.length} steps`
                : `Done · ${steps.length} steps`}
          </span>
        </span>

        <span className="inline-flex shrink-0 items-center gap-1 border-l border-border bg-secondary/75 px-2.5 py-1 font-mono text-[11px] tabular-nums text-muted-foreground">
          <span>{rightMeta}</span>
          {open ? (
            <ChevronDown className="size-3.5" />
          ) : (
            <ChevronRight className="size-3.5" />
          )}
        </span>
      </button>

      {/* Antigravity-Style Clean Committed Checklist Card */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="drawer"
            {...presets.collapse}
            className="overflow-hidden"
          >
            <ul className="space-y-2 rounded-xl border border-border/80 bg-card/80 px-3.5 py-3 shadow-[var(--surface-highlight)]">
              {steps.map((step, idx) => {
                const isDone = step.status === "done";
                const isActive = step.status === "in_progress";
                const isSkipped = step.status === "skipped";
                const isFailed = step.status === "failed";

                return (
                  <li
                    key={`${idx}-${step.title}`}
                    className={cn(
                      "flex items-start gap-2.5 text-[13px] leading-[1.4] transition-colors",
                      isActive && "font-medium text-foreground",
                      isDone && "text-muted-foreground/65",
                      isSkipped && "text-muted-foreground/50 line-through",
                      isFailed && "text-rose-600 dark:text-rose-400",
                      !isActive && !isDone && !isSkipped && !isFailed && "text-foreground/85"
                    )}
                  >
                    <StepStatusIcon status={step.status} />
                    <span className="min-w-0 flex-1 break-words">{step.title}</span>
                  </li>
                );
              })}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
});
