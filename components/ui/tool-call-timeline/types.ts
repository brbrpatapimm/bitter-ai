import type { ComponentProps, ReactNode } from "react";
import {
  DEFAULT_TOOL_CALL_STATUS_LABELS,
  type ToolCall,
  type ToolCallStatus,
} from "@/lib/ai-chat";
import type { Tone } from "@/lib/tones";

export type { ToolCall, ToolCallStatus };
export type { Tone as ToolCallTimelineTone };

export type ToolCallTimelineVariant = "timeline" | "card" | "inline";
export type ToolCallTimelineSize = "sm" | "md";
export type ToolCallTimelineSlot =
  | "summary" | "summaryIcon" | "summaryTitle" | "summaryMeta"
  | "list" | "item" | "rail" | "marker" | "header" | "title"
  | "name" | "duration" | "status" | "chevron" | "details"
  | "description" | "input" | "output" | "error" | "logs"
  | "approval" | "retry" | "steps" | "empty";

export type ToolCallHandler = (call: ToolCall) => void | Promise<unknown>;
export type ToolCallRenderer = (call: ToolCall) => ReactNode;

export type ToolCallTimelineLabels = {
  summary: (count: number, formatted: string) => string;
  progress: (done: number, total: number, formattedDone: string, formattedTotal: string) => string;
  running: (title: string) => string;
  input: string;
  output: string;
  error: string;
  logs: string;
  approve: string;
  reject: string;
  retry: string;
  showDetails: string;
  hideDetails: string;
  empty: string;
  status: Record<ToolCallStatus, string>;
  announce: (title: string, status: string) => string;
  copy: string;
  copied: string;
};

export type ToolCallTimelineLabelsInput = Partial<Omit<ToolCallTimelineLabels, "status">> & {
  status?: Partial<Record<ToolCallStatus, string>>;
};

export const DEFAULT_TOOL_CALL_TIMELINE_LABELS: ToolCallTimelineLabels = {
  summary: (count, formatted) => `Used ${formatted} ${count === 1 ? "tool" : "tools"}`,
  progress: (_done, _total, done, total) => `${done} of ${total} done`,
  running: (title) => `${title}…`,
  input: "Input",
  output: "Output",
  error: "Error",
  logs: "Logs",
  approve: "Approve",
  reject: "Reject",
  retry: "Retry",
  showDetails: "Show details",
  hideDetails: "Hide details",
  empty: "No steps yet",
  status: DEFAULT_TOOL_CALL_STATUS_LABELS,
  announce: (title, status) => `${title}: ${status}`,
  copy: "Copy",
  copied: "Copied",
};

export const VARIANTS: ToolCallTimelineVariant[] = ["timeline", "card", "inline"];
export const SIZES: ToolCallTimelineSize[] = ["sm", "md"];
export const STATUSES: ToolCallStatus[] = [
  "pending", "running", "complete", "error", "canceled", "awaiting-approval",
];
export const LOUD: ReadonlySet<ToolCallStatus> = new Set(["error", "awaiting-approval"]);
export const AUTO_CLOSE_MS = 1200;
export const TENTHS_UNTIL = 10_000;
export const NO_CLASSES: Partial<Record<ToolCallTimelineSlot, string>> = {};

export const MONO_CHIP =
  "inline-flex h-5 max-w-full items-center rounded-md bg-foreground/5 px-1.5 font-mono text-[11.5px] text-muted-foreground";
export const EYEBROW = "text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
export const PANEL = "rounded-2xl bg-surface text-surface-foreground shadow-raised";
export const SHIMMER =
  "bitter-shimmer-motion bg-[linear-gradient(90deg,var(--muted-foreground)_0%,var(--muted-foreground)_40%,var(--foreground)_50%,var(--muted-foreground)_60%,var(--muted-foreground)_100%)] bg-[length:250%_100%] bg-clip-text text-transparent animate-[ui-tool-call-timeline-shimmer_2.2s_linear_infinite]";
export const KEYFRAMES =
  "@keyframes ui-tool-call-timeline-shimmer{from{background-position:100% 0}to{background-position:0 0}}@keyframes ui-tool-call-timeline-ping{0%{transform:scale(1);opacity:.55}80%,100%{transform:scale(1.8);opacity:0}}";

export const STATUS_MARKER =
  "relative flex shrink-0 items-center justify-center rounded-full transition-[background-color,border-color,color] duration-normal ease-smooth";
export const MARKER_LOOKS: Record<ToolCallStatus, string> = {
  pending: "border-[1.5px] border-dashed border-foreground/25 text-muted-foreground",
  running: "bg-(--tone-soft) text-(--tone-soft-foreground)",
  complete: "bg-(--tone-soft) text-(--tone-soft-foreground)",
  error: "bg-(--tone-soft) text-(--tone-soft-foreground)",
  canceled: "bg-foreground/5 text-muted-foreground",
  "awaiting-approval": "bg-(--tone-soft) text-(--tone-soft-foreground)",
};

export type SizeStyle = {
  row: string; column: string; rail: string; marker: string; line: string;
  header: string; code: string; pill: string; pillIcon: number; inset: string;
};

