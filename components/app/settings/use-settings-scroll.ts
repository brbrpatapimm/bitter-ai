"use client";

import * as React from "react";

function hasNestedScrollableAncestor(target: HTMLElement | null, root: HTMLElement): boolean {
  let node = target;
  while (node && node !== root) {
    const style = window.getComputedStyle(node);
    const canScrollY =
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight + 2;
    if (canScrollY) return true;
    node = node.parentElement;
  }
  return false;
}

function normalizeWheelDeltaY(e: WheelEvent, clientHeight: number): number {
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 28;
  else if (e.deltaMode === 2) dy *= clientHeight * 0.85;
  return dy;
}

/**
 * Buttery 60fps inertia smooth wheel scrolling for Settings main panel (0% idle CPU burn).
 */
export function useSettingsSmoothScroll(
  open: boolean,
  activeTab: string
): React.RefObject<HTMLElement | null> {
  const scrollRef = React.useRef<HTMLElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;

    let rafId: number | null = null;
    let targetTop = el.scrollTop;
    let currentTop = el.scrollTop;
    let lastTs = 0;

    const clampScroll = (v: number) =>
      Math.max(0, Math.min(Math.max(0, el.scrollHeight - el.clientHeight), v));

    const step = (ts: number) => {
      const dt = lastTs ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 1 / 60;
      lastTs = ts;
      const alpha = 1 - Math.exp(-13.5 * dt);
      currentTop += (targetTop - currentTop) * alpha;

      if (Math.abs(targetTop - currentTop) < 0.35) {
        el.scrollTop = targetTop;
        currentTop = targetTop;
        rafId = null;
        lastTs = 0;
        return;
      }

      el.scrollTop = currentTop;
      rafId = window.requestAnimationFrame(step);
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) < 0.01) return;
      if (hasNestedScrollableAncestor(e.target as HTMLElement | null, el)) return;
      if (el.scrollHeight <= el.clientHeight + 1) return;

      e.preventDefault();
      const dy = normalizeWheelDeltaY(e, el.clientHeight);

      if (rafId === null) {
        currentTop = el.scrollTop;
        targetTop = el.scrollTop;
      }
      targetTop = clampScroll(targetTop + dy * 0.96);
      if (rafId === null) {
        lastTs = 0;
        rafId = window.requestAnimationFrame(step);
      }
    };

    const onManualScroll = () => {
      if (rafId === null) {
        currentTop = el.scrollTop;
        targetTop = el.scrollTop;
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", onManualScroll, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onManualScroll);
    };
  }, [open, activeTab]);

  React.useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = 0;
  }, [open, activeTab]);

  return scrollRef;
}
