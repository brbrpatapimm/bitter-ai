"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useControllableState } from "@/hooks/use-controllable-state";
import { getToolCallTitle, type ToolCall, type ToolCallStatus } from "@/lib/ai-chat";
import { AUTO_CLOSE_MS, type ToolCallTimelineLabels } from "./types";
import { hasDetails, normalizeStatus, statusKeyOf, useRowSettings } from "./helpers";

type LiveState = {
  key: string;
  statuses: Map<string, ToolCallStatus>;
  said: Set<string>;
  message: string;
  count: number;
};

export function useStatusAnnouncements(flat: readonly ToolCall[], labels: ToolCallTimelineLabels) {
  const statusKey = statusKeyOf(flat);
  const [live, setLive] = useState<LiveState>(() => ({
    key: statusKey,
    statuses: new Map(flat.map((call) => [call.id, normalizeStatus(call.status)])),
    said: new Set(),
    message: "",
    count: 0,
  }));
  useEffect(() => {
    setLive((prev) => {
      if (prev.key === statusKey) return prev;
      const statuses = new Map<string, ToolCallStatus>();
      const said = new Set(prev.said);
      const messages: string[] = [];
      for (const call of flat) {
        const status = normalizeStatus(call.status);
        statuses.set(call.id, status);
        if (prev.statuses.get(call.id) === status || status === "pending") continue;
        const token = `${call.id}\u0001${status}`;
        if (said.has(token)) continue;
        said.add(token);
        messages.push(labels.announce(getToolCallTitle(call), labels.status[status] ?? status));
      }
      return {
        key: statusKey,
        statuses,
        said,
        message: messages.length ? messages.join(". ") : prev.message,
        count: prev.count + (messages.length ? 1 : 0),
      };
    });
  }, [statusKey, flat, labels]);
  return live;
}

export function useInlineAutoOpen(params: {
  inline: boolean;
  autoOpen: boolean;
  busy: boolean;
  openProp?: boolean;
  defaultOpen: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useControllableState({
    value: params.openProp,
    defaultValue: params.defaultOpen || (params.autoOpen && params.inline && params.busy),
    onChange: params.onOpenChange,
  });
  const autoOpened = useRef(!params.defaultOpen && params.autoOpen && params.inline && params.busy);
  const openNow = useRef(open);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { openNow.current = open; });
  useEffect(() => {
    if (!params.inline || !params.autoOpen) return;
    if (params.busy) {
      if (!openNow.current) {
        autoOpened.current = true;
        setOpen(true);
      }
      return;
    }
    if (!autoOpened.current) return;
    const timer = setTimeout(() => {
      if (!autoOpened.current) return;
      autoOpened.current = false;
      if (bodyRef.current?.contains(document.activeElement)) return;
      setOpen(false);
    }, AUTO_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [params.busy, params.autoOpen, params.inline, setOpen]);

  return { open, setOpen, autoOpened, bodyRef };
}

export function useExpandedToolCalls(params: {
  flat: readonly ToolCall[];
  expandedKeys?: string[];
  defaultExpandedKeys?: string[];
  onExpandedKeysChange?: (keys: string[]) => void;
  expandErrors: boolean;
  settings: ReturnType<typeof useRowSettings>;
}) {
  const { flat, expandedKeys, defaultExpandedKeys, onExpandedKeysChange, expandErrors, settings } = params;
  const errorKey = flat.filter((c) => normalizeStatus(c.status) === "error").map((c) => c.id).join("\u0000");
  const [expandedList, setExpanded] = useControllableState<string[]>({
    value: expandedKeys,
    defaultValue: expandErrors
      ? Array.from(new Set([...(defaultExpandedKeys ?? []), ...(errorKey ? errorKey.split("\u0000") : [])]))
      : (defaultExpandedKeys ?? []),
    onChange: onExpandedKeysChange,
  });
  const expanded = useMemo(() => new Set(expandedList), [expandedList]);
  const toggle = useCallback(
    (key: string) => setExpanded((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key])),
    [setExpanded]
  );

  const seenErrors = useRef<string[] | null>(null);
  useEffect(() => {
    const ids = errorKey ? errorKey.split("\u0000") : [];
    const before = seenErrors.current;
    seenErrors.current = ids;
    if (!expandErrors) return;
    const fresh = before === null ? ids : ids.filter((k) => !before.includes(k));
    if (!fresh.length) return;
    setExpanded((keys) => {
      const add = fresh.filter((k) => !keys.includes(k));
      return add.length ? [...keys, ...add] : keys;
    });
  }, [errorKey, expandErrors, setExpanded]);

  const detailIds = useMemo(
    () => flat.filter((c) => hasDetails(c, normalizeStatus(c.status), settings)).map((c) => c.id),
    [flat, settings]
  );
  const allOpen = detailIds.length > 0 && detailIds.every((k) => expanded.has(k));
  const toggleAll = () =>
    setExpanded((keys) => (allOpen ? keys.filter((k) => !detailIds.includes(k)) : Array.from(new Set([...keys, ...detailIds]))));

  return { expanded, toggle, detailIds, allOpen, toggleAll };
}

export function findCurrentRunningCall(flat: readonly ToolCall[]): ToolCall | undefined {
  for (let i = flat.length - 1; i >= 0; i--) {
    if (normalizeStatus(flat[i].status) === "running") return flat[i];
  }
  return undefined;
}
