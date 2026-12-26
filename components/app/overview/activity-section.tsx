"use client";

import * as React from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  Clock,
  FileDiff,
  FolderOpen,
  Loader2,
  Square,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { OverviewActivitySummary } from "./types";

interface OverviewActivitySectionProps {
  activity: OverviewActivitySummary;
  compact?: boolean;
  taskProgress?: { done: number; total: number; pct: number } | null;
  onQuickVerify?: () => void;
  onOpenDiff?: () => void;
  onOpenFiles?: () => void;
  onStopStreaming?: () => void;
}

function StatusIcon({ status }: { status: OverviewActivitySummary["status"] }) {
  if (status === "running" || status === "stopping") {
    return <Loader2 className="size-3 shrink-0 animate-spin text-foreground" />;
  }
  if (status === "verified") {
    return <CheckCircle2 className="size-3 shrink-0 text-emerald-400/80" />;
  }
  if (status === "failed") {
    return <XCircle className="size-3 shrink-0 text-rose-400/80 dark:text-rose-300/85" />;
  }
  if (status === "cancelled") {
    return <Square className="size-2.5 shrink-0 text-muted-foreground/75" />;
  }
  if (status === "partial" || status === "blocked" || status === "completed_unverified") {
    return <AlertCircle className="size-3 shrink-0 text-amber-500/80 dark:text-amber-200/80" />;
  }
  if (status === "no_changes") {
    return <CircleDashed className="size-3 shrink-0 text-muted-foreground" />;
  }
  return <Clock className="size-3 shrink-0 text-muted-foreground" />;
}

function statusBadgeTone(status: OverviewActivitySummary["status"]): string {
  if (status === "verified") return "text-emerald-600/90 dark:text-emerald-300/85";
  if (status === "failed") return "text-rose-600/90 dark:text-rose-300/85";
  if (status === "running" || status === "stopping") return "text-foreground/85";
  if (status === "partial" || status === "blocked" || status === "completed_unverified") {
    return "text-amber-600/90 dark:text-amber-200/85";
  }
  return "text-muted-foreground/80";
}

function ActivityDetailsGrid({ activity }: { activity: OverviewActivitySummary }) {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-foreground/[0.06] pt-2.5 text-[10.5px]">
      <div>
        <dt className="text-muted-foreground">Changes</dt>
        <dd className="font-mono text-foreground">
          {activity.appliedFiles} saved
          {activity.pendingFiles > 0 ? ` · ${activity.pendingFiles} pending` : ""}
          {activity.skippedFiles > 0 ? ` · ${activity.skippedFiles} skipped` : ""}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Verification</dt>
        <dd
          data-verification-state={activity.verificationState}
          className="truncate font-mono text-foreground"
          title={activity.verificationDetail}
        >
          {activity.verificationDetail}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Model</dt>
        <dd className="truncate font-mono text-foreground" title={activity.modelActual}>
          {activity.modelActual}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Cost</dt>
        <dd className="font-mono text-foreground">{activity.costLabel}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Tokens</dt>
        <dd className="font-mono text-foreground">{activity.tokenUsageLabel}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Duration</dt>
        <dd className="font-mono text-foreground">{activity.durationLabel}</dd>
      </div>
    </dl>
  );
}

