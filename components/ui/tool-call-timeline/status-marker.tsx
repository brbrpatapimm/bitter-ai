"use client";

import type { ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Ban, Check, Hand, X } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import {
  TOOL_CALL_STATUS_TONES,
  formatDuration,
  getElapsed,
  type ToolCall,
  type ToolCallStatus,
} from "@/lib/ai-chat";
import { springs, usePrefersReducedMotion } from "@/lib/motion";
import { toneClasses } from "@/lib/tones";
import { cn } from "@/lib/utils";
import {
  KEYFRAMES,
  MARKER_LOOKS,
  SIZES,
  SIZE_STYLES,
  STATUS_MARKER,
  type ToolCallStatusMarkerProps,
  type ToolCallTimelineSize,
} from "./types";
import { normalizeStatus, totalElapsed, useDurationClock } from "./helpers";

export function CallDuration({
  call,
  status,
  pinned,
  locale,
  className,
}: {
  call: ToolCall;
  status: ToolCallStatus;
  pinned: number | null;
  locale: string;
  className?: string;
}) {
  const running = status === "running";
  const clock = useDurationClock(running, pinned, (now) => getElapsed(call, now));
  const ms = getElapsed(call, running ? clock : null);
  if (ms === null) return null;
  return (
    <span
      data-slot="tool-call-timeline-duration"
      className={cn("shrink-0 text-xs tabular-nums text-muted-foreground", className)}
    >
      <span className="sr-only">, </span>
      {formatDuration(ms, { locale })}
    </span>
  );
}

export function TotalDuration({
  calls,
  running,
  pinned,
  locale,
  prefix,
  className,
}: {
  calls: readonly ToolCall[];
  running: boolean;
  pinned: number | null;
  locale: string;
  prefix?: ReactNode;
  className?: string;
}) {
  const clock = useDurationClock(running, pinned, (now) => totalElapsed(calls, now));
  const ms = totalElapsed(calls, running ? clock : pinned);
  if (ms === null) return null;
  return (
    <>
      {prefix}
      <span className={cn("shrink-0 tabular-nums", className)}>{formatDuration(ms, { locale })}</span>
    </>
  );
}

function MarkerIcon({ status }: { status: ToolCallStatus }) {
  switch (status) {
    case "running":
      return <Spinner size="sm" tone="current" aria-hidden />;
    case "complete":
      return <Check strokeWidth={2.75} />;
    case "error":
      return <X strokeWidth={2.75} />;
    case "canceled":
      return <Ban strokeWidth={2.25} />;
    case "awaiting-approval":
      return <Hand strokeWidth={2.25} />;
    default:
      return null;
  }
}

export function ToolCallStatusMarker({
  status: statusProp,
  size = "md",
  className,
  ...props
}: ToolCallStatusMarkerProps) {
  const status = normalizeStatus(statusProp);
  const scale: ToolCallTimelineSize = SIZES.includes(size) ? size : "md";
  const reduced = usePrefersReducedMotion();
  const enter = reduced ? { opacity: 0 } : { opacity: 0, scale: 0.6 };
  const transition = reduced ? { duration: 0.15 } : status === "complete" ? springs.bouncy : springs.snappy;

  return (
    <span
      data-slot="tool-call-timeline-marker"
      data-status={status}
      aria-hidden
      className={cn(
        STATUS_MARKER,
        toneClasses[TOOL_CALL_STATUS_TONES[status]],
        MARKER_LOOKS[status],
        SIZE_STYLES[scale].marker,
        className
      )}
      {...props}
    >
      <style href="ui-tool-call-timeline" precedence="ui-lab">{KEYFRAMES}</style>
      {status === "awaiting-approval" && (
        <span
          data-slot="tool-call-timeline-ping"
          className="bitter-shimmer-motion pointer-events-none absolute inset-0 block rounded-full bg-(--tone)/40 animate-[ui-tool-call-timeline-ping_1.6s_cubic-bezier(0,0,0.2,1)_infinite]"
        />
      )}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={status}
          className="relative flex items-center justify-center"
          initial={enter}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ ...enter, transition: { duration: 0.12 } }}
          transition={transition}
        >
          <MarkerIcon status={status} />
        </motion.span>
      </AnimatePresence>
    </span>
  );
}
