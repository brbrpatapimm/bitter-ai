"use client";

import type { ReactNode, RefObject } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, CircleAlert, Hand, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import { TOOL_CALL_STATUS_TONES, getToolCallTitle, type ToolCall, type ToolCallStatus } from "@/lib/ai-chat";
import { press, springs, useMotionPreset, useMotionTransition, usePrefersReducedMotion } from "@/lib/motion";
import { formatNumber } from "@/lib/number-format";
import { toneClasses, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import {
  PANEL,
  PILL,
  SHIMMER,
  SIZE_STYLES,
  type RowSettings,
  type ToolCallTimelineSize,
} from "./types";
import { hasContent } from "./helpers";

function AttentionIcon({ attention }: { attention: "awaiting-approval" | "error" | null }) {
  if (attention === "awaiting-approval") return <Hand />;
  if (attention === "error") return <CircleAlert />;
  return <Wrench />;
}

export function TimelineCardView({
  rootProps, safeTone, color, className, keyframes, items, liveRegion,
  listLength, overall, attention, summary, title, titleId, headline, formattedTotal,
  settings, detailIdsCount, allOpen, onToggleAll, renderTotalDuration,
}: {
  rootProps: Record<string, unknown>;
  safeTone: Tone;
  color?: string;
  className?: string;
  keyframes: ReactNode;
  items: ReactNode;
  liveRegion: ReactNode;
  listLength: number;
  overall: ToolCallStatus | null;
  attention: "awaiting-approval" | "error" | null;
  summary: { complete: number; total: number };
  title?: ReactNode;
  titleId: string;
  headline: ReactNode;
  formattedTotal: string;
  settings: RowSettings;
  detailIdsCount: number;
  allOpen: boolean;
  onToggleAll: () => void;
  renderTotalDuration: (prefix: ReactNode) => ReactNode;
}) {
  const { labels, classNames: slots } = settings;
  const unfinished = overall === "running" || overall === "pending" || overall === "awaiting-approval";
  const meta = !listLength
    ? labels.empty
    : unfinished
      ? labels.progress(summary.complete, summary.total, formatNumber(summary.complete, settings.locale), formattedTotal)
      : hasContent(title)
        ? labels.summary(summary.total, formattedTotal)
        : "";

  return (
    <div {...rootProps} className={cn(toneClasses[safeTone], PANEL, "@container/tool-call-timeline flex min-w-0 flex-col p-3 sm:p-4", className)}>
      {keyframes}
      <div data-slot="tool-call-timeline-summary" className={cn("flex min-w-0 items-center gap-2.5 pb-2", slots.summary)}>
        <span
          aria-hidden data-slot="tool-call-timeline-icon"
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-xl bg-(--tone-soft) text-(--tone-soft-foreground) transition-colors duration-normal ease-smooth [&_svg]:size-4",
            attention && toneClasses[TOOL_CALL_STATUS_TONES[attention]],
            slots.summaryIcon
          )}
        >
          <AttentionIcon attention={attention} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span id={titleId} data-slot="tool-call-timeline-summary-title" className={cn("truncate text-[15px] leading-5 font-semibold tracking-tight", slots.summaryTitle)}>
            {headline}
          </span>
          <span data-slot="tool-call-timeline-summary-meta" className={cn("truncate text-xs leading-4 text-muted-foreground", slots.summaryMeta)}>
            {meta}
            {renderTotalDuration(meta ? " · " : null)}
          </span>
        </div>
        {overall === "running" ? (
          <Spinner size="sm" tone={safeTone} color={color || undefined} aria-hidden className="shrink-0" />
        ) : overall ? (
          <Badge size="sm" variant="soft" tone={TOOL_CALL_STATUS_TONES[overall]} className="shrink-0 @max-md/tool-call-timeline:sr-only">
            {labels.status[overall]}
          </Badge>
        ) : null}
        {detailIdsCount > 1 ? (
          <Tooltip content={allOpen ? labels.hideDetails : labels.showDetails}>
            <Button
              variant="ghost" size="icon-sm" radius="full"
              aria-label={allOpen ? labels.hideDetails : labels.showDetails}
              onClick={onToggleAll} className="-me-1 shrink-0 text-muted-foreground"
            >
              {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
            </Button>
          </Tooltip>
        ) : null}
      </div>
      {items}
      {liveRegion}
    </div>
  );
}

