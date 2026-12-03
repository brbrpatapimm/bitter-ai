"use client";

// Wingo UI · MIT License · https://wingo-ui.com/legal/license#mit

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
} from "react";
import Link from "next/link";
import { motion, useAnimate } from "motion/react";
import { arc } from "motion";
import { cn } from "@/lib/utils";
import { usePrefersReducedMotion } from "@/lib/motion";
import { useDefaults } from "@/lib/ui-config";

const MotionLink = motion.create(Link);

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

// zoom changes devicePixelRatio and fires resize, so the dot stays pixel-snapped
const subscribeToZoom = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};
const getPixelRatio = () => window.devicePixelRatio || 1;
const getServerPixelRatio = () => 1;

export type BounceSidebarItem =
  | string
  | { label: string; href?: string }
  | { label: string; heading: true };

export type BounceSidebarSize = "sm" | "md" | "lg";

// md is the original list; on touch screens every row is at least 44px tall
const SIZES = {
  sm: { row: "px-1 py-0.5 text-xs", heading: "text-[10px] pt-6" },
  md: { row: "p-1 text-sm", heading: "text-[11px] pt-7" },
  lg: { row: "px-1.5 py-1.5 text-base", heading: "text-xs pt-8" },
} as const;

// the dot is centered in the 24px gutter left of the labels
const GUTTER_CENTER = 11;

const custom = (color: string | undefined) =>
  color && color !== "auto" ? color : undefined;

export type BounceSidebarProps = Omit<ComponentProps<"ul">, "onChange"> & {
  items: BounceSidebarItem[];
  value?: number;
  defaultValue?: number;
  onChange?: (index: number) => void;
  dotColor?: string;
  dotSize?: number;
  size?: BounceSidebarSize;
  activeColor?: string;
  textColor?: string;
  duration?: number;
  arc?: number;
  headingColor?: string;
};

export function BounceSidebar(bounceSidebarProps: BounceSidebarProps) {
  const {
    items,
    value,
    defaultValue = 0,
    onChange,
    dotColor = "#FC4C01",
    dotSize: dotSizeProp = 6,
    size = "md",
    activeColor = "auto",
    textColor = "auto",
    duration = 0.25,
    arc: arcHeight = 14,
    headingColor = "",
    className,
    ...props
  } = useDefaults("bounce-sidebar", bounceSidebarProps);
  const [internalValue, setInternalValue] = useState(defaultValue);
  const activeIndex = value ?? internalValue;
  const dims = SIZES[size] ?? SIZES.md;
  const reduced = usePrefersReducedMotion();
  const active = custom(activeColor);
  const idle = custom(textColor);

  const [dot, animate] = useAnimate<HTMLSpanElement>();
  const listRef = useRef<HTMLUListElement>(null);
  const itemRefs = useRef<(HTMLLIElement | null)[]>([]);
  const prevY = useRef<number | null>(null);
  const activeRef = useRef(activeIndex);

  const pixelRatio = useSyncExternalStore(
    subscribeToZoom,
    getPixelRatio,
    getServerPixelRatio,
  );
  const dotSize = Math.round(Math.max(1, dotSizeProp) * pixelRatio) / pixelRatio;
  const [ready, setReady] = useState(false);

  // jumps the dot to the active row with no travel, for mount, font loads and layout changes
  const snapRef = useRef<() => void>(() => {});
  useIsomorphicLayoutEffect(() => {
    activeRef.current = activeIndex;
    snapRef.current = () => {
      const el = itemRefs.current[activeRef.current];
      if (!el || !dot.current) return;
      const dpr = window.devicePixelRatio || 1;
      const toY =
        Math.round((el.offsetTop + el.offsetHeight / 2 - dotSize / 2) * dpr) /
        dpr;
      animate(dot.current, { x: 0, y: toY }, { duration: 0 });
      prevY.current = toY;
      setReady(true);
    };
  });

  useIsomorphicLayoutEffect(() => {
    let cancelled = false;
    const snap = () => {
      if (!cancelled) snapRef.current();
    };

    snap();
    const raf = requestAnimationFrame(snap);
    document.fonts?.ready.then(snap);
    // a size change or a coarse pointer resizes the rows, so the dot follows without a hop
    const observer = new ResizeObserver(snap);
    if (listRef.current) observer.observe(listRef.current);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = itemRefs.current[activeIndex];
    if (!el || !dot.current) return;

    const dpr = window.devicePixelRatio || 1;
    const toY =
      Math.round((el.offsetTop + el.offsetHeight / 2 - dotSize / 2) * dpr) /
      dpr;

    if (prevY.current === null) {
      animate(dot.current, { x: 0, y: toY }, { duration: 0 });
      prevY.current = toY;
      return;
    }

    const fromY = prevY.current;
    const delta = toY - fromY;
    prevY.current = toY;
    if (delta === 0) return;

    if (reduced || duration <= 0) {
      animate(dot.current, { x: 0, y: toY }, { duration: 0 });
      return;
    }

    const distance = Math.abs(delta);
    const path = arc({
      strength: Math.min(0.8, Math.max(0, arcHeight) / distance),
      direction: delta > 0 ? "ccw" : "cw",
    });

    animate(
      dot.current,
      { x: 0, y: toY },
      { duration, ease: "easeOut", path },
    );
  }, [activeIndex, animate, dot, dotSize, duration, arcHeight, reduced]);

  const select = (index: number) => {
    if (value === undefined) setInternalValue(index);
    onChange?.(index);
  };

  return (
    <ul
      ref={listRef}
      data-slot="bounce-sidebar"
      data-size={size}
      className={cn("relative flex flex-col gap-1 pl-6", className)}
      {...props}
    >
      <span
        ref={dot}
        aria-hidden
        className="absolute top-0 rounded-full transition-opacity duration-150"
        style={{
          left: GUTTER_CENTER - dotSize / 2,
          width: dotSize,
          height: dotSize,
          backgroundColor: dotColor,
          opacity: ready ? 1 : 0,
        }}
      />

      {items.map((item, index) => {
        const label = typeof item === "string" ? item : item.label;

        if (typeof item !== "string" && "heading" in item) {
          return (
            <li
              key={`${index}-${label}`}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              role="presentation"
              data-slot="bounce-sidebar-heading"
              style={{ color: headingColor || dotColor }}
              className={cn(
                // first-of-type: the dot span is the first child, so first: never matched
                "px-1 pb-1 font-semibold uppercase tracking-[0.14em] first-of-type:pt-0",
                dims.heading,
              )}
            >
              {label}
            </li>
          );
        }

        const href = typeof item === "string" ? undefined : item.href;
        const isActive = index === activeIndex;
        const color = isActive ? active : idle;
        const itemClassName = cn(
          "flex w-full cursor-pointer touch-manipulation items-center rounded-lg text-left transition-colors duration-200 outline-hidden [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11",
          dims.row,
          !color && (isActive ? "text-foreground" : "text-foreground/70"),
        );

        return (
          <li
            key={`${index}-${label}`}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
          >
            {href ? (
              <MotionLink
                href={href}
                data-slot="bounce-sidebar-item"
                data-active={isActive}
                aria-current={isActive ? "page" : undefined}
                onClick={() => select(index)}
                className={itemClassName}
                style={{ color }}
              >
                {label}
              </MotionLink>
            ) : (
              <motion.button
                type="button"
                data-slot="bounce-sidebar-item"
                data-active={isActive}
                aria-current={isActive ? "true" : undefined}
                onClick={() => select(index)}
                className={itemClassName}
                style={{ color }}
              >
                {label}
              </motion.button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
