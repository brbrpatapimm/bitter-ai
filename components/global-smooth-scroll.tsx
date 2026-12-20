"use client";

import * as React from "react";

interface ScrollInertiaEntry {
  currentTop: number;
  targetTop: number;
  maxScroll: number;
  lastTs: number;
}

const SCROLL_STIFFNESS = 11.5;
const WHEEL_MULTIPLIER = 1.05;
const SETTLE_EPSILON_PX = 0.35;

const SKIP_TAGS = new Set(["TEXTAREA", "SELECT", "CANVAS"]);

function isExcludedElement(el: HTMLElement): boolean {
  if (el.getAttribute("data-native-scroll") === "true") return true;
  if (el.getAttribute("data-scroll-physics") === "lenis-silky-momentum") return true;
  if (el.classList.contains("monaco-editor") || el.classList.contains("xterm")) return true;
  return false;
}

function canScrollElementInDirection(el: HTMLElement, deltaY: number): boolean {
  const maxScroll = el.scrollHeight - el.clientHeight;
  if (maxScroll <= 2) return false;
  if (deltaY < 0) return el.scrollTop > 0.5;
  if (deltaY > 0) return el.scrollTop < maxScroll - 0.5;
  return false;
}

function isScrollableOverflow(el: HTMLElement): boolean {
  if (el === document.documentElement || el === document.body) {
    return el.scrollHeight > el.clientHeight + 2;
  }
  const style = window.getComputedStyle(el);
  return style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "overlay";
}

/**
 * Finds the nearest vertical scrollable ancestor that should receive smooth wheel
 * inertia. Returns null if an inner editor/terminal or SmoothScrollArea owns the wheel.
 */
export function findSmoothScrollTarget(
  startTarget: EventTarget | null,
  deltaY: number
): HTMLElement | null {
  let node = startTarget instanceof HTMLElement ? startTarget : null;
  while (node) {
    if (isExcludedElement(node)) return null;
    if (SKIP_TAGS.has(node.tagName)) return null;
    if (node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 2 && isScrollableOverflow(node)) {
      if (canScrollElementInDirection(node, deltaY)) return node;
      const style = window.getComputedStyle(node);
      if (style.overscrollBehaviorY === "contain" || node.getAttribute("data-lenis-prevent") === "true") {
        return null;
      }
    }
    node = node.parentElement;
  }
  const docScroller = document.scrollingElement as HTMLElement | null;
  if (docScroller && canScrollElementInDirection(docScroller, deltaY)) {
    return docScroller;
  }
  return null;
}

function normalizeWheelDeltaY(e: WheelEvent, container: HTMLElement): number {
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 28;
  else if (e.deltaMode === 2) dy *= Math.max(120, container.clientHeight * 0.85);
  return dy;
}

/**
 * Global 60/120/144Hz frame-rate-independent wheel momentum enhancer.
 * Covers every overflow-y-auto/scroll panel, popover, modal, and page container
 * not already managed by SmoothScrollArea, Monaco, or xterm. Runs 0 rAF when idle.
 */
export function GlobalSmoothScroll() {
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const reducedMotionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    const active = new Map<HTMLElement, ScrollInertiaEntry>();
    let rafId: number | null = null;

    const stopAll = () => {
      active.clear();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now: number) => {
      rafId = null;
      for (const [el, state] of Array.from(active.entries())) {
        if (!el.isConnected) {
          active.delete(el);
          continue;
        }
        // User manually dragged scrollbar -> yield control immediately
        if (Math.abs(el.scrollTop - state.currentTop) > 4) {
          active.delete(el);
          continue;
        }
        const dt = Math.min(0.05, Math.max(0.001, (now - state.lastTs) / 1000));
        state.lastTs = now;
        const alpha = 1 - Math.exp(-SCROLL_STIFFNESS * dt);
        const diff = state.targetTop - state.currentTop;
        if (Math.abs(diff) <= SETTLE_EPSILON_PX) {
          el.scrollTop = state.targetTop;
          active.delete(el);
          continue;
        }
        state.currentTop += diff * alpha;
        el.scrollTop = state.currentTop;
      }
      if (active.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const ensureLoop = () => {
      if (rafId === null && active.size > 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        reducedMotionQuery?.matches ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
        Math.abs(e.deltaY) < 0.01
      ) {
        return;
      }
      // Preserve native 1:1 feel for ultra-fine precision trackpad pixel ticks
      if (e.deltaMode === 0 && Math.abs(e.deltaY) < 8) {
        return;
      }

      const target = findSmoothScrollTarget(e.target, e.deltaY);
      if (!target) return;

      const maxScroll = Math.max(0, target.scrollHeight - target.clientHeight);
      if (maxScroll <= 1) return;

      e.preventDefault();
      const dy = normalizeWheelDeltaY(e, target);
      const now = performance.now();
      const existing = active.get(target);
      const baseTop = existing ? existing.targetTop : target.scrollTop;
      const nextTarget = Math.max(0, Math.min(maxScroll, baseTop + dy * WHEEL_MULTIPLIER));

      active.set(target, {
        currentTop: existing ? existing.currentTop : target.scrollTop,
        targetTop: nextTarget,
        maxScroll,
        lastTs: now,
      });
      ensureLoop();
    };

    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("pointerdown", stopAll, { passive: true });
    window.addEventListener("touchstart", stopAll, { passive: true });

    return () => {
      stopAll();
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("pointerdown", stopAll);
      window.removeEventListener("touchstart", stopAll);
    };
  }, []);

  return null;
}