export function TimelineInlineView({
  rootProps, safeTone, scale, color, className, keyframes, items, liveRegion,
  listLength, running, current, headline, attention, open, bodyId, bodyRef,
  settings, onToggleOpen, renderTotalDuration,
}: {
  rootProps: Record<string, unknown>;
  safeTone: Tone;
  scale: ToolCallTimelineSize;
  color?: string;
  className?: string;
  keyframes: ReactNode;
  items: ReactNode;
  liveRegion: ReactNode;
  listLength: number;
  running: boolean;
  current?: ToolCall;
  headline: ReactNode;
  attention: "awaiting-approval" | "error" | null;
  open: boolean;
  bodyId: string;
  bodyRef: RefObject<HTMLDivElement | null>;
  settings: RowSettings;
  onToggleOpen: () => void;
  renderTotalDuration: (prefix: ReactNode) => ReactNode;
}) {
  const { labels, classNames: slots } = settings;
  const reduced = usePrefersReducedMotion();
  const collapse = useMotionPreset("collapse");
  const chevronTransition = useMotionTransition(springs.snappy);
  const lead = running && current ? labels.running(getToolCallTitle(current)) : headline;

  return (
    <div {...rootProps} className={cn(toneClasses[safeTone], "@container/tool-call-timeline flex min-w-0 flex-col items-start", className)}>
      {keyframes}
      {listLength ? (
        <>
          <motion.button
            type="button" data-slot="tool-call-timeline-summary"
            aria-expanded={open} aria-controls={bodyId} onClick={onToggleOpen}
            whileTap={reduced ? undefined : press.whileTap} transition={press.transition}
            className={cn(PILL, SIZE_STYLES[scale].pill, slots.summary)}
          >
            <span
              aria-hidden data-slot="tool-call-timeline-icon"
              className={cn(
                "me-0.5 flex shrink-0 items-center justify-center",
                scale === "sm" ? "[&_svg]:size-3" : "[&_svg]:size-3.5",
                attention === "awaiting-approval" && "text-warning-soft-foreground",
                attention === "error" && "text-destructive-soft-foreground",
                slots.summaryIcon
              )}
            >
              {running ? (
                <Spinner size={SIZE_STYLES[scale].pillIcon} tone={safeTone} color={color || undefined} aria-hidden />
              ) : (
                <AttentionIcon attention={attention} />
              )}
            </span>
            <span data-slot="tool-call-timeline-summary-title" className={cn("min-w-0 truncate", running && SHIMMER, slots.summaryTitle)}>
              {lead}
            </span>
            {renderTotalDuration(
              <>
                <span aria-hidden>·</span>
                <span className="sr-only">, </span>
              </>
            )}
            {attention ? (
              <>
                <span aria-hidden className="@max-md/tool-call-timeline:hidden">·</span>
                <span className={cn("shrink-0 font-medium @max-md/tool-call-timeline:sr-only", attention === "error" ? "text-destructive-soft-foreground" : "text-warning-soft-foreground")}>
                  <span className="sr-only">, </span>
                  {labels.status[attention]}
                </span>
              </>
            ) : null}
            <motion.span
              aria-hidden data-slot="tool-call-timeline-chevron"
              className={cn("flex shrink-0 rtl:-scale-x-100 [&_svg]:size-3.5", slots.chevron)}
              initial={false} animate={{ rotate: open ? 90 : 0 }} transition={chevronTransition}
            >
              <ChevronRight />
            </motion.span>
          </motion.button>
          <AnimatePresence initial={false}>
            {open && (
              <motion.div key="body" {...collapse} ref={bodyRef} id={bodyId} className="w-full overflow-hidden">
                <div className="pt-1">{items}</div>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      ) : (
        items
      )}
      {liveRegion}
    </div>
  );
}
