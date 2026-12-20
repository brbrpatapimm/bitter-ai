"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AnimatePresence } from "motion/react";
import { useControllableState } from "@/hooks/use-controllable-state";
import { colorVars, toneClasses, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { SIZES, type LiProps, type ToolCallItemProps, type ToolCallTimelineSize } from "./types";
import { normalizeStatus, useRowSettings } from "./helpers";
import { CallRow } from "./call-row";

export function ToolCallItem({
  call, last = false, expanded: expandedProp, defaultExpanded, onExpandedChange,
  expandErrors = true, showInput = true, showOutput = true, showToolName = true,
  showDurations = true, renderInput, renderOutput, codeMaxHeight = 240, codeAccent,
  onApprove, onReject, onRetry, size = "md", tone = "neutral", color, now, locale,
  labels, classNames, className, style, ...props
}: ToolCallItemProps) {
  const scale: ToolCallTimelineSize = SIZES.includes(size) ? size : "md";
  const safeTone: Tone = Object.hasOwn(toneClasses, tone) ? tone : "neutral";
  const status = normalizeStatus(call.status);
  const [open, setOpen] = useControllableState({
    value: expandedProp,
    defaultValue: defaultExpanded ?? (expandErrors && status === "error"),
    onChange: onExpandedChange,
  });
  const [inner, setInner] = useState<string[]>([]);
  const expanded = useMemo(() => new Set(open ? [call.id, ...inner] : inner), [open, inner, call.id]);
  const callId = call.id;
  const toggle = useCallback(
    (id: string) => {
      if (id === callId) setOpen((value) => !value);
      else setInner((keys) => (keys.includes(id) ? keys.filter((k) => k !== id) : [...keys, id]));
    },
    [callId, setOpen]
  );

  const failed = status === "error";
  const wasFailed = useRef(failed);
  useEffect(() => {
    const before = wasFailed.current;
    wasFailed.current = failed;
    if (failed && !before && expandErrors) setOpen(true);
  }, [failed, expandErrors, setOpen]);

  const settings = useRowSettings({
    showInput, showOutput, showToolName, showDurations, renderInput, renderOutput,
    codeAccent, onApprove, onReject, onRetry, tone: safeTone, color, now, locale, labels, classNames,
  });
  const maxHeight = Number.isFinite(codeMaxHeight) && codeMaxHeight > 0 ? codeMaxHeight : 240;

  return (
    <AnimatePresence initial={false}>
      <CallRow
        key={call.id} call={call} size={scale} last={last} expanded={expanded} onToggle={toggle} settings={settings}
        liProps={{
          ...props,
          "data-tone": color ? "custom" : safeTone,
          className: cn(toneClasses[safeTone], className),
          style: { ...colorVars(color), "--tool-call-code-max": `${maxHeight}px`, ...style } as CSSProperties,
        } as LiProps}
      />
    </AnimatePresence>
  );
}
