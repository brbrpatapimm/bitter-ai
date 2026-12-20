"use client";

import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { useDefaults } from "@/lib/ui-config";
import {
  Bar,
  Skeleton,
  countOf,
  type PresetProps,
  type SkeletonRadius,
} from "@/components/ui/skeleton/primitives";

const CARD_WIDTHS = ["72%", "46%", "58%", "38%"];
const LIST_TITLES = ["42%", "56%", "36%", "50%", "46%"];
const LIST_SUBTITLES = ["64%", "48%", "70%", "54%", "60%"];
const CELL_WIDTHS = ["68%", "52%", "76%", "44%", "60%", "36%"];
const ROW_TITLES = ["56%", "70%", "50%", "64%", "60%"];
const ROW_VALUES = ["28%", "36%", "22%"];

export type SkeletonCardSlot = "media" | "body" | "footer";

export type SkeletonCardProps = PresetProps & {
  media?: boolean;
  mediaAspect?: string;
  lines?: number;
  footer?: boolean;
  radius?: SkeletonRadius;
  classNames?: Partial<Record<SkeletonCardSlot, string>>;
};

export function SkeletonCard(skeletonCardProps: SkeletonCardProps) {
  const {
    media = true,
    mediaAspect = "16/10",
    lines = 2,
    footer = true,
    radius = "md",
    label = "Loading",
    animation = "shimmer",
    speed = 1,
    color,
    highlight,
    classNames,
    className,
    ...props
  } = useDefaults("skeleton-card", skeletonCardProps);
  const look = { animation, speed, color, highlight };
  const count = countOf(lines);
  return (
    <div
      data-slot="skeleton-card"
      role="status"
      aria-busy="true"
      className={cn("relative flex w-full min-w-0 flex-col gap-3", className)}
      {...props}
    >
      <span className="sr-only">{label}</span>
      {media && (
        <Skeleton
          radius={radius}
          className={cn("aspect-(--skeleton-aspect)", classNames?.media)}
          style={{ "--skeleton-aspect": mediaAspect || "16/10" } as CSSProperties}
          {...look}
        />
      )}
      {count > 0 && (
        <div data-slot="skeleton-card-body" className={cn("flex flex-col gap-1", classNames?.body)}>
          {Array.from({ length: count }, (_, i) =>
            i === 0 ? (
              <Bar key={i} row="h-5" bar="h-3.5" width={CARD_WIDTHS[0]} look={look} />
            ) : (
              <Bar key={i} row="h-[18px]" bar="h-3" width={CARD_WIDTHS[i % CARD_WIDTHS.length]} look={look} />
            )
          )}
        </div>
      )}
      {footer && (
        <div
          data-slot="skeleton-card-footer"
          className={cn("flex h-8 items-center justify-between gap-3", classNames?.footer)}
        >
          <Skeleton shape="line" className="h-5 w-24" {...look} />
          <Skeleton shape="circle" className="size-8" {...look} />
        </div>
      )}
    </div>
  );
}

export type SkeletonListSlot = "row" | "avatar" | "action";

export type SkeletonListProps = PresetProps & {
  rows?: number;
  avatar?: boolean;
  action?: boolean;
  dividers?: boolean;
  classNames?: Partial<Record<SkeletonListSlot, string>>;
};

export function SkeletonList(skeletonListProps: SkeletonListProps) {
  const {
    rows = 4,
    avatar = true,
    action = true,
    dividers = true,
    label = "Loading",
    animation = "shimmer",
    speed = 1,
    color,
    highlight,
    classNames,
    className,
    ...props
  } = useDefaults("skeleton-list", skeletonListProps);
  const look = { animation, speed, color, highlight };
  return (
    <div
      data-slot="skeleton-list"
      role="status"
      aria-busy="true"
      className={cn("relative flex w-full min-w-0 flex-col", dividers && "divide-y divide-foreground/10", className)}
      {...props}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: countOf(rows) }, (_, i) => (
        <div
          key={i}
          data-slot="skeleton-list-row"
          className={cn("flex min-h-14 items-center gap-3 px-4 py-2.5", classNames?.row)}
        >
          {avatar && <Skeleton shape="circle" className={cn("size-10", classNames?.avatar)} {...look} />}
          <div data-slot="skeleton-list-text" className="flex min-w-0 flex-1 flex-col gap-1">
            <Bar row="h-5" bar="h-3.5" width={LIST_TITLES[i % LIST_TITLES.length]} look={look} />
            <Bar row="h-[18px]" bar="h-3" width={LIST_SUBTITLES[i % LIST_SUBTITLES.length]} look={look} />
          </div>
          {action && <Skeleton className={cn("h-8 w-16 shrink-0 rounded-lg", classNames?.action)} {...look} />}
        </div>
      ))}
    </div>
  );
}

export type SkeletonTableSlot = "header" | "row" | "card";

export type SkeletonTableProps = PresetProps & {
  rows?: number;
  columns?: number;
  header?: boolean;
  classNames?: Partial<Record<SkeletonTableSlot, string>>;
};

