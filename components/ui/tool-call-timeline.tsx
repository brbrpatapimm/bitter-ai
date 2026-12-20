"use client";

// Wingo UI Pro · https://wingo-ui.com/legal/license

import { useId, useMemo, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { Wrench } from "lucide-react";
import { summarizeToolCalls, type ToolCall, type ToolCallStatus } from "@/lib/ai-chat";
import { formatNumber } from "@/lib/number-format";
import { colorVars, toneClasses, type Tone } from "@/lib/tones";
import { useDefaults } from "@/lib/ui-config";
import { cn } from "@/lib/utils";
import {
  DEFAULT_TOOL_CALL_TIMELINE_LABELS,
  KEYFRAMES,
  SIZES,
  SIZE_STYLES,
  VARIANTS,
  type ToolCallHandler,
  type ToolCallItemProps,
  type ToolCallRenderer,
  type ToolCallStatusMarkerProps,
  type ToolCallTimelineLabels,
  type ToolCallTimelineLabelsInput,
  type ToolCallTimelineProps,
  type ToolCallTimelineSize,
  type ToolCallTimelineSlot,
  type ToolCallTimelineTone,
  type ToolCallTimelineVariant,
} from "./tool-call-timeline/types";
import { flatten, hasContent, overallStatus, useRowSettings } from "./tool-call-timeline/helpers";
import { ToolCallStatusMarker, TotalDuration } from "./tool-call-timeline/status-marker";
import { CallRow } from "./tool-call-timeline/call-row";
import { ToolCallItem } from "./tool-call-timeline/call-item";
import { TimelineCardView, TimelineInlineView } from "./tool-call-timeline/timeline-views";
import {
  findCurrentRunningCall,
  useExpandedToolCalls,
  useInlineAutoOpen,
  useStatusAnnouncements,
} from "./tool-call-timeline/hooks";

export { DEFAULT_TOOL_CALL_TIMELINE_LABELS, ToolCallStatusMarker, ToolCallItem };
export type {
  ToolCall, ToolCallStatus, ToolCallTimelineTone, ToolCallTimelineVariant,
  ToolCallTimelineSize, ToolCallTimelineSlot, ToolCallHandler, ToolCallRenderer,
  ToolCallTimelineLabels, ToolCallTimelineLabelsInput, ToolCallStatusMarkerProps,
  ToolCallItemProps, ToolCallTimelineProps,
};

function renderTimelineItems(params: {
  list: ToolCall[];
  look: ToolCallTimelineVariant;
  scale: ToolCallTimelineSize;
  inline: boolean;
  titleId: string;
  expanded: ReadonlySet<string>;
  toggle: (key: string) => void;
  settings: ReturnType<typeof useRowSettings>;
  emptyState: ReactNode;
}) {
  const { list, look, scale, inline, titleId, expanded, toggle, settings, emptyState } = params;
  const { labels, classNames: slots } = settings;
  if (list.length) {
    return (
      <ol
        data-slot="tool-call-timeline-list"
        aria-labelledby={look === "card" ? titleId : undefined}
        className={cn("flex min-w-0 flex-col", inline && SIZE_STYLES[scale].inset, slots.list)}
      >
        <AnimatePresence initial={false}>
          {list.map((call, index) => (
            <CallRow key={call.id} call={call} size={scale} last={index === list.length - 1} expanded={expanded} onToggle={toggle} settings={settings} />
          ))}
        </AnimatePresence>
      </ol>
    );
  }
  if (hasContent(emptyState)) return emptyState;
  return (
    <div data-slot="tool-call-timeline-empty" className={cn("flex items-center gap-3 py-1 text-sm text-muted-foreground", slots.empty)}>
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-foreground/5 [&_svg]:size-4"><Wrench /></span>
      {labels.empty}
    </div>
  );
}

function splitTimelineProps(merged: ToolCallTimelineProps) {
  const {
    calls, variant = "timeline", title, open: openProp, defaultOpen = false, onOpenChange,
    autoOpen = true, expandedKeys, defaultExpandedKeys, onExpandedKeysChange,
    expandErrors = true, showInput = true, showOutput = true, showToolName = true,
    showDurations = true, renderInput, renderOutput, codeMaxHeight = 240, codeAccent,
    onApprove, onReject, onRetry, size = "md", tone = "neutral", color, now, locale,
    emptyState, labels: labelsProp, classNames, className, style, ...domProps
  } = merged;
  return {
    opts: {
      look: (VARIANTS.includes(variant) ? variant : "timeline") as ToolCallTimelineVariant,
      scale: (SIZES.includes(size) ? size : "md") as ToolCallTimelineSize,
      safeTone: (Object.hasOwn(toneClasses, tone) ? tone : "neutral") as Tone,
      maxHeight: Number.isFinite(codeMaxHeight) && codeMaxHeight > 0 ? codeMaxHeight : 240,
      defaultOpen, autoOpen, expandErrors, showInput, showOutput, showToolName, showDurations,
    },
    calls, title, openProp, onOpenChange, expandedKeys, defaultExpandedKeys, onExpandedKeysChange,
    renderInput, renderOutput, codeAccent, onApprove, onReject, onRetry, color, now, locale,
    emptyState, labelsProp, classNames, className, style, domProps,
  };
}

export function ToolCallTimeline(toolCallTimelineProps: ToolCallTimelineProps) {
  const {
    opts, calls, title, openProp, onOpenChange, expandedKeys, defaultExpandedKeys, onExpandedKeysChange,
    renderInput, renderOutput, codeAccent, onApprove, onReject, onRetry, color, now, locale,
    emptyState, labelsProp, classNames, className, style, domProps: props,
  } = splitTimelineProps(useDefaults("tool-call-timeline", toolCallTimelineProps));

  const list = useMemo(() => (Array.isArray(calls) ? calls : []), [calls]);
  const flat = useMemo(() => flatten(list), [list]);
  const summary = useMemo(() => summarizeToolCalls(list), [list]);
  const overall = useMemo(() => overallStatus(flat), [flat]);
  const running = summary.running > 0;

  const settings = useRowSettings({
    showInput: opts.showInput, showOutput: opts.showOutput, showToolName: opts.showToolName,
    showDurations: opts.showDurations, renderInput, renderOutput, codeAccent, onApprove, onReject, onRetry,
    tone: opts.safeTone, color, now, locale, labels: labelsProp, classNames,
  });
  const id = useId();
  const titleId = `${id}-title`;
  const bodyId = `${id}-body`;

  const { expanded, toggle, detailIds, allOpen, toggleAll } = useExpandedToolCalls({
    flat, expandedKeys, defaultExpandedKeys, onExpandedKeysChange, expandErrors: opts.expandErrors, settings,
  });

  const inline = opts.look === "inline";
  const { open, setOpen, autoOpened, bodyRef } = useInlineAutoOpen({
    inline, autoOpen: opts.autoOpen, busy: running || summary.awaiting > 0,
    openProp, defaultOpen: opts.defaultOpen, onOpenChange,
  });
  const live = useStatusAnnouncements(flat, settings.labels);
  const formattedTotal = formatNumber(summary.total, settings.locale);
  const headline = hasContent(title) ? title : settings.labels.summary(summary.total, formattedTotal);
  const current = useMemo(() => findCurrentRunningCall(flat), [flat]);

  const liveRegion = (
    <span data-slot="tool-call-timeline-live" role="status" aria-live="polite" className="sr-only">
      {live.message ? <span key={live.count}>{live.message}</span> : null}
    </span>
  );
  const items = renderTimelineItems({ list, look: opts.look, scale: opts.scale, inline, titleId, expanded, toggle, settings, emptyState });
  const renderTotalDuration = (prefix: ReactNode) =>
    opts.showDurations && list.length ? (
      <TotalDuration calls={list} running={running} pinned={settings.pinned} locale={settings.locale} prefix={prefix} />
    ) : null;

  const rootProps = {
    "data-slot": "tool-call-timeline",
    "data-variant": opts.look,
    "data-size": opts.scale,
    "data-tone": color ? "custom" : opts.safeTone,
    "data-status": overall ?? undefined,
    style: { ...colorVars(color), "--tool-call-code-max": `${opts.maxHeight}px`, ...style } as CSSProperties,
    ...props,
  };
  const keyframes = <style href="ui-tool-call-timeline" precedence="ui-lab">{KEYFRAMES}</style>;
  const attention = overall === "awaiting-approval" || overall === "error" ? overall : null;

  if (opts.look === "card") {
    return (
      <TimelineCardView
        rootProps={rootProps} safeTone={opts.safeTone} color={color} className={className}
        keyframes={keyframes} items={items} liveRegion={liveRegion} listLength={list.length}
        overall={overall} attention={attention} summary={summary} title={title} titleId={titleId}
        headline={headline} formattedTotal={formattedTotal} settings={settings}
        detailIdsCount={detailIds.length} allOpen={allOpen} onToggleAll={toggleAll}
        renderTotalDuration={renderTotalDuration}
      />
    );
  }
  if (inline) {
    return (
      <TimelineInlineView
        rootProps={rootProps} safeTone={opts.safeTone} scale={opts.scale} color={color} className={className}
        keyframes={keyframes} items={items} liveRegion={liveRegion} listLength={list.length}
        running={running} current={current} headline={headline} attention={attention}
        open={open} bodyId={bodyId} bodyRef={bodyRef} settings={settings}
        onToggleOpen={() => { autoOpened.current = false; setOpen(!open); }}
        renderTotalDuration={renderTotalDuration}
      />
    );
  }
  return (
    <div {...rootProps} className={cn(toneClasses[opts.safeTone], "flex min-w-0 flex-col", className)}>
      {keyframes}
      {items}
      {liveRegion}
    </div>
  );
}
