"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  FileCode2,
  FileText,
  Globe,
  Loader2,
  Search,
  Sparkles,
  Terminal,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { presets, springs } from "@/lib/motion";
import type { PlanStep } from "@/lib/types";

function renderStepTitleMono(title: string): React.ReactNode {
  const parts = title.split(
    /(https?:\/\/\S+|`[^`]+`|(?<=^|\s)\/[a-zA-Z0-9_:-]+|\b[\w.-]+\.(?:tsx?|jsx?|rs|py|json|css|html|md|sql|sh|ps1|exe)\b)/g
  );
  return parts.map((part, i) => {
    if (!part) return null;
    if (/^https?:\/\//i.test(part)) {
      return (
        <span key={i} className="font-mono text-[11.5px] text-foreground/85 underline decoration-border underline-offset-2">
          {part}
        </span>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={i}
          className="rounded-[4px] border border-border/80 bg-secondary/80 px-1 py-[0.5px] font-mono text-[11px] text-foreground/90"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (/^\/[a-zA-Z0-9_:-]+$/.test(part)) {
      return (
        <span
          key={i}
          className="rounded-[4px] bg-secondary px-1 py-[0.5px] font-mono text-[11px] font-medium text-foreground/90"
        >
          {part}
        </span>
      );
    }
    if (/^[\w.-]+\.(?:tsx?|jsx?|rs|py|json|css|html|md|sql|sh|ps1|exe)$/.test(part)) {
      return (
        <span
          key={i}
          className="font-mono text-[11.5px] font-medium text-foreground/90 underline decoration-border underline-offset-2"
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function StepKindIcon({ title }: { title: string }) {
  const low = title.toLowerCase();
  const cls = "size-3.5 shrink-0 text-muted-foreground/80";
  if (/\b(run|command|exec|npm|git|build|test|verify|terminal|powershell|winget|cargo)\b/.test(low)) {
    return <Terminal className={cls} />;
  }
  if (/\b(search|find|grep|lookup|vane|query|queries|scout)\b/.test(low)) {
    return <Search className={cls} />;
  }
  if (/\b(web|url|http|scrape|research|sources|browser)\b/.test(low)) {
    return <Globe className={cls} />;
  }
  if (/\b(read|edit|write|update|inspect|file|folder|code|diff|patch|refactor)\b/.test(low)) {
    return <FileCode2 className={cls} />;
  }
  if (/\b(analyze|plan|planner|think|sub-?agent|classify)\b/.test(low)) {
    return <Sparkles className={cls} />;
  }
  return <FileText className={cls} />;
}

export function AgentPlanCard({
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
    steps.every((s) => s.status === "done");

  // Start collapsed for already-finished history items; start open while actively running
  const [open, setOpen] = React.useState<boolean>(() => !allDone || hasFailed);
  const userToggledRef = React.useRef(false);
  const wasActiveRef = React.useRef(hasActive);
  const startedAtRef = React.useRef<number | null>(hasActive ? Date.now() : null);
  const [elapsedMs, setElapsedMs] = React.useState<number | null>(null);

  // Track live elapsed duration while steps are actively executing
  React.useEffect(() => {
    if (hasActive) {
      wasActiveRef.current = true;
      if (startedAtRef.current === null) {
        startedAtRef.current = Date.now();
      }
      const tick = () => {
        if (startedAtRef.current !== null) {
          setElapsedMs(Date.now() - startedAtRef.current);
        }
      };
      tick();
      const timer = setInterval(tick, 250);
      return () => clearInterval(timer);
    } else if (startedAtRef.current !== null) {
      setElapsedMs(Date.now() - startedAtRef.current);
    }
  }, [hasActive]);

  // Smoothly auto-collapse into the 1-line Split Pill when a live run finishes cleanly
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

  const doneCount = steps.filter((s) => s.status === "done").length;
  const activeStep = steps.find((s) => s.status === "in_progress");
  const rightMeta =
    typeof elapsedMs === "number" && elapsedMs >= 100
      ? `${(elapsedMs / 1000).toFixed(1)}s`
      : `${doneCount}/${steps.length}`;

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
      {/* 2F Split Pill Header — pure neutral monochrome gray */}
      <button
        type="button"
        onClick={handleToggle}
        aria-expanded={open}
        className="inline-flex max-w-full items-center overflow-hidden rounded-full border border-border bg-card text-xs shadow-[var(--surface-highlight)] transition-colors hover:border-control-border-hover"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 px-3 py-1 font-medium text-foreground">
          {activeStep ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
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

      {/* Collapsible Drawer Card */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="drawer"
            {...presets.collapse}
            className="overflow-hidden"
          >
            <ul className="space-y-0.5 rounded-xl border border-border bg-card/85 p-1.5 shadow-[var(--surface-highlight)]">
              {steps.map((step, idx) => {
                const isDone = step.status === "done";
                const isActive = step.status === "in_progress";
                const isFailed = step.status === "failed";

                return (
                  <motion.li
                    key={`${idx}-${step.title}`}
                    layout="position"
                    initial={{ opacity: 0, y: 2 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                      ...springs.smooth,
                      delay: Math.min(idx * 0.025, 0.14),
                    }}
                    className={cn(
                      "flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] leading-snug transition-colors",
                      isActive && "bg-secondary/80 font-medium text-foreground",
                      isDone && "text-muted-foreground",
                      isFailed && "bg-rose-500/[0.06] text-rose-600 dark:text-rose-400",
                      !isActive && !isDone && !isFailed && "text-muted-foreground/70"
                    )}
                  >
                    <StepKindIcon title={step.title} />

                    <span className="min-w-0 flex-1 truncate" title={step.title}>
                      {renderStepTitleMono(step.title)}
                    </span>

                    <span className="inline-flex shrink-0 items-center">
                      {isActive ? (
                        <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
                      ) : isFailed ? (
                        <XCircle className="size-3.5 text-rose-500/90 dark:text-rose-400" />
                      ) : isDone ? (
                        <Check className="size-3.5 text-muted-foreground/85" />
                      ) : (
                        <Circle className="size-3 text-muted-foreground/40" />
                      )}
                    </span>
                  </motion.li>
                );
              })}
            </ul>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