export function SkeletonTable(skeletonTableProps: SkeletonTableProps) {
  const {
    rows = 5,
    columns = 4,
    header = true,
    label = "Loading",
    animation = "shimmer",
    speed = 1,
    color,
    highlight,
    classNames,
    className,
    ...props
  } = useDefaults("skeleton-table", skeletonTableProps);
  const look = { animation, speed, color, highlight };
  const cols = Math.max(countOf(columns, 12), 1);
  const count = countOf(rows);
  const grid = {
    gridTemplateColumns: cols > 1 ? `minmax(0,1.6fr) repeat(${cols - 1},minmax(0,1fr))` : "minmax(0,1fr)",
  };
  const pairs = Math.min(cols - 1, 2);
  const cells = (row: number, bar: string, widths: string[]) =>
    Array.from({ length: cols }, (_, c) => (
      <Skeleton
        key={c}
        shape="line"
        className={cn(bar, cols > 1 && c === cols - 1 && "justify-self-end")}
        width={widths[(row + c) % widths.length]}
        {...look}
      />
    ));
  return (
    <div
      data-slot="skeleton-table"
      role="status"
      aria-busy="true"
      className={cn("relative w-full min-w-0", className)}
      {...props}
    >
      <span className="sr-only">{label}</span>
      <div className="hidden md:block">
        {header && (
          <div
            data-slot="skeleton-table-header"
            style={grid}
            className={cn("grid h-11 items-center gap-4 border-b border-foreground/10 px-4", classNames?.header)}
          >
            {cells(0, "h-2.5", ["40%", "50%", "36%", "44%"])}
          </div>
        )}
        {Array.from({ length: count }, (_, r) => (
          <div
            key={r}
            data-slot="skeleton-table-row"
            style={grid}
            className={cn("grid h-12 items-center gap-4 border-b border-foreground/10 px-4 last:border-b-0", classNames?.row)}
          >
            {cells(r, "h-3", CELL_WIDTHS)}
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-3 md:hidden">
        {Array.from({ length: count }, (_, r) => (
          <div
            key={r}
            data-slot="skeleton-table-card"
            className={cn("flex flex-col gap-3 rounded-2xl border border-foreground/10 p-4", classNames?.card)}
          >
            <div className="flex items-center gap-3">
              <div className="flex h-5 min-w-0 flex-1 items-center">
                <Skeleton shape="line" className="h-3.5" width={ROW_TITLES[r % ROW_TITLES.length]} {...look} />
              </div>
              <Skeleton shape="line" className="h-5 w-14 shrink-0" {...look} />
            </div>
            {Array.from({ length: pairs }, (_, p) => (
              <div key={p} className="flex h-[18px] items-center justify-between gap-4">
                <Skeleton shape="line" className="h-2.5 w-16" {...look} />
                <Skeleton shape="line" className="h-3" width={ROW_VALUES[(r + p) % ROW_VALUES.length]} {...look} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export type SkeletonProfileSlot = "cover" | "avatar" | "stats";

export type SkeletonProfileProps = PresetProps & {
  cover?: boolean;
  stats?: number;
  avatarSize?: number;
  radius?: SkeletonRadius;
  classNames?: Partial<Record<SkeletonProfileSlot, string>>;
};

export function SkeletonProfile(skeletonProfileProps: SkeletonProfileProps) {
  const {
    cover = true,
    stats = 3,
    avatarSize = 80,
    radius = "md",
    label = "Loading",
    animation = "shimmer",
    speed = 1,
    color,
    highlight,
    classNames,
    className,
    style,
    ...props
  } = useDefaults("skeleton-profile", skeletonProfileProps);
  const look = { animation, speed, color, highlight };
  const columns = countOf(stats, 6);
  const size = Number.isFinite(avatarSize) && avatarSize > 0 ? avatarSize : 80;
  return (
    <div
      data-slot="skeleton-profile"
      role="status"
      aria-busy="true"
      className={cn("relative flex w-full min-w-0 flex-col items-center", className)}
      style={{ "--skeleton-avatar": `${size}px`, ...style } as CSSProperties}
      {...props}
    >
      <span className="sr-only">{label}</span>
      {cover && (
        <Skeleton
          radius={radius}
          className={cn(
            "h-24 [mask-image:radial-gradient(circle_at_50%_100%,transparent_calc(var(--skeleton-avatar)/2+4px),#000_calc(var(--skeleton-avatar)/2+4.5px))]",
            classNames?.cover
          )}
          {...look}
        />
      )}
      <Skeleton
        shape="circle"
        className={cn("size-(--skeleton-avatar)", cover && "-mt-[calc(var(--skeleton-avatar)/2)]", classNames?.avatar)}
        {...look}
      />
      <Bar row="mt-3 h-6" bar="h-4" width={144} look={look} />
      <Bar row="h-5" bar="h-3" width={196} look={look} />
      {columns > 0 && (
        <div
          data-slot="skeleton-profile-stats"
          style={{ gridTemplateColumns: `repeat(${columns},minmax(0,1fr))` }}
          className={cn("mt-4 grid w-full divide-x divide-foreground/10", classNames?.stats)}
        >
          {Array.from({ length: columns }, (_, i) => (
            <div key={i} data-slot="skeleton-profile-stat" className="flex flex-col items-center gap-0.5 py-1">
              <Bar row="h-6" bar="h-4" width={[36, 44, 32][i % 3]} look={look} />
              <Bar row="h-4" bar="h-2.5" width={[56, 48, 64][i % 3]} look={look} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
