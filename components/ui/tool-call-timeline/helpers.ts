"use client";

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useLocale } from "@/hooks/use-locale";
import { stringifyToolValue, useTicker, type ToolCall, type ToolCallStatus } from "@/lib/ai-chat";
import { toTime } from "@/lib/relative-time";
import { useUIConfig } from "@/lib/ui-config";
import {
  DEFAULT_TOOL_CALL_TIMELINE_LABELS,
  NO_CLASSES,
  STATUSES,
  TENTHS_UNTIL,
  type CodeView,
  type RowSettings,
  type SettingsInput,
  type ToolCallTimelineLabels,
  type ToolCallTimelineLabelsInput,
} from "./types";

export function normalizeStatus(status: unknown): ToolCallStatus {
  return STATUSES.includes(status as ToolCallStatus) ? (status as ToolCallStatus) : "pending";
}

export function flatten(calls: readonly ToolCall[] | undefined, out: ToolCall[] = []): ToolCall[] {
  for (const call of calls ?? []) {
    out.push(call);
    if (call.steps?.length) flatten(call.steps, out);
  }
  return out;
}

export const hasContent = (node: ReactNode) =>
  node !== undefined &&
  node !== null &&
  node !== false &&
  node !== true &&
  !(typeof node === "string" && !node.trim());

export function mergeLabels(input: ToolCallTimelineLabelsInput | undefined): ToolCallTimelineLabels {
  if (!input) return DEFAULT_TOOL_CALL_TIMELINE_LABELS;
  return {
    ...DEFAULT_TOOL_CALL_TIMELINE_LABELS,
    ...input,
    status: { ...DEFAULT_TOOL_CALL_TIMELINE_LABELS.status, ...input.status },
  };
}

export function overallStatus(flat: readonly ToolCall[]): ToolCallStatus | null {
  if (!flat.length) return null;
  const seen = new Set(flat.map((call) => normalizeStatus(call.status)));
  for (const status of ["running", "awaiting-approval", "error", "pending", "canceled"] as const) {
    if (seen.has(status)) return status;
  }
  return "complete";
}

export function totalElapsed(calls: readonly ToolCall[], now: number | null): number | null {
  let start = Infinity;
  let end = -Infinity;
  let sum = 0;
  let measured = false;
  for (const call of calls) {
    const begin = toTime(call.startedAt);
    const duration =
      typeof call.durationMs === "number" && Number.isFinite(call.durationMs) ? Math.max(0, call.durationMs) : null;
    if (begin === null) {
      if (duration !== null) {
        sum += duration;
        measured = true;
      }
      continue;
    }
    const running = normalizeStatus(call.status) === "running";
    const finish = toTime(call.endedAt) ?? (duration !== null ? begin + duration : running ? now : null);
    if (finish === null) {
      if (running) return null;
      continue;
    }
    start = Math.min(start, begin);
    end = Math.max(end, finish);
  }
  if (start !== Infinity) return Math.max(0, end - start) + sum;
  return measured ? sum : null;
}

export function toCode(value: unknown): CodeView {
  if (typeof value !== "string") return { code: stringifyToolValue(value), language: "json" };
  const trimmed = value.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return { code: JSON.stringify(JSON.parse(trimmed), null, 2), language: "json" };
    } catch {
      // not json after all
    }
  }
  return { code: value, language: "text" };
}

export function hasDetails(
  call: ToolCall,
  status: ToolCallStatus,
  settings: Pick<RowSettings, "showInput" | "showOutput">
) {
  return Boolean(
    call.description ||
      (settings.showInput && call.input !== undefined) ||
      (settings.showOutput && call.output !== undefined) ||
      (status === "error" && call.error) ||
      call.logs?.length
  );
}

export function useDurationClock(
  live: boolean,
  pinned: number | null,
  elapsedAt: (now: number | null) => number | null
) {
  const ticking = live && pinned === null;
  const coarse = useTicker(ticking, 1000);
  const soon = elapsedAt(coarse);
  const fine = useTicker(ticking && (soon === null || soon < TENTHS_UNTIL), 100);
  return pinned ?? fine ?? coarse;
}

export function useRowSettings(input: SettingsInput): RowSettings {
  const {
    showInput, showOutput, showToolName, showDurations, renderInput, renderOutput,
    codeAccent, onApprove, onReject, onRetry, tone, color, now,
    locale: localeProp, labels: labelsProp, classNames,
  } = input;
  const uiLocale = useUIConfig().locale;
  const locale = useLocale(localeProp || uiLocale);
  const labels = useMemo(() => mergeLabels(labelsProp), [labelsProp]);
  const pinned = toTime(now ?? null);

  const handlers = useRef({ onApprove, onReject, onRetry });
  useEffect(() => {
    handlers.current = { onApprove, onReject, onRetry };
  }, [onApprove, onReject, onRetry]);
  const approve = useCallback((call: ToolCall) => handlers.current.onApprove?.(call), []);
  const reject = useCallback((call: ToolCall) => handlers.current.onReject?.(call), []);
  const retry = useCallback((call: ToolCall) => handlers.current.onRetry?.(call), []);
  const canApprove = Boolean(onApprove);
  const canReject = Boolean(onReject);
  const canRetry = Boolean(onRetry);

  return useMemo<RowSettings>(
    () => ({
      showInput, showOutput, showToolName, showDurations, renderInput, renderOutput,
      codeAccent: codeAccent || undefined,
      onApprove: canApprove ? approve : undefined,
      onReject: canReject ? reject : undefined,
      onRetry: canRetry ? retry : undefined,
      tone,
      color: color || undefined,
      pinned,
      locale,
      labels,
      classNames: classNames ?? NO_CLASSES,
    }),
    [
      showInput, showOutput, showToolName, showDurations, renderInput, renderOutput,
      codeAccent, canApprove, canReject, canRetry, approve, reject, retry,
      tone, color, pinned, locale, labels, classNames,
    ]
  );
}

export const statusKeyOf = (flat: readonly ToolCall[]) =>
  flat.map((call) => `${call.id}\u0001${normalizeStatus(call.status)}`).join("\u0000");