export const SIZE_STYLES: Record<ToolCallTimelineSize, SizeStyle> = {
  sm: {
    row: "gap-2.5",
    column: "w-5 pt-1.5",
    rail: "start-[9.5px] top-7 -bottom-1",
    marker: "size-5 [&_svg]:size-3",
    line: "h-8 gap-1.5 text-[13px]",
    header: "rounded-lg px-1.5 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5",
    code: "[&_[data-slot=code-block-pre]]:text-xs [&_[data-slot=code-block-pre]]:leading-5",
    pill: "h-7 gap-1 px-2 text-xs",
    pillIcon: 12,
    inset: "ps-1",
  },
  md: {
    row: "gap-3",
    column: "w-6 pt-2 pointer-coarse:pt-2.5",
    rail: "start-[11.5px] top-[34px] -bottom-1.5 pointer-coarse:top-9 pointer-coarse:-bottom-2",
    marker: "size-6 [&_svg]:size-3.5",
    line: "h-10 gap-2 text-sm pointer-coarse:h-11",
    header: "rounded-xl px-1.5",
    code: "[&_[data-slot=code-block-pre]]:text-[12.5px] [&_[data-slot=code-block-pre]]:leading-5",
    pill: "h-8 gap-1.5 px-2.5 text-[13px]",
    pillIcon: 14,
    inset: "ps-[5px]",
  },
};

export const HEADER_INTERACTIVE =
  "cursor-pointer touch-manipulation select-none [-webkit-tap-highlight-color:transparent] transition-colors duration-fast ease-smooth hover:bg-foreground/5 active:bg-foreground/10 focus-visible:bg-(--tone-soft) focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring";
export const PILL =
  "relative inline-flex max-w-full shrink-0 cursor-pointer touch-manipulation select-none items-center rounded-full text-muted-foreground outline-hidden [-webkit-tap-highlight-color:transparent] transition-colors duration-fast ease-smooth hover:bg-foreground/5 hover:text-foreground active:bg-foreground/10 focus-visible:bg-(--tone-soft) focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5";
export const WRAP_CODE =
  "[&_[data-slot=code-block-pre]]:w-full [&_[data-slot=code-block-pre]]:whitespace-pre-wrap [&_[data-slot=code-block-pre]]:pe-8 [&_[data-slot=code-block-pre]]:[overflow-wrap:anywhere]";
export const ACTION = "flex-1 @lg/tool-call:flex-none max-sm:h-11 max-sm:text-sm";
export const CHIP_WIDE: Record<ToolCallTimelineSize, string> = {
  sm: "@md/tool-call:inline-flex",
  md: "@lg/tool-call:inline-flex",
};

export type CodeView = { code: string; language: "json" | "text" };

export type RowSettings = {
  showInput: boolean;
  showOutput: boolean;
  showToolName: boolean;
  showDurations: boolean;
  renderInput?: ToolCallRenderer;
  renderOutput?: ToolCallRenderer;
  codeAccent?: string;
  onApprove?: ToolCallHandler;
  onReject?: ToolCallHandler;
  onRetry?: ToolCallHandler;
  tone: Tone;
  color?: string;
  pinned: number | null;
  locale: string;
  labels: ToolCallTimelineLabels;
  classNames: Partial<Record<ToolCallTimelineSlot, string>>;
};

export type SettingsInput = Omit<RowSettings, "pinned" | "locale" | "labels" | "classNames"> & {
  now?: Date | number;
  locale?: string;
  labels?: ToolCallTimelineLabelsInput;
  classNames?: Partial<Record<ToolCallTimelineSlot, string>>;
};

export type LiProps = Omit<
  ComponentProps<"li">,
  "children" | "color" | "onDrag" | "onDragStart" | "onDragEnd" | "onAnimationStart"
>;

export type ToolCallStatusMarkerProps = Omit<ComponentProps<"span">, "children" | "color"> & {
  status: ToolCallStatus;
  size?: ToolCallTimelineSize;
};

export type ToolCallItemProps = LiProps & {
  call: ToolCall;
  last?: boolean;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  expandErrors?: boolean;
  showInput?: boolean;
  showOutput?: boolean;
  showToolName?: boolean;
  showDurations?: boolean;
  renderInput?: ToolCallRenderer;
  renderOutput?: ToolCallRenderer;
  codeMaxHeight?: number;
  codeAccent?: string;
  onApprove?: ToolCallHandler;
  onReject?: ToolCallHandler;
  onRetry?: ToolCallHandler;
  size?: ToolCallTimelineSize;
  tone?: Tone;
  color?: string;
  now?: Date | number;
  locale?: string;
  labels?: ToolCallTimelineLabelsInput;
  classNames?: Partial<Record<ToolCallTimelineSlot, string>>;
};

export type ToolCallTimelineProps = Omit<
  ComponentProps<"div">,
  "title" | "color" | "children" | "onDrag" | "onDragStart" | "onDragEnd" | "onAnimationStart"
> & {
  calls: ToolCall[];
  variant?: ToolCallTimelineVariant;
  title?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  autoOpen?: boolean;
  expandedKeys?: string[];
  defaultExpandedKeys?: string[];
  onExpandedKeysChange?: (keys: string[]) => void;
  expandErrors?: boolean;
  showInput?: boolean;
  showOutput?: boolean;
  showToolName?: boolean;
  showDurations?: boolean;
  renderInput?: ToolCallRenderer;
  renderOutput?: ToolCallRenderer;
  codeMaxHeight?: number;
  codeAccent?: string;
  onApprove?: ToolCallHandler;
  onReject?: ToolCallHandler;
  onRetry?: ToolCallHandler;
  size?: ToolCallTimelineSize;
  tone?: Tone;
  color?: string;
  now?: Date | number;
  locale?: string;
  emptyState?: ReactNode;
  labels?: ToolCallTimelineLabelsInput;
  classNames?: Partial<Record<ToolCallTimelineSlot, string>>;
};
