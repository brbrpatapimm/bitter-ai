"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";
import { motion } from "motion/react";
import { useMotionPreset } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useDefaults } from "@/lib/ui-config";

export type SkeletonShape = "rect" | "circle" | "line";
export type SkeletonRadius = "none" | "sm" | "md" | "lg" | "full";
export type SkeletonAnimation = "shimmer" | "pulse" | "none";
export type SkeletonSize = "sm" | "md" | "lg";

const KEYFRAMES =
  "@keyframes ui-skeleton-shimmer{from{transform:translateX(-100%)}to{transform:translateX(100%)}}";

const RADII: Record<SkeletonRadius, string> = {
  none: "rounded-none",
  sm: "rounded-md",
  md: "rounded-xl",
  lg: "rounded-2xl",
  full: "rounded-full",
};

const SHAPES: Record<SkeletonShape, string> = {
  rect: "w-full",
  circle: "aspect-square w-10 shrink-0",
  line: "h-3.5 w-full",
};

const CYCLE: Record<SkeletonAnimation, number> = {
  shimmer: 1.6,
  pulse: 2,
  none: 0,
};

const BASE = "relative isolate overflow-hidden bg-foreground/[0.06]";
const SHIMMER =
  "after:pointer-events-none after:absolute after:inset-0 after:[transform:translateX(-100%)] after:bg-linear-to-r after:from-transparent after:to-transparent after:[animation:ui-skeleton-shimmer_var(--skeleton-duration,1.6s)_ease-in-out_infinite]";
const PULSE = "animate-pulse";

export type SkeletonLook = {
  animation?: SkeletonAnimation;
  speed?: number;
  color?: string;
  highlight?: string;
};

type DivProps = Omit<
  ComponentProps<"div">,
  "color" | "onDrag" | "onDragStart" | "onDragEnd" | "onAnimationStart"
>;

export type SkeletonProps = DivProps &
  SkeletonLook & {
    shape?: SkeletonShape;
    width?: number | string;
    height?: number | string;
    radius?: SkeletonRadius;
    loading?: boolean;
    children?: ReactNode;
  };

export type PresetProps = Omit<ComponentProps<"div">, "color"> &
  SkeletonLook & {
    label?: string;
  };

function rateOf(speed: number) {
  return Number.isFinite(speed) && speed > 0 ? Math.min(Math.max(speed, 0.25), 4) : 1;
}

function pick<T extends string>(map: Record<T, unknown>, value: unknown, fallback: T): T {
  return typeof value === "string" && Object.hasOwn(map, value) ? (value as T) : fallback;
}

function toLength(value: number | string | undefined) {
  if (typeof value === "number") return Number.isFinite(value) ? `${value}px` : undefined;
  const text = value?.trim();
  if (!text) return undefined;
  return /^\d+(\.\d+)?$/.test(text) ? `${text}px` : text;
}

function hasContent(children: ReactNode) {
  return children !== undefined && children !== null && children !== "" && typeof children !== "boolean";
}

export function countOf(value: number, max = 50) {
  return Math.min(Math.max(Math.floor(Number(value) || 0), 0), max);
}

type Spec = {
  kind: SkeletonShape;
  look: SkeletonAnimation;
  width?: string;
  height?: string;
  radius: SkeletonRadius;
  speed: number;
  color?: string;
  highlight?: string;
};

function Block({
  spec,
  wraps = false,
  className,
  style,
  children,
  ...props
}: DivProps & { spec: Spec; wraps?: boolean }) {
  const { kind, look, width, height, radius, speed, color, highlight } = spec;
  const cycle = `${Math.round((CYCLE[look] / rateOf(speed)) * 1000)}ms`;
  return (
    <div
      data-slot="skeleton"
      data-shape={kind}
      data-animation={look}
      aria-hidden
      inert={wraps || undefined}
      className={cn(
        BASE,
        wraps ? "w-fit max-w-full" : SHAPES[kind],
        !wraps && kind === "rect" && !/(^|[\s:])aspect-/.test(className ?? "") && "h-24",
        kind === "rect" ? RADII[pick<SkeletonRadius>(RADII, radius, "md")] : "rounded-full",
        wraps && kind === "line" && "[clip-path:inset(15%_0_round_9999px)]",
        look === "shimmer" && [SHIMMER, highlight ? "after:via-(--skeleton-highlight)" : "after:via-foreground/[0.11]"],
        look === "pulse" && PULSE,
        className
      )}
      style={
        {
          width,
          height,
          backgroundColor: color || undefined,
          "--skeleton-duration": look === "shimmer" ? cycle : undefined,
          "--skeleton-highlight": highlight || undefined,
          animationDuration: look === "pulse" ? cycle : undefined,
          ...style,
        } as CSSProperties
      }
      {...props}
    >
      {look === "shimmer" && (
        <style href="ui-skeleton" precedence="ui-lab">
          {KEYFRAMES}
        </style>
      )}
      {children}
    </div>
  );
}