export function OverviewActivitySection({
  activity,
  compact = false,
  taskProgress = null,
  onQuickVerify,
  onOpenDiff,
  onOpenFiles,
  onStopStreaming,
}: OverviewActivitySectionProps) {
  const [expanded, setExpanded] = React.useState(false);
  const isActive = activity.status === "running" || activity.status === "stopping";
  const isStopping = activity.status === "stopping";

  if (compact) {
    const headlineNorm = activity.headline.trim().toLowerCase().replace(/[.]+$/, "");
    const detailNorm = (activity.verificationDetail || "").trim().toLowerCase().replace(/[.]+$/, "");
    const showVerificationLine =
      activity.verificationState !== "not_run" && detailNorm.length > 0 && detailNorm !== headlineNorm;
    const isFailed = activity.status === "failed";
    const isWarn =
      activity.status === "partial" ||
      activity.status === "blocked" ||
      activity.status === "completed_unverified";
    return (
      <section
        aria-label="Agent activity"
        className={cn(
          "rounded-[18px] p-3.5 transition-colors",
          isFailed
            ? "bg-gradient-to-br from-rose-400/[0.085] via-foreground/[0.028] to-foreground/[0.02]"
            : isWarn
              ? "bg-gradient-to-br from-amber-300/[0.07] via-foreground/[0.028] to-foreground/[0.02]"
              : "bg-foreground/[0.03]"
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            data-activity-status={activity.status}
            className={cn(
              "inline-flex items-center gap-1.5 text-[11px] font-medium",
              statusBadgeTone(activity.status)
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                isFailed
                  ? "bg-rose-300/90"
                  : activity.status === "verified"
                    ? "bg-emerald-300/85"
                    : isWarn
                      ? "bg-amber-200/85"
                      : "bg-muted-foreground/60"
              )}
            />
            <span>{activity.statusLabel}</span>
          </span>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-0.5 font-mono text-[10px] text-muted-foreground/75 transition-colors hover:text-foreground/85 focus-visible:outline-none"
            title="Toggle activity details"
          >
            <span>{expanded ? "Hide" : "Details"}</span>
            {expanded ? (
              <ChevronDown className="size-3" />
            ) : (
              <ChevronRight className="size-3" />
            )}
          </button>
        </div>

        <p className="mt-2 text-[12px] leading-snug text-foreground/85">
          {activity.headline}
        </p>

        {!expanded && showVerificationLine && (
          <p
            data-verification-state={activity.verificationState}
            className="mt-1 truncate font-mono text-[10px] text-muted-foreground/70"
            title={activity.verificationDetail}
          >
            {activity.verificationDetail}
          </p>
        )}

        {!expanded && !showVerificationLine && activity.verificationState !== "not_run" && (
          <span data-verification-state={activity.verificationState} className="sr-only">
            {activity.verificationDetail}
          </span>
        )}

        {activity.fallbackFrom && (
          <p className="mt-1 text-[10.5px] text-amber-600/85 dark:text-amber-200/80">
            Fallback used (requested: {activity.fallbackFrom}).
          </p>
        )}

        {/* 05B · Clean Fraction footer (no loading ring, no progress bar) */}
        <div className="mt-3 flex items-baseline justify-between gap-2">
          {taskProgress ? (
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono text-[14px] font-medium tabular-nums text-foreground/85">
                {taskProgress.done}/{taskProgress.total}
              </span>
              <span className="text-[10.8px] text-muted-foreground/75">tasks done</span>
            </div>
          ) : (
            <span className="font-mono text-[10.5px] text-muted-foreground/70">
              {activity.appliedFiles} saved
            </span>
          )}

          {isActive && onStopStreaming ? (
            <Button
              type="button"
              variant="destructive"
              size="xs"
              aria-label={isStopping ? "Stopping active run" : "Abort active run"}
              disabled={isStopping}
              onClick={onStopStreaming}
              className="h-6 shrink-0 gap-1 rounded-full px-3 text-[11px]"
            >
              <Square className="size-2.5" />
              <span>{isStopping ? "Stopping..." : "Stop"}</span>
            </Button>
          ) : (
            onQuickVerify && (
              <button
                type="button"
                onClick={onQuickVerify}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-foreground/[0.85] px-3 text-[11px] font-medium text-background transition-colors hover:bg-foreground focus-visible:outline-none"
              >
                <span>Verify</span>
              </button>
            )
          )}
        </div>

        {expanded && (
          <div className="mt-3">
            <ActivityDetailsGrid activity={activity} />
          </div>
        )}
      </section>
    );
  }

  return (
    <section aria-label="Agent activity" className="space-y-2.5 px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">Activity</span>
        <span
          data-activity-status={activity.status}
          className={cn(
            "inline-flex items-center gap-1.5 font-mono text-[10.5px] font-medium",
            statusBadgeTone(activity.status)
          )}
        >
          <StatusIcon status={activity.status} />
          <span>{activity.statusLabel}</span>
        </span>
      </div>

      <p className="text-xs leading-snug text-foreground/90">{activity.headline}</p>

      <ActivityDetailsGrid activity={activity} />

      {activity.fallbackFrom && (
        <p className="text-[10.5px] text-amber-600 dark:text-amber-300">
          Fallback used (requested: {activity.fallbackFrom}).
        </p>
      )}

      {(onOpenDiff || onOpenFiles || (isActive && onStopStreaming)) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {onOpenDiff && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onOpenDiff}
              className="h-7 gap-1 border border-foreground/[0.08] px-2 text-[11px] hover:bg-foreground/[0.06]"
            >
              <FileDiff className="size-3 text-muted-foreground" />
              <span>Review diff</span>
            </Button>
          )}
          {onOpenFiles && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onOpenFiles}
              className="h-7 gap-1 border border-foreground/[0.08] px-2 text-[11px] hover:bg-foreground/[0.06]"
            >
              <FolderOpen className="size-3 text-muted-foreground" />
              <span>View files</span>
            </Button>
          )}
          {isActive && onStopStreaming && (
            <Button
              type="button"
              variant="destructive"
              size="xs"
              aria-label={isStopping ? "Stopping active run" : "Abort active run"}
              disabled={isStopping}
              onClick={onStopStreaming}
              className="h-7 gap-1 px-2 text-[11px]"
            >
              <Square className="size-2.5" />
              <span>{isStopping ? "Stopping..." : "Stop"}</span>
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
