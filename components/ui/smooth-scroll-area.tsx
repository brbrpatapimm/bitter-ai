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
 * Native GPU-accelerated container scroller (zero idle rAF loop).
 * Preserves the SmoothScrollHandle API without continuous 60fps CPU/GPU burn.
 */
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
    overlay,
    onScrollChange,
  },
  ref
) {
  const wrapperRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const onScrollChangeRef = React.useRef(onScrollChange);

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

    let rafId: number | null = null;
    const scheduleEmit = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        emitState();
      });
    };

    wrapper.addEventListener("scroll", scheduleEmit, { passive: true });
    const ro = new ResizeObserver(scheduleEmit);
    ro.observe(wrapper);
    ro.observe(content);

    scheduleEmit();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      wrapper.removeEventListener("scroll", scheduleEmit);
    };
  }, [emitState]);

  React.useImperativeHandle(
    ref,
    () => ({
      scrollToBottom: (immediate = false) => {
        const el = wrapperRef.current;
        if (!el) return;
        const target = Math.max(0, el.scrollHeight - el.clientHeight);
        el.scrollTo({ top: target, behavior: immediate ? "auto" : "smooth" });
      },
      scrollToPosition: (top: number, immediate = false) => {
        const el = wrapperRef.current;
        if (!el) return;
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        const clamped = Math.max(0, Math.min(max, top));
        el.scrollTo({ top: clamped, behavior: immediate ? "auto" : "smooth" });
      },
      scrollToElement: (targetEl: HTMLElement, offset = -20, immediate = false) => {
        const el = wrapperRef.current;
        if (!el) return;
        const wrapRect = el.getBoundingClientRect();
        const targetRect = targetEl.getBoundingClientRect();
        const targetTop = el.scrollTop + (targetRect.top - wrapRect.top) + offset;
        const max = Math.max(0, el.scrollHeight - el.clientHeight);
        const clamped = Math.max(0, Math.min(max, targetTop));
        el.scrollTo({ top: clamped, behavior: immediate ? "auto" : "smooth" });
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