function Wrapped({
  spec,
  loading,
  className,
  style,
  children,
  ...props
}: DivProps & { spec: Spec; loading: boolean }) {
  const fade = useMotionPreset("fade");
  const sizer = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(!loading);
  useEffect(() => {
    if (loading) setSettled(false);
  }, [loading]);

  const ownRadius = style?.borderRadius !== undefined;
  useLayoutEffect(() => {
    const el = sizer.current;
    const block = el?.parentElement;
    if (!el || !block || ownRadius) return;
    const child = spec.kind === "rect" ? el.firstElementChild : null;
    const corners = child ? getComputedStyle(child).borderRadius : "";
    const next = /[1-9]/.test(corners) ? corners : "";
    if (block.style.borderRadius !== next) block.style.borderRadius = next;
  });

  if (!loading) {
    return (
      <motion.div
        data-slot="skeleton-content"
        initial={settled ? false : fade.initial}
        animate={fade.animate}
        transition={fade.transition}
        className={cn("w-fit max-w-full", className)}
        style={{ width: spec.width, height: spec.height, ...style }}
        {...props}
      >
        {children}
      </motion.div>
    );
  }

  return (
    <Block spec={spec} wraps className={className} style={style} {...props}>
      <div ref={sizer} data-slot="skeleton-sizer" className="invisible contents">
        {children}
      </div>
    </Block>
  );
}

export function Skeleton(skeletonProps: SkeletonProps) {
  const {
    shape = "rect",
    width,
    height,
    radius = "md",
    animation = "shimmer",
    speed = 1,
    loading = true,
    color,
    highlight,
    children,
    ...props
  } = useDefaults("skeleton", skeletonProps);
  const kind = pick<SkeletonShape>(SHAPES, shape, "rect");
  const spec: Spec = {
    kind,
    look: pick<SkeletonAnimation>(CYCLE, animation, "shimmer"),
    width: toLength(kind === "circle" ? (width ?? height) : width),
    height: kind === "circle" ? undefined : toLength(height),
    radius,
    speed,
    color,
    highlight,
  };

  if (hasContent(children)) {
    return (
      <Wrapped spec={spec} loading={loading} {...props}>
        {children}
      </Wrapped>
    );
  }
  return loading ? <Block spec={spec} {...props} /> : null;
}

const TEXT_SIZES: Record<SkeletonSize, { line: string; gap: string }> = {
  sm: { line: "h-2.5", gap: "gap-2" },
  md: { line: "h-3.5", gap: "gap-2.5" },
  lg: { line: "h-[18px]", gap: "gap-3" },
};

export type SkeletonTextProps = Omit<ComponentProps<"div">, "color"> &
  SkeletonLook & {
    lines?: number;
    lastLineWidth?: number | string;
    size?: SkeletonSize;
    classNames?: Partial<Record<"line", string>>;
  };

export function SkeletonText(skeletonTextProps: SkeletonTextProps) {
  const {
    lines = 3,
    lastLineWidth = "60%",
    size = "md",
    animation = "shimmer",
    speed = 1,
    color,
    highlight,
    classNames,
    className,
    ...props
  } = useDefaults("skeleton-text", skeletonTextProps);
  const count = countOf(lines);
  if (!count) return null;
  const sized = pick<SkeletonSize>(TEXT_SIZES, size, "md");
  const s = TEXT_SIZES[sized];
  const look = { animation, speed, color, highlight };
  return (
    <div
      data-slot="skeleton-text"
      data-size={sized}
      aria-hidden
      className={cn("flex w-full flex-col", s.gap, className)}
      {...props}
    >
      {Array.from({ length: count }, (_, i) => (
        <Skeleton
          key={i}
          shape="line"
          className={cn(s.line, classNames?.line)}
          width={i === count - 1 ? lastLineWidth : undefined}
          {...look}
        />
      ))}
    </div>
  );
}

export function Bar({
  row,
  bar,
  width,
  look,
}: {
  row: string;
  bar: string;
  width?: number | string;
  look: SkeletonLook;
}) {
  return (
    <div data-slot="skeleton-line-row" className={cn("flex items-center", row)}>
      <Skeleton shape="line" className={bar} width={width} {...look} />
    </div>
  );
}
