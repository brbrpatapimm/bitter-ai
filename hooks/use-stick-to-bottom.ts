import { useCallback, useEffect, useRef, useState, type RefCallback } from "react";
import { usePrefersReducedMotion } from "@/lib/motion";

// Wingo UI Pro · https://wingo-ui.com/legal/license

export type StickBehavior = "instant" | "smooth";

export type UseStickToBottomOptions = {
  // follow new content while the reader is at the bottom (default true). false never scrolls by itself
  enabled?: boolean;
  // px from the bottom that still counts as "at the bottom" (default 72)
  threshold?: number;
  // how to reach the bottom when the element attaches: "instant", "smooth" or false to stay at the top (default "instant")
  initial?: StickBehavior | false;
  // how to follow content that grows while stuck, e.g. a streaming answer (default "smooth")
  resize?: StickBehavior;
};

export type StickToBottom<T extends HTMLElement> = {
  // attach to the scrolling element (overflow-y-auto)
  scrollRef: RefCallback<T>;
  // attach to the element inside it that grows; without it the scroller's first child is watched
  contentRef: RefCallback<HTMLElement>;
  // the scroller sits within `threshold` of the bottom; re-renders only when it flips
  isAtBottom: boolean;
  // new content will be followed; false after the reader scrolls up, true again once they return or call scrollToBottom
  isFollowing: boolean;
  // scroll to the bottom and follow again (a "jump to latest" button, a message just sent)
  scrollToBottom: (behavior?: StickBehavior) => void;
  // stop following without scrolling (the reader opened something above)
  stopFollowing: () => void;
};

// chats, logs and streaming output: keeps a scroll container pinned to its bottom while content grows, lets go the
// moment the reader scrolls up (wheel, touch, keys, scrollbar) and picks up again when they come back down.
// following writes scrollTop in a rAF loop, never React state; the two booleans re-render only when they flip
export function useStickToBottom<T extends HTMLElement = HTMLDivElement>({
  enabled = true,
  threshold = 72,
  initial = "instant",
  resize = "smooth",
}: UseStickToBottomOptions = {}): StickToBottom<T> {
  const reduced = usePrefersReducedMotion();
  const [isAtBottom, setAtBottom] = useState(true);
  const [isFollowing, setFollowing] = useState(true);
  const scrollEl = useRef<T | null>(null);
  const contentEl = useRef<HTMLElement | null>(null);
  const following = useRef(true);
  const frame = useRef(0);
  const options = useRef({ enabled, threshold, resize, reduced });
  useEffect(() => {
    options.current = { enabled, threshold, resize, reduced };
  }, [enabled, threshold, resize, reduced]);

  const follow = useCallback((value: boolean) => {
    if (following.current === value) return;
    following.current = value;
    setFollowing(value);
  }, []);

  const cancel = useCallback(() => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);

  // eases toward a target that is re-read every frame, so content that keeps growing mid-animation is still caught
  const run = useCallback(
    (behavior: StickBehavior) => {
      const el = scrollEl.current;
      if (!el) return;
      cancel();
      if (behavior === "instant" || options.current.reduced) {
        el.scrollTop = el.scrollHeight;
        return;
      }
      const step = () => {
        const target = el.scrollHeight - el.clientHeight;
        const gap = target - el.scrollTop;
        if (gap <= 0.5) {
          el.scrollTop = target;
          frame.current = 0;
          return;
        }
        el.scrollTop += Math.max(1, gap * 0.22);
        frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    },
    [cancel],
  );

  const scrollToBottom = useCallback(
    (behavior: StickBehavior = "smooth") => {
      follow(true);
      run(behavior);
    },
    [follow, run],
  );

  const stopFollowing = useCallback(() => {
    cancel();
    follow(false);
  }, [cancel, follow]);

  const observe = useRef<(() => void) | null>(null);

  const scrollRef = useCallback<RefCallback<T>>(
    (el) => {
      scrollEl.current = el;
      if (!el) return;
      let lastTop = el.scrollTop;
      let lastHeight = el.scrollHeight;
      let measure = 0;

      const distance = () => el.scrollHeight - el.scrollTop - el.clientHeight;

      const onScroll = () => {
        const top = el.scrollTop;
        const height = el.scrollHeight;
        const near = distance() <= options.current.threshold;
        // moving up while the content did not shrink is the reader, not us (we only ever scroll down): let go at once,
        // even inside the threshold, so a streaming answer never drags them back. coming back down near the end re-sticks
        if (top < lastTop - 1 && height >= lastHeight) {
          cancel();
          follow(false);
        } else if (top > lastTop && near) follow(true);
        lastTop = top;
        lastHeight = height;
        setAtBottom(near);
      };

      // intent to read back arrives before the scroll position moves, which matters at the very bottom
      const onWheel = (event: WheelEvent) => {
        if (event.deltaY < 0 && el.scrollTop > 0) {
          cancel();
          follow(false);
        }
      };
      const onTouchStart = () => cancel();

      const onGrow = () => {
        if (measure) return;
        measure = requestAnimationFrame(() => {
          measure = 0;
          const near = distance() <= options.current.threshold;
          if (following.current && options.current.enabled && distance() > 0.5) run(options.current.resize);
          else setAtBottom(near);
          lastHeight = el.scrollHeight;
        });
      };

      const resizer = new ResizeObserver(onGrow);
      resizer.observe(el);
      const watch = () => {
        const target = contentEl.current ?? (el.firstElementChild as HTMLElement | null);
        if (target) resizer.observe(target);
      };
      watch();
      observe.current = watch;
      // a child swapped in later (an empty state replaced by the list) is observed too
      const mutations = new MutationObserver(watch);
      mutations.observe(el, { childList: true });

      el.addEventListener("scroll", onScroll, { passive: true });
      el.addEventListener("wheel", onWheel, { passive: true });
      el.addEventListener("touchstart", onTouchStart, { passive: true });

      if (initial && options.current.enabled) run(initial);
      else if (!initial) follow(false);
      setAtBottom(distance() <= options.current.threshold);

      return () => {
        cancelAnimationFrame(measure);
        cancel();
        resizer.disconnect();
        mutations.disconnect();
        observe.current = null;
        el.removeEventListener("scroll", onScroll);
        el.removeEventListener("wheel", onWheel);
        el.removeEventListener("touchstart", onTouchStart);
        scrollEl.current = null;
      };
    },
    // initial only matters on attach; the rest is read from options.current
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cancel, follow, run],
  );

  const contentRef = useCallback<RefCallback<HTMLElement>>((el) => {
    contentEl.current = el;
    if (el) observe.current?.();
  }, []);

  useEffect(() => cancel, [cancel]);

  return { scrollRef, contentRef, isAtBottom, isFollowing, scrollToBottom, stopFollowing };
}
