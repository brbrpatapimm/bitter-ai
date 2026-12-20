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
  ShieldCheck,
  Square,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { OverviewActivitySummary } from "./types";

interface OverviewActivitySectionProps {
  activity: OverviewActivitySummary;
  compact?: boolean;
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
    return <CheckCircle2 className="size-3 shrink-0 text-emerald-500" />;
  }
  if (status === "failed") {
    return <XCircle className="size-3 shrink-0 text-destructive" />;
  }
  if (status === "cancelled") {
    return <Square className="size-2.5 shrink-0 text-muted-foreground" />;
  }
  if (status === "partial" || status === "blocked" || status === "completed_unverified") {
    return <AlertCircle className="size-3 shrink-0 text-amber-500" />;
  }
  if (status === "no_changes") {
    return <CircleDashed className="size-3 shrink-0 text-muted-foreground" />;
  }
  return <Clock className="size-3 shrink-0 text-muted-foreground" />;
}

function statusBadgeTone(status: OverviewActivitySummary["status"]): string {
  if (status === "verified") return "text-emerald-600 dark:text-emerald-400";
  if (status === "failed") return "text-destructive";
  if (status === "running" || status === "stopping") return "text-foreground";
  if (status === "partial" || status === "blocked" || status === "completed_unverified") {
    return "text-amber-600 dark:text-amber-300";
  }
  return "text-muted-foreground";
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
  onQuickVerify,
  onOpenDiff,
  onOpenFiles,
  onStopStreaming,
}: OverviewActivitySectionProps) {
  const [expanded, setExpanded] = React.useState(false);
  const isActive = activity.status === "running" || activity.status === "stopping";
  const isStopping = activity.status === "stopping";

  if (compact) {
    const showVerificationLine = activity.verificationState !== "not_run";
    return (
      <section aria-label="Agent activity" className="space-y-1.5 px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">Activity</span>
          <span
            data-activity-status={activity.status}
            className={cn(
              "inline-flex items-center gap-1.5 text-[11px] font-medium",
              statusBadgeTone(activity.status)
            )}
          >
            <StatusIcon status={activity.status} />
            <span>{activity.statusLabel}</span>
          </span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs text-foreground/90 transition-opacity hover:opacity-80 focus-visible:outline-none"
            title="Toggle activity details"
          >
            {expanded ? (
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-3 shrink-0 text-muted-foreground/70" />
            )}
            <span className="truncate">{activity.headline}</span>
          </button>

          {isActive && onStopStreaming ? (
            <Button
              type="button"
              variant="destructive"
              size="xs"
              aria-label={isStopping ? "Stopping active run" : "Abort active run"}
              disabled={isStopping}
              onClick={onStopStreaming}
              className="h-6 shrink-0 gap-1 px-2 text-[11px]"
            >
              <Square className="size-2.5" />
              <span>{isStopping ? "Stopping..." : "Stop"}</span>
            </Button>
          ) : (
            onQuickVerify && (
              <button
                type="button"
                onClick={onQuickVerify}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-foreground/[0.08] px-2 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none"
              >
                <ShieldCheck className="size-3" />
                <span>Verify</span>
              </button>
            )
          )}
        </div>

        {!expanded && showVerificationLine && (
          <div
            data-verification-state={activity.verificationState}
            className="truncate pl-4 font-mono text-[10.5px] text-muted-foreground"
            title={activity.verificationDetail}
          >
            {activity.verificationDetail}
          </div>
        )}

        {activity.fallbackFrom && (
          <p className="pl-4 text-[10.5px] text-amber-600 dark:text-amber-300">
            Fallback used (requested: {activity.fallbackFrom}).
          </p>
        )}

        {expanded && <ActivityDetailsGrid activity={activity} />}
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
