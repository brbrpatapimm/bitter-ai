"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

export interface SmoothScrollState {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  progress: number;
  isNearBottom: boolean;
}

export interface SmoothScrollHandle {
  scrollToBottom: (immediate?: boolean) => void;
  scrollToPosition: (top: number, immediate?: boolean) => void;
  scrollToElement: (el: HTMLElement, offset?: number, immediate?: boolean) => void;
  resize: () => void;
  getElement: () => HTMLDivElement | null;
}

interface SmoothScrollAreaProps {
  children: React.ReactNode;
  className?: string;
  viewportClassName?: string;
  contentClassName?: string;
  hideScrollbar?: boolean;
  lerp?: number;
  wheelMultiplier?: number;
  overlay?: React.ReactNode;
  onScrollChange?: (state: SmoothScrollState) => void;
}

/**
 * Lenis Silky Momentum container scroller (60/120/144Hz frame-rate independent, 0% idle CPU).
 * Uses exponential decay (stiffness 7.8, multiplier 1.12) that starts rAF only on wheel/scroll
 * and stops completely once settled, with smart nested-scroll chaining and full SmoothScrollHandle sync.
 */
const DEFAULT_LENIS_STIFFNESS = 7.8;
const DEFAULT_WHEEL_MULTIPLIER = 1.12;

export const SmoothScrollArea = React.forwardRef<
  SmoothScrollHandle,
  SmoothScrollAreaProps
>(function SmoothScrollArea(
  {
    children,
    className,
    viewportClassName,
    contentClassName,
    hideScrollbar = false,
    lerp,
    wheelMultiplier = DEFAULT_WHEEL_MULTIPLIER,
    overlay,
    onScrollChange,
  },
  ref
) {
  const wrapperRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const onScrollChangeRef = React.useRef(onScrollChange);
  const scrollToRef = React.useRef<((top: number, immediate?: boolean) => void) | null>(null);
  const lastUserWheelUpAtRef = React.useRef<number>(0);

  const stiffness = React.useMemo(() => {
    if (typeof lerp !== "number" || !Number.isFinite(lerp)) {
      return DEFAULT_LENIS_STIFFNESS;
    }
    const clampedLerp = Math.min(0.45, Math.max(0.04, lerp));
    return -Math.log(1 - clampedLerp) * 60;
  }, [lerp]);

  React.useEffect(() => {
    onScrollChangeRef.current = onScrollChange;
  }, [onScrollChange]);

  const emitState = React.useCallback(() => {
    const el = wrapperRef.current;
    const cb = onScrollChangeRef.current;
    if (!el || !cb) return;
    const scrollTop = el.scrollTop;
    const scrollHeight = el.scrollHeight;
    const clientHeight = el.clientHeight;
    const maxScroll = Math.max(0, scrollHeight - clientHeight);
    const progress = maxScroll > 0 ? Math.min(1, Math.max(0, scrollTop / maxScroll)) : 1;
    const isNearBottom = maxScroll - scrollTop < 96;
    cb({ scrollTop, scrollHeight, clientHeight, progress, isNearBottom });
  }, []);

  React.useEffect(() => {
    const wrapper = wrapperRef.current;
    const content = contentRef.current;
    if (!wrapper || !content) return;

    // Cache maxScroll so 60/120/144Hz inertia step() never forces read-after-write layout reflow per frame
    let cachedMaxScroll = Math.max(0, wrapper.scrollHeight - wrapper.clientHeight);
    const refreshMaxScroll = () => {
      cachedMaxScroll = Math.max(0, wrapper.scrollHeight - wrapper.clientHeight);
      return cachedMaxScroll;
    };

    let emitRafId: number | null = null;
    const scheduleEmit = () => {
      if (emitRafId !== null) return;
      emitRafId = window.requestAnimationFrame(() => {
        emitRafId = null;
        emitState();
      });
    };

    // On-demand 60fps+ Lenis Silky Momentum wheel inertia engine (0% idle CPU when resting)
    let animRafId: number | null = null;
    let currentTop = wrapper.scrollTop;
    let targetTop = wrapper.scrollTop;
    let lastTs = 0;
    let isWriting = false;

    const clampScroll = (v: number) => Math.max(0, Math.min(cachedMaxScroll, v));

    const stopInertia = () => {
      if (animRafId !== null) {
        window.cancelAnimationFrame(animRafId);
        animRafId = null;
      }
      lastTs = 0;
      currentTop = wrapper.scrollTop;
      targetTop = wrapper.scrollTop;
    };

    const step = (ts: number) => {
      const dt = lastTs ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 1 / 60;
      lastTs = ts;

      // Use ResizeObserver-cached maxScroll — zero synchronous layout reads inside rAF!
      if (targetTop > cachedMaxScroll) targetTop = cachedMaxScroll;
      if (targetTop < 0) targetTop = 0;

      const alpha = 1 - Math.exp(-stiffness * dt);
      currentTop += (targetTop - currentTop) * alpha;

      if (Math.abs(targetTop - currentTop) < 0.35) {
        isWriting = true;
        wrapper.scrollTop = targetTop;
        isWriting = false;
        currentTop = targetTop;
        animRafId = null;
        lastTs = 0;
        scheduleEmit();
        return;
      }

      isWriting = true;
      wrapper.scrollTop = currentTop;
      isWriting = false;
      animRafId = window.requestAnimationFrame(step);
    };

    const startInertia = () => {
      if (animRafId === null) {
        lastTs = 0;
        animRafId = window.requestAnimationFrame(step);
      }
    };

    scrollToRef.current = (top: number, immediate = false) => {
      refreshMaxScroll();
      const clamped = clampScroll(top);
      if (immediate) {
        if (animRafId !== null) {
          window.cancelAnimationFrame(animRafId);
          animRafId = null;
        }
        lastTs = 0;
        isWriting = true;
        wrapper.scrollTop = clamped;
        isWriting = false;
        currentTop = clamped;
        targetTop = clamped;
        scheduleEmit();
        return;
      }
      if (animRafId === null) {
        currentTop = wrapper.scrollTop;
      }
      targetTop = clamped;
      startInertia();
    };

    const SCROLLABLE_CANDIDATE_TAGS = new Set([
      "DIV",
      "PRE",
      "TEXTAREA",
      "SECTION",
      "ASIDE",
      "MAIN",
      "UL",
      "OL",
      "NAV",
    ]);

    const onWheel = (e: WheelEvent) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
        Math.abs(e.deltaY) < 0.01
      ) {
        return;
      }

      // Smart nested-scroll chaining: skip expensive getComputedStyle on inline text/span/button/svg nodes
      let node = e.target as HTMLElement | null;
      while (node && node !== wrapper) {
        if (node.getAttribute("data-lenis-prevent") === "true") return;
        if (
          SCROLLABLE_CANDIDATE_TAGS.has(node.tagName) &&
          node.clientHeight > 0 &&
          node.scrollHeight > node.clientHeight + 2
        ) {
          const style = window.getComputedStyle(node);
          if (style.overflowY === "auto" || style.overflowY === "scroll") {
            const canUp = e.deltaY < 0 && node.scrollTop > 1;
            const canDown =
              e.deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight - 1;
            if (canUp || canDown) return;
          }
        }
        node = node.parentElement;
      }

      if (animRafId === null) {
        refreshMaxScroll();
      }
      if (cachedMaxScroll <= 1) return;

      e.preventDefault();
      if (e.deltaY < 0) {
        lastUserWheelUpAtRef.current = performance.now();
      } else if (e.deltaY > 0) {
        lastUserWheelUpAtRef.current = 0;
      }
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 28;
      else if (e.deltaMode === 2) dy *= wrapper.clientHeight * 0.85;

      if (animRafId === null) {
        currentTop = wrapper.scrollTop;
        targetTop = wrapper.scrollTop;
      }
      targetTop = clampScroll(targetTop + dy * wheelMultiplier);
      startInertia();
    };

    const onScroll = () => {
      if (!isWriting) {
        if (animRafId !== null && Math.abs(wrapper.scrollTop - currentTop) > 2) {
          stopInertia();
        } else if (animRafId === null) {
          currentTop = wrapper.scrollTop;
          targetTop = wrapper.scrollTop;
        }
      }
      scheduleEmit();
    };

    const onManualInterrupt = () => {
      if (animRafId !== null) stopInertia();
    };

    wrapper.addEventListener("wheel", onWheel, { passive: false });
    wrapper.addEventListener("scroll", onScroll, { passive: true });
    wrapper.addEventListener("pointerdown", onManualInterrupt, { passive: true });
    wrapper.addEventListener("touchstart", onManualInterrupt, { passive: true });
    const ro = new ResizeObserver(() => {
      refreshMaxScroll();
      scheduleEmit();
    });
    ro.observe(wrapper);
    ro.observe(content);

    scheduleEmit();

    return () => {
      scrollToRef.current = null;
      if (animRafId !== null) window.cancelAnimationFrame(animRafId);
      if (emitRafId !== null) window.cancelAnimationFrame(emitRafId);
      ro.disconnect();
      wrapper.removeEventListener("wheel", onWheel);
      wrapper.removeEventListener("scroll", onScroll);
      wrapper.removeEventListener("pointerdown", onManualInterrupt);
      wrapper.removeEventListener("touchstart", onManualInterrupt);
    };
  }, [emitState, stiffness, wheelMultiplier]);

  React.useImperativeHandle(
    ref,
    () => ({
      scrollToBottom: (immediate = false) => {
        const el = wrapperRef.current;
        if (!el) return;
        // Respect user scrolling upward during streaming: never yank back down within 750ms of wheel-up
        if (!immediate && performance.now() - lastUserWheelUpAtRef.current < 750) {
          return;
        }
        const target = Math.max(0, el.scrollHeight - el.clientHeight);
        if (scrollToRef.current) {
          scrollToRef.current(target, immediate);
        } else {
          el.scrollTo({ top: target, behavior: immediate ? "auto" : "smooth" });
        }
      },
      scrollToPosition: (top: number, immediate = false) => {
        const el = wrapperRef.current;
        if (!el) return;
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        const clamped = Math.max(0, Math.min(max, top));
        if (scrollToRef.current) {
          scrollToRef.current(clamped, immediate);
        } else {
          el.scrollTo({ top: clamped, behavior: immediate ? "auto" : "smooth" });
        }
      },
      scrollToElement: (targetEl: HTMLElement, offset = -20, immediate = false) => {
        const el = wrapperRef.current;
        if (!el) return;
        const wrapRect = el.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();
        const targetTop = el.scrollTop + (targetRect.top - wrapRect.top) + offset;
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        const clamped = Math.max(0, Math.min(max, targetTop));
        if (scrollToRef.current) {
          scrollToRef.current(clamped, immediate);
        } else {
          el.scrollTo({ top: clamped, behavior: immediate ? "auto" : "smooth" });
        }
      },
      resize: () => {
        emitState();
      },
      getElement: () => wrapperRef.current,
    }),
    [emitState]
  );

  return (
    <div className={cn("relative min-h-0 flex-1 overflow-hidden", className)}>
      <div
        ref={wrapperRef}
        data-scroll-physics="lenis-silky-momentum"
        style={{ scrollBehavior: "auto" }}
        className={cn(
          "h-full w-full overflow-x-hidden overflow-y-auto overscroll-contain",
          hideScrollbar && "no-scrollbar",
          viewportClassName
        )}
      >
        <div ref={contentRef} className={cn("min-h-full", contentClassName)}>
          {children}
        </div>
      </div>
      {overlay}
    </div>
  );
});
