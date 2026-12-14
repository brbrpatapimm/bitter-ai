"use client";

// Wingo UI Pro · https://wingo-ui.com/legal/license

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type NamedExoticComponent,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Ban,
  Check,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  Hand,
  RotateCcw,
  Wrench,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { CopyButton } from "@/components/ui/copy-button";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import { useControllableState } from "@/hooks/use-controllable-state";
import { useLocale } from "@/hooks/use-locale";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import {
  DEFAULT_TOOL_CALL_STATUS_LABELS,
  TOOL_CALL_STATUS_TONES,
  formatDuration,
  getElapsed,
  getToolCallTitle,
  stringifyToolValue,
  summarizeToolCalls,
  useTicker,
  type ToolCall,
  type ToolCallStatus,
} from "@/lib/ai-chat";
import {
  press,
  springs,
  useMotionPreset,
  useMotionTransition,
  usePrefersReducedMotion,
} from "@/lib/motion";
import { formatNumber } from "@/lib/number-format";
import { toTime } from "@/lib/relative-time";
import { colorVars, toneClasses, type Tone } from "@/lib/tones";
import { useDefaults, useUIConfig } from "@/lib/ui-config";
import { cn } from "@/lib/utils";

export type { ToolCall, ToolCallStatus };
export type { Tone as ToolCallTimelineTone };

export type ToolCallTimelineVariant = "timeline" | "card" | "inline";
export type ToolCallTimelineSize = "sm" | "md";
export type ToolCallTimelineSlot =
  | "summary"
  | "summaryIcon"
  | "summaryTitle"
  | "summaryMeta"
  | "list"
  | "item"
  | "rail"
  | "marker"
  | "header"
  | "title"
  | "name"
  | "duration"
  | "status"
  | "chevron"
  | "details"
  | "description"
  | "input"
  | "output"
  | "error"
  | "logs"
  | "approval"
  | "retry"
  | "steps"
  | "empty";

// approve, reject and retry; a returned promise keeps the pressed button loading until it settles
export type ToolCallHandler = (call: ToolCall) => void | Promise<unknown>;
// replaces the json view of an input or output; undefined keeps the default, null hides the section
export type ToolCallRenderer = (call: ToolCall) => ReactNode;

export type ToolCallTimelineLabels = {
  // the card title and the inline summary when `title` is empty: "Used 3 tools"
  summary: (count: number, formatted: string) => string;
  // the card's second line: "2 of 4 done"
  progress: (
    done: number,
    total: number,
    formattedDone: string,
    formattedTotal: string,
  ) => string;
  // the inline summary while a call runs: "Searching invoices…"
  running: (title: string) => string;
  input: string;
  output: string;
  error: string;
  logs: string;
  approve: string;
  reject: string;
  retry: string;
  // the card's expand all / collapse all button
  showDetails: string;
  hideDetails: string;
  empty: string;
  status: Record<ToolCallStatus, string>;
  // the polite status line when a call changes status: "Search invoices: Done"
  announce: (title: string, status: string) => string;
  // the logs copy button
  copy: string;
  copied: string;
};

export type ToolCallTimelineLabelsInput = Partial<
  Omit<ToolCallTimelineLabels, "status">
> & {
  status?: Partial<Record<ToolCallStatus, string>>;
};

export const DEFAULT_TOOL_CALL_TIMELINE_LABELS: ToolCallTimelineLabels = {
  summary: (count, formatted) =>
    `Used ${formatted} ${count === 1 ? "tool" : "tools"}`,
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

// ---------------------------------------------------------------- constants and recipes

const VARIANTS: ToolCallTimelineVariant[] = ["timeline", "card", "inline"];
const SIZES: ToolCallTimelineSize[] = ["sm", "md"];
const STATUSES: ToolCallStatus[] = [
  "pending",
  "running",
  "complete",
  "error",
  "canceled",
  "awaiting-approval",
];
// these say their status in words next to the title; the others say it with the marker and an sr-only word
const LOUD: ReadonlySet<ToolCallStatus> = new Set([
  "error",
  "awaiting-approval",
]);
// how long an auto-opened inline summary stays open after the last call finished
const AUTO_CLOSE_MS = 1200;
// live durations show tenths below this, so they tick every 100ms until then and every second after
const TENTHS_UNTIL = 10_000;
const NO_CLASSES: Partial<Record<ToolCallTimelineSlot, string>> = {};

// W9 1.6 recipes
const MONO_CHIP =
  "inline-flex h-5 max-w-full items-center rounded-md bg-foreground/5 px-1.5 font-mono text-[11.5px] text-muted-foreground";
const EYEBROW =
  "text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const PANEL = "rounded-2xl bg-surface text-surface-foreground shadow-raised";
// shimmering status text. deviation (W9 1.8): it animates background-position on one line of bg-clip-text, paint
// only. motion-safe drops the loop under reduced motion and the text stays muted-foreground
const SHIMMER =
  "bitter-shimmer-motion bg-[linear-gradient(90deg,var(--muted-foreground)_0%,var(--muted-foreground)_40%,var(--foreground)_50%,var(--muted-foreground)_60%,var(--muted-foreground)_100%)] bg-[length:250%_100%] bg-clip-text text-transparent animate-[ui-tool-call-timeline-shimmer_2.2s_linear_infinite]";
// keyframes ship with the component (consumers only get the tokens). the ping is transform and opacity only
const KEYFRAMES =
  "@keyframes ui-tool-call-timeline-shimmer{from{background-position:100% 0}to{background-position:0 0}}@keyframes ui-tool-call-timeline-ping{0%{transform:scale(1);opacity:.55}80%,100%{transform:scale(1.8);opacity:0}}";

// the status marker (W9 1.6): pending is a dashed ring, canceled a gray tint, the rest their status tone
const STATUS_MARKER =
  "relative flex shrink-0 items-center justify-center rounded-full transition-[background-color,border-color,color] duration-normal ease-smooth";
const MARKER_LOOKS: Record<ToolCallStatus, string> = {
  pending:
    "border-[1.5px] border-dashed border-foreground/25 text-muted-foreground",
  running: "bg-(--tone-soft) text-(--tone-soft-foreground)",
  complete: "bg-(--tone-soft) text-(--tone-soft-foreground)",
  error: "bg-(--tone-soft) text-(--tone-soft-foreground)",
  canceled: "bg-foreground/5 text-muted-foreground",
  "awaiting-approval": "bg-(--tone-soft) text-(--tone-soft-foreground)",
};

type SizeStyle = {
  // the row: marker column and content
  row: string;
  column: string;
  // the line from this marker to the next: it starts 2px under the marker and stops 2px above the next one
  rail: string;
  marker: string;
  // the header's first line; the marker column's top padding centers the marker on it
  line: string;
  header: string;
  code: string;
  // the inline summary pill and the inset that lines its icon up with the markers under it
  pill: string;
  pillIcon: number;
  inset: string;
};

const SIZE_STYLES: Record<ToolCallTimelineSize, SizeStyle> = {
  sm: {
    row: "gap-2.5",
    column: "w-5 pt-1.5",
    rail: "start-[9.5px] top-7 -bottom-1",
    marker: "size-5 [&_svg]:size-3",
    line: "h-8 gap-1.5 text-[13px]",
    // 32px rows keep their look on touch and get a 44px hit area
    header:
      "rounded-lg px-1.5 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5",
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

// rows are list items with a header button (W4 ROW_INTERACTIVE, inset focus outline so a scroller never clips it)
const HEADER_INTERACTIVE =
  "cursor-pointer touch-manipulation select-none [-webkit-tap-highlight-color:transparent] transition-colors duration-fast ease-smooth hover:bg-foreground/5 active:bg-foreground/10 focus-visible:bg-(--tone-soft) focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring";

const PILL =
  "relative inline-flex max-w-full shrink-0 cursor-pointer touch-manipulation select-none items-center rounded-full text-muted-foreground outline-hidden [-webkit-tap-highlight-color:transparent] transition-colors duration-fast ease-smooth hover:bg-foreground/5 hover:text-foreground active:bg-foreground/10 focus-visible:bg-(--tone-soft) focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5";

// prose output wraps instead of scrolling sideways; json keeps its indentation and scrolls
const WRAP_CODE =
  "[&_[data-slot=code-block-pre]]:w-full [&_[data-slot=code-block-pre]]:whitespace-pre-wrap [&_[data-slot=code-block-pre]]:pe-8 [&_[data-slot=code-block-pre]]:[overflow-wrap:anywhere]";

// approve, reject and retry: equal widths in a narrow row, 44px tall on a phone
const ACTION = "flex-1 @lg/tool-call:flex-none max-sm:h-11 max-sm:text-sm";

// each row is a container (@container/tool-call), so a timeline in a chat column or a side panel lays out by its own
// width, not the window's. md rows move the tool name (and a loud status) to a second line below 512px; sm rows hide
// the name below 448px
const CHIP_WIDE: Record<ToolCallTimelineSize, string> = {
  sm: "@md/tool-call:inline-flex",
  md: "@lg/tool-call:inline-flex",
};

// ---------------------------------------------------------------- helpers

function normalizeStatus(status: unknown): ToolCallStatus {
  return STATUSES.includes(status as ToolCallStatus)
    ? (status as ToolCallStatus)
    : "pending";
}

// every call and sub-step in document order
function flatten(
  calls: readonly ToolCall[] | undefined,
  out: ToolCall[] = [],
): ToolCall[] {
  for (const call of calls ?? []) {
    out.push(call);
    if (call.steps?.length) flatten(call.steps, out);
  }
  return out;
}

const hasContent = (node: ReactNode) =>
  node !== undefined &&
  node !== null &&
  node !== false &&
  node !== true &&
  !(typeof node === "string" && !node.trim());

function mergeLabels(
  input: ToolCallTimelineLabelsInput | undefined,
): ToolCallTimelineLabels {
  if (!input) return DEFAULT_TOOL_CALL_TIMELINE_LABELS;
  return {
    ...DEFAULT_TOOL_CALL_TIMELINE_LABELS,
    ...input,
    status: { ...DEFAULT_TOOL_CALL_TIMELINE_LABELS.status, ...input.status },
  };
}

// the run's state at a glance: something running, then waiting for a person, then failed, queued, canceled, done
function overallStatus(flat: readonly ToolCall[]): ToolCallStatus | null {
  if (!flat.length) return null;
  const seen = new Set(flat.map((call) => normalizeStatus(call.status)));
  for (const status of [
    "running",
    "awaiting-approval",
    "error",
    "pending",
    "canceled",
  ] as const) {
    if (seen.has(status)) return status;
  }
  return "complete";
}

// from the first start to the last end (to `now` while a call runs), plus the measured durations of calls without a
// start time. null while a running call has no clock yet (server, hydration) or when nothing was measured
function totalElapsed(
  calls: readonly ToolCall[],
  now: number | null,
): number | null {
  let start = Infinity;
  let end = -Infinity;
  let sum = 0;
  let measured = false;
  for (const call of calls) {
    const begin = toTime(call.startedAt);
    const duration =
      typeof call.durationMs === "number" && Number.isFinite(call.durationMs)
        ? Math.max(0, call.durationMs)
        : null;
    if (begin === null) {
      if (duration !== null) {
        sum += duration;
        measured = true;
      }
      continue;
    }
    const running = normalizeStatus(call.status) === "running";
    const finish =
      toTime(call.endedAt) ??
      (duration !== null ? begin + duration : running ? now : null);
    if (finish === null) {
      if (running) return null;
      continue;
    }
    start = Math.min(start, begin);
    end = Math.max(end, finish);
  }
  if (start !== Infinity) return Math.max(0, end - start) + sum;
  return measured ? sum : null;
}

type CodeView = { code: string; language: "json" | "text" };

// objects print as indented json; a string that holds json (a raw api result) is re-indented; other strings are text
function toCode(value: unknown): CodeView {
  if (typeof value !== "string")
    return { code: stringifyToolValue(value), language: "json" };
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return {
        code: JSON.stringify(JSON.parse(trimmed), null, 2),
        language: "json",
      };
    } catch {
      // not json after all: shown as it is
    }
  }
  return { code: value, language: "text" };
}

type RowSettings = {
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
  // a fixed clock for durations (demos, tests); null follows the shared ticker
  pinned: number | null;
  locale: string;
  labels: ToolCallTimelineLabels;
  classNames: Partial<Record<ToolCallTimelineSlot, string>>;
};

// a call has something to disclose: its header is a button only then
function hasDetails(
  call: ToolCall,
  status: ToolCallStatus,
  settings: Pick<RowSettings, "showInput" | "showOutput">,
) {
  return Boolean(
    call.description ||
    (settings.showInput && call.input !== undefined) ||
    (settings.showOutput && call.output !== undefined) ||
    (status === "error" && call.error) ||
    call.logs?.length,
  );
}

// the clock for live durations: a pinned `now` wins; otherwise the shared ticker (lib/ai-chat), every 100ms while
// the value still shows tenths and every second after. null on the server and during hydration
function useDurationClock(
  live: boolean,
  pinned: number | null,
  elapsedAt: (now: number | null) => number | null,
) {
  const ticking = live && pinned === null;
  const coarse = useTicker(ticking, 1000);
  const soon = elapsedAt(coarse);
  const fine = useTicker(
    ticking && (soon === null || soon < TENTHS_UNTIL),
    100,
  );
  return pinned ?? fine ?? coarse;
}

// ---------------------------------------------------------------- live leaves
// only these re-render while a call runs; the rows and their code blocks stay put

function CallDuration({
  call,
  status,
  pinned,
  locale,
  className,
}: {
  call: ToolCall;
  status: ToolCallStatus;
  pinned: number | null;
  locale: string;
  className?: string;
}) {
  const running = status === "running";
  const clock = useDurationClock(running, pinned, (now) =>
    getElapsed(call, now),
  );
  const ms = getElapsed(call, running ? clock : null);
  if (ms === null) return null;
  return (
    <span
      data-slot="tool-call-timeline-duration"
      className={cn(
        "shrink-0 text-xs tabular-nums text-muted-foreground",
        className,
      )}
    >
      <span className="sr-only">, </span>
      {formatDuration(ms, { locale })}
    </span>
  );
}

function TotalDuration({
  calls,
  running,
  pinned,
  locale,
  prefix,
  className,
}: {
  calls: readonly ToolCall[];
  running: boolean;
  pinned: number | null;
  locale: string;
  prefix?: ReactNode;
  className?: string;
}) {
  const clock = useDurationClock(running, pinned, (now) =>
    totalElapsed(calls, now),
  );
  const ms = totalElapsed(calls, running ? clock : pinned);
  if (ms === null) return null;
  // the prefix stays a sibling: text in the card's second line, a separate flex item (the dot) in the inline pill
  return (
    <>
      {prefix}
      <span className={cn("shrink-0 tabular-nums", className)}>
        {formatDuration(ms, { locale })}
      </span>
    </>
  );
}

// ---------------------------------------------------------------- marker

export type ToolCallStatusMarkerProps = Omit<
  ComponentProps<"span">,
  "children" | "color"
> & {
  status: ToolCallStatus;
  // sm 20px, md 24px
  size?: ToolCallTimelineSize;
};

function MarkerIcon({ status }: { status: ToolCallStatus }) {
  switch (status) {
    case "running":
      return <Spinner size="sm" tone="current" aria-hidden />;
    case "complete":
      return <Check strokeWidth={2.75} />;
    case "error":
      return <X strokeWidth={2.75} />;
    case "canceled":
      return <Ban strokeWidth={2.25} />;
    case "awaiting-approval":
      return <Hand strokeWidth={2.25} />;
    default:
      return null;
  }
}

// the round status marker of a tool call, agent step or workflow node run. decorative: the row says the status in words
export function ToolCallStatusMarker({
  status: statusProp,
  size = "md",
  className,
  ...props
}: ToolCallStatusMarkerProps) {
  const status = normalizeStatus(statusProp);
  const scale: ToolCallTimelineSize = SIZES.includes(size) ? size : "md";
  const reduced = usePrefersReducedMotion();
  // the new icon grows in on a snappy spring; a call turning complete pops its check once on the bouncy one.
  // initial={false} below: a marker that mounts in a status shows it as is
  const enter = reduced ? { opacity: 0 } : { opacity: 0, scale: 0.6 };
  const transition = reduced
    ? { duration: 0.15 }
    : status === "complete"
      ? springs.bouncy
      : springs.snappy;
  return (
    <span
      data-slot="tool-call-timeline-marker"
      data-status={status}
      aria-hidden
      className={cn(
        STATUS_MARKER,
        toneClasses[TOOL_CALL_STATUS_TONES[status]],
        MARKER_LOOKS[status],
        SIZE_STYLES[scale].marker,
        className,
      )}
      {...props}
    >
      <style href="ui-tool-call-timeline" precedence="ui-lab">
        {KEYFRAMES}
      </style>
      {status === "awaiting-approval" && (
        <span
          data-slot="tool-call-timeline-ping"
          className="bitter-shimmer-motion pointer-events-none absolute inset-0 block rounded-full bg-(--tone)/40 animate-[ui-tool-call-timeline-ping_1.6s_cubic-bezier(0,0,0.2,1)_infinite]"
        />
      )}
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={status}
          className="relative flex items-center justify-center"
          initial={enter}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ ...enter, transition: { duration: 0.12 } }}
          transition={transition}
        >
          <MarkerIcon status={status} />
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

// ---------------------------------------------------------------- details

function Section({
  slot,
  label,
  className,
  children,
}: {
  slot: "input" | "output" | "error" | "logs";
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-slot={`tool-call-timeline-${slot}`}
      className={cn("flex min-w-0 flex-col gap-1.5", className)}
    >
      <span className={EYEBROW}>{label}</span>
      {children}
    </div>
  );
}

function Code({
  view,
  label,
  size,
  accent,
}: {
  view: CodeView;
  label: string;
  size: ToolCallTimelineSize;
  accent?: string;
}) {
  return (
    <CodeBlock
      code={view.code}
      language={view.language}
      // no header is shown; the name labels the scrollable region
      filename={label}
      accent={accent}
      showHeader={false}
      showLineNumbers={false}
      className={cn(
        "rounded-xl [&_[data-slot=code-block-viewport]]:max-h-(--tool-call-code-max)",
        SIZE_STYLES[size].code,
        view.language === "text" && WRAP_CODE,
      )}
    />
  );
}

function Logs({
  lines,
  labels,
  className,
}: {
  lines: string[];
  labels: ToolCallTimelineLabels;
  className?: string;
}) {
  // new lines follow at the bottom while the reader is there; scrolling up lets go (use-stick-to-bottom)
  const { scrollRef, contentRef } = useStickToBottom<HTMLDivElement>({
    initial: "instant",
  });
  return (
    <div className="relative">
      <div
        ref={scrollRef}
        role="region"
        aria-label={labels.logs}
        tabIndex={0}
        className={cn(
          "max-h-40 overflow-y-auto overscroll-contain rounded-xl bg-foreground/5 p-3 pe-11 font-mono text-[12px] leading-5 text-muted-foreground outline-hidden [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-ring/50",
          className,
        )}
      >
        <div ref={contentRef}>
          {lines.map((line, index) => (
            <div
              key={index}
              className="whitespace-pre-wrap [overflow-wrap:anywhere]"
            >
              {line}
            </div>
          ))}
        </div>
      </div>
      <CopyButton
        value={() => lines.join("\n")}
        size="sm"
        copyLabel={labels.copy}
        copiedLabel={labels.copied}
        className="absolute end-1.5 top-1.5"
      />
    </div>
  );
}

// memoized apart from the row, so a ticking duration or a toggled neighbour never re-highlights the code
const CallDetails = memo(function ToolCallDetails({
  call,
  status,
  size,
  settings,
}: {
  call: ToolCall;
  status: ToolCallStatus;
  size: ToolCallTimelineSize;
  settings: RowSettings;
}) {
  const { labels, classNames } = settings;
  const input = call.input;
  const output = call.output;
  const inputView = useMemo(
    () => (input === undefined ? null : toCode(input)),
    [input],
  );
  const outputView = useMemo(
    () => (output === undefined ? null : toCode(output)),
    [output],
  );
  const customInput =
    settings.showInput && inputView && settings.renderInput
      ? settings.renderInput(call)
      : undefined;
  const customOutput =
    settings.showOutput && outputView && settings.renderOutput
      ? settings.renderOutput(call)
      : undefined;
  const showInput =
    settings.showInput &&
    inputView !== null &&
    customInput !== null &&
    customInput !== false;
  const showOutput =
    settings.showOutput &&
    outputView !== null &&
    customOutput !== null &&
    customOutput !== false;

  return (
    <div
      data-slot="tool-call-timeline-details"
      className={cn(
        "flex min-w-0 flex-col gap-3 pt-0.5 pb-3 ps-1.5",
        classNames.details,
      )}
    >
      {call.description ? (
        <p
          data-slot="tool-call-timeline-description"
          className={cn(
            "text-[13px] leading-5 text-muted-foreground",
            classNames.description,
          )}
        >
          {call.description}
        </p>
      ) : null}
      {showInput && inputView ? (
        <Section slot="input" label={labels.input} className={classNames.input}>
          {customInput !== undefined ? (
            customInput
          ) : (
            <Code
              view={inputView}
              label={labels.input}
              size={size}
              accent={settings.codeAccent}
            />
          )}
        </Section>
      ) : null}
      {showOutput && outputView ? (
        <Section
          slot="output"
          label={labels.output}
          className={classNames.output}
        >
          {customOutput !== undefined ? (
            customOutput
          ) : (
            <Code
              view={outputView}
              label={labels.output}
              size={size}
              accent={settings.codeAccent}
            />
          )}
        </Section>
      ) : null}
      {status === "error" && call.error ? (
        <Section slot="error" label={labels.error} className={classNames.error}>
          <div className="flex items-start gap-2 rounded-xl bg-destructive-soft px-3 py-2 text-[13px] leading-5 text-destructive-soft-foreground [overflow-wrap:anywhere]">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0">{call.error}</span>
          </div>
        </Section>
      ) : null}
      {call.logs?.length ? (
        <Section slot="logs" label={labels.logs}>
          <Logs lines={call.logs} labels={labels} className={classNames.logs} />
        </Section>
      ) : null}
    </div>
  );
});

// ---------------------------------------------------------------- row

type LiProps = Omit<
  ComponentProps<"li">,
  | "children"
  | "color"
  | "onDrag"
  | "onDragStart"
  | "onDragEnd"
  | "onAnimationStart"
>;

type CallRowProps = {
  call: ToolCall;
  size: ToolCallTimelineSize;
  // hides the rail to the next marker
  last: boolean;
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
  settings: RowSettings;
  liProps?: LiProps;
};

type Pending = "approve" | "reject" | "retry" | null;

// rows render their sub-steps with themselves, so the type is spelled out
const CallRow: NamedExoticComponent<CallRowProps> = memo(function ToolCallRow({
  call,
  size,
  last,
  expanded,
  onToggle,
  settings,
  liProps,
}: CallRowProps) {
  const { labels, classNames } = settings;
  const status = normalizeStatus(call.status);
  const title = getToolCallTitle(call);
  const statusWord =
    labels.status[status] ?? DEFAULT_TOOL_CALL_STATUS_LABELS[status];
  const open = expanded.has(call.id);
  const disclosable = hasDetails(call, status, settings);
  const style = SIZE_STYLES[size];
  const loud = LOUD.has(status);
  const steps = call.steps?.length ? call.steps : null;

  const reduced = usePrefersReducedMotion();
  const listItem = useMotionPreset("listItem");
  const collapse = useMotionPreset("collapse");
  const chevronTransition = useMotionTransition(springs.snappy);
  const id = useId();
  const detailsId = `${id}-details`;
  const nameId = `${id}-name`;
  const headerRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<Pending>(null);

  const approval =
    status === "awaiting-approval" &&
    Boolean(settings.onApprove || settings.onReject);
  const retry = status === "error" && Boolean(settings.onRetry);
  const acting = approval || retry;

  // approving, rejecting or retrying takes the buttons away: focus that was on them moves to the header, not the page
  useEffect(() => {
    if (acting) return;
    // the row is still leaving (AnimatePresence), so the pressed button may still hold focus
    if (actionsRef.current?.contains(document.activeElement))
      headerRef.current?.focus({ preventScroll: true });
  }, [acting]);

  const run = (
    kind: Exclude<Pending, null>,
    handler: ToolCallHandler | undefined,
  ) => {
    if (!handler || pending) return;
    const result = handler(call);
    if (result && typeof (result as Promise<unknown>).then === "function") {
      setPending(kind);
      (result as Promise<unknown>).then(
        () => setPending(null),
        () => setPending(null),
      );
    }
  };

  const chip =
    settings.showToolName && call.name ? (
      <span className="truncate" dir="ltr">
        {call.name}
      </span>
    ) : null;
  const badge = loud ? (
    <Badge
      size="sm"
      variant="soft"
      tone={TOOL_CALL_STATUS_TONES[status]}
      aria-hidden
      className="shrink-0"
    >
      {statusWord}
    </Badge>
  ) : null;
  // md rows put the tool name (and a loud status) on a second line when the row is narrow, so the title keeps the width
  const secondLine = size === "md" && (chip || badge);

  const content = (
    <>
      <span className={cn("flex w-full min-w-0 items-center", style.line)}>
        <span
          data-slot="tool-call-timeline-title"
          className={cn(
            "min-w-0 shrink truncate font-medium",
            status === "running" && SHIMMER,
            classNames.title,
          )}
        >
          {title}
        </span>
        {chip ? (
          <span
            id={nameId}
            data-slot="tool-call-timeline-name"
            aria-hidden
            className={cn(
              MONO_CHIP,
              "hidden min-w-0 shrink-[4]",
              CHIP_WIDE[size],
              classNames.name,
            )}
          >
            {chip}
          </span>
        ) : null}
        <span
          data-slot="tool-call-timeline-status"
          className={cn("sr-only", classNames.status)}
        >
          , {statusWord}
        </span>
        <span
          className={cn(
            "ms-auto flex shrink-0 items-center",
            size === "sm" ? "gap-1.5" : "gap-2",
          )}
        >
          {badge ? (
            <span
              className={cn(
                "shrink-0",
                size === "md"
                  ? "hidden @lg/tool-call:inline-flex"
                  : "inline-flex",
              )}
            >
              {badge}
            </span>
          ) : null}
          {settings.showDurations ? (
            <CallDuration
              call={call}
              status={status}
              pinned={settings.pinned}
              locale={settings.locale}
              className={classNames.duration}
            />
          ) : null}
          {disclosable ? (
            <motion.span
              data-slot="tool-call-timeline-chevron"
              aria-hidden
              className={cn(
                "flex shrink-0 text-muted-foreground rtl:-scale-x-100 [&_svg]:size-3.5",
                classNames.chevron,
              )}
              initial={false}
              animate={{ rotate: open ? 90 : 0 }}
              transition={chevronTransition}
            >
              <ChevronRight />
            </motion.span>
          ) : (
            // keeps the durations in one column with the rows that have a chevron
            <span aria-hidden className="size-3.5 shrink-0" />
          )}
        </span>
      </span>
      {secondLine ? (
        <span
          aria-hidden
          className="-mt-1 flex min-w-0 items-center gap-1.5 pb-2 @lg/tool-call:hidden"
        >
          {chip ? (
            <span
              data-slot="tool-call-timeline-name"
              className={cn(MONO_CHIP, "min-w-0", classNames.name)}
            >
              {chip}
            </span>
          ) : null}
          {badge}
        </span>
      ) : null}
    </>
  );

  const headerClass = cn(
    "relative flex w-full min-w-0 flex-col text-start outline-hidden",
    style.header,
    disclosable && HEADER_INTERACTIVE,
    classNames.header,
  );

  const { className: liClassName, ...liRest } = liProps ?? {};

  return (
    <motion.li
      {...listItem}
      layout={reduced ? false : "position"}
      data-slot="tool-call-timeline-item"
      data-status={status}
      data-expanded={open || undefined}
      className={cn(
        "@container/tool-call relative flex",
        style.row,
        classNames.item,
        liClassName,
      )}
      {...liRest}
    >
      {!last && (
        <span
          data-slot="tool-call-timeline-rail"
          aria-hidden
          className={cn(
            "pointer-events-none absolute w-px bg-foreground/10",
            style.rail,
            classNames.rail,
          )}
        />
      )}
      <div className={cn("flex shrink-0 justify-center", style.column)}>
        <ToolCallStatusMarker
          status={status}
          size={size}
          className={classNames.marker}
        />
      </div>
      <div className="min-w-0 flex-1">
        {disclosable ? (
          <button
            ref={headerRef}
            type="button"
            data-slot="tool-call-timeline-header"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-describedby={chip ? nameId : undefined}
            onClick={() => onToggle(call.id)}
            className={headerClass}
          >
            {content}
          </button>
        ) : (
          <div data-slot="tool-call-timeline-header" className={headerClass}>
            {content}
          </div>
        )}
        <AnimatePresence initial={false}>
          {disclosable && open && (
            <motion.div
              key="details"
              {...collapse}
              id={detailsId}
              className="overflow-hidden"
            >
              <CallDetails
                call={call}
                status={status}
                size={size}
                settings={settings}
              />
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {acting && (
            <motion.div key={status} {...collapse} className="overflow-hidden">
              <div
                ref={actionsRef}
                data-slot={
                  approval
                    ? "tool-call-timeline-approval"
                    : "tool-call-timeline-retry"
                }
                className={cn(
                  "flex gap-2 pt-0.5 pb-2 ps-1.5",
                  approval ? classNames.approval : classNames.retry,
                )}
              >
                {approval ? (
                  <>
                    {settings.onReject ? (
                      <Button
                        size="sm"
                        variant="soft"
                        leftIcon={<X />}
                        loading={pending === "reject"}
                        disabled={pending !== null && pending !== "reject"}
                        aria-label={`${labels.reject}: ${title}`}
                        onClick={() => run("reject", settings.onReject)}
                        className={ACTION}
                      >
                        {labels.reject}
                      </Button>
                    ) : null}
                    {settings.onApprove ? (
                      <Button
                        size="sm"
                        tone={settings.tone}
                        color={settings.color}
                        leftIcon={<Check />}
                        loading={pending === "approve"}
                        disabled={pending !== null && pending !== "approve"}
                        aria-label={`${labels.approve}: ${title}`}
                        onClick={() => run("approve", settings.onApprove)}
                        className={ACTION}
                      >
                        {labels.approve}
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="soft"
                    leftIcon={<RotateCcw />}
                    loading={pending === "retry"}
                    aria-label={`${labels.retry}: ${title}`}
                    onClick={() => run("retry", settings.onRetry)}
                    className={ACTION}
                  >
                    {labels.retry}
                  </Button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        {steps ? (
          <ol
            data-slot="tool-call-timeline-steps"
            className={cn(
              "mb-1 ms-3 border-s border-foreground/10 ps-3",
              classNames.steps,
            )}
          >
            <AnimatePresence initial={false}>
              {steps.map((step, index) => (
                <CallRow
                  key={step.id}
                  call={step}
                  size="sm"
                  last={index === steps.length - 1}
                  expanded={expanded}
                  onToggle={onToggle}
                  settings={settings}
                />
              ))}
            </AnimatePresence>
          </ol>
        ) : null}
      </div>
    </motion.li>
  );
});

// ---------------------------------------------------------------- shared settings

type SettingsInput = {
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
  now?: Date | number;
  locale?: string;
  labels?: ToolCallTimelineLabelsInput;
  classNames?: Partial<Record<ToolCallTimelineSlot, string>>;
};

// one settings object per list, stable while the props are: handlers go through refs, so a parent that passes new
// arrow functions on every render never re-renders the rows
function useRowSettings(input: SettingsInput): RowSettings {
  const {
    showInput,
    showOutput,
    showToolName,
    showDurations,
    renderInput,
    renderOutput,
    codeAccent,
    onApprove,
    onReject,
    onRetry,
    tone,
    color,
    now,
    locale: localeProp,
    labels: labelsProp,
    classNames,
  } = input;
  const uiLocale = useUIConfig().locale;
  const locale = useLocale(localeProp || uiLocale);
  const labels = useMemo(() => mergeLabels(labelsProp), [labelsProp]);
  const pinned = toTime(now ?? null);

  const handlers = useRef({ onApprove, onReject, onRetry });
  useEffect(() => {
    handlers.current = { onApprove, onReject, onRetry };
  }, [onApprove, onReject, onRetry]);
  const approve = useCallback(
    (call: ToolCall) => handlers.current.onApprove?.(call),
    [],
  );
  const reject = useCallback(
    (call: ToolCall) => handlers.current.onReject?.(call),
    [],
  );
  const retry = useCallback(
    (call: ToolCall) => handlers.current.onRetry?.(call),
    [],
  );
  const canApprove = Boolean(onApprove);
  const canReject = Boolean(onReject);
  const canRetry = Boolean(onRetry);

  return useMemo<RowSettings>(
    () => ({
      showInput,
      showOutput,
      showToolName,
      showDurations,
      renderInput,
      renderOutput,
      codeAccent: codeAccent || undefined,
      onApprove: canApprove ? approve : undefined,
      onReject: canReject ? reject : undefined,
      onRetry: canRetry ? retry : undefined,
      tone,
      color: color || undefined,
      pinned,
      locale,
      labels,
      classNames: classNames ?? NO_CLASSES,
    }),
    [
      showInput,
      showOutput,
      showToolName,
      showDurations,
      renderInput,
      renderOutput,
      codeAccent,
      canApprove,
      canReject,
      canRetry,
      approve,
      reject,
      retry,
      tone,
      color,
      pinned,
      locale,
      labels,
      classNames,
    ],
  );
}

// ---------------------------------------------------------------- ToolCallItem

export type ToolCallItemProps = LiProps & {
  call: ToolCall;
  // hides the rail to the next marker: set it on the last item of your list
  last?: boolean;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  // a failed call starts (or turns) expanded
  expandErrors?: boolean;
  showInput?: boolean;
  showOutput?: boolean;
  showToolName?: boolean;
  showDurations?: boolean;
  renderInput?: ToolCallRenderer;
  renderOutput?: ToolCallRenderer;
  // px of an input or output block before it scrolls
  codeMaxHeight?: number;
  // the code blocks' accent (any hex color); empty keeps the code block's own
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

// one call with its details, approval and sub-steps, for lists of your own: render it inside an <ol>
export function ToolCallItem({
  call,
  last = false,
  expanded: expandedProp,
  defaultExpanded,
  onExpandedChange,
  expandErrors = true,
  showInput = true,
  showOutput = true,
  showToolName = true,
  showDurations = true,
  renderInput,
  renderOutput,
  codeMaxHeight = 240,
  codeAccent,
  onApprove,
  onReject,
  onRetry,
  size = "md",
  tone = "neutral",
  color,
  now,
  locale,
  labels,
  classNames,
  className,
  style,
  ...props
}: ToolCallItemProps) {
  const scale: ToolCallTimelineSize = SIZES.includes(size) ? size : "md";
  const safeTone: Tone = Object.hasOwn(toneClasses, tone) ? tone : "neutral";
  const status = normalizeStatus(call.status);
  const [open, setOpen] = useControllableState({
    value: expandedProp,
    defaultValue: defaultExpanded ?? (expandErrors && status === "error"),
    onChange: onExpandedChange,
  });
  // sub-steps keep their own disclosure state
  const [inner, setInner] = useState<string[]>([]);
  const expanded = useMemo(
    () => new Set(open ? [call.id, ...inner] : inner),
    [open, inner, call.id],
  );
  const callId = call.id;
  const toggle = useCallback(
    (id: string) => {
      if (id === callId) setOpen((value) => !value);
      else
        setInner((keys) =>
          keys.includes(id) ? keys.filter((key) => key !== id) : [...keys, id],
        );
    },
    [callId, setOpen],
  );

  // a call that fails later opens by itself, like one that mounts failed
  const failed = status === "error";
  const wasFailed = useRef(failed);
  useEffect(() => {
    const before = wasFailed.current;
    wasFailed.current = failed;
    if (failed && !before && expandErrors) setOpen(true);
  }, [failed, expandErrors, setOpen]);

  const settings = useRowSettings({
    showInput,
    showOutput,
    showToolName,
    showDurations,
    renderInput,
    renderOutput,
    codeAccent,
    onApprove,
    onReject,
    onRetry,
    tone: safeTone,
    color,
    now,
    locale,
    labels,
    classNames,
  });
  const maxHeight =
    Number.isFinite(codeMaxHeight) && codeMaxHeight > 0 ? codeMaxHeight : 240;

  return (
    <AnimatePresence initial={false}>
      <CallRow
        key={call.id}
        call={call}
        size={scale}
        last={last}
        expanded={expanded}
        onToggle={toggle}
        settings={settings}
        liProps={
          {
            ...props,
            "data-tone": color ? "custom" : safeTone,
            className: cn(toneClasses[safeTone], className),
            style: {
              ...colorVars(color),
              "--tool-call-code-max": `${maxHeight}px`,
              ...style,
            } as CSSProperties,
          } as LiProps
        }
      />
    </AnimatePresence>
  );
}

// ---------------------------------------------------------------- ToolCallTimeline

export type ToolCallTimelineProps = Omit<
  ComponentProps<"div">,
  | "title"
  | "color"
  | "children"
  | "onDrag"
  | "onDragStart"
  | "onDragEnd"
  | "onAnimationStart"
> & {
  // in order; sub-steps go in each call's `steps`
  calls: ToolCall[];
  // timeline: markers on a rail. card: the timeline in a panel with a header. inline: a one-line summary that
  // expands into the timeline (inside a chat message)
  variant?: ToolCallTimelineVariant;
  // the card header, or the inline summary's lead; empty falls back to labels.summary
  title?: ReactNode;
  // inline: whether the timeline under the summary is open
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  // inline: open while a call runs or waits for approval, close 1.2s after everything finished (unless the person opened it)
  autoOpen?: boolean;
  // which calls (and sub-steps) show their details
  expandedKeys?: string[];
  defaultExpandedKeys?: string[];
  onExpandedKeysChange?: (keys: string[]) => void;
  // failed calls start expanded, and open when they fail
  expandErrors?: boolean;
  showInput?: boolean;
  showOutput?: boolean;
  // the search_invoices chip next to the title
  showToolName?: boolean;
  showDurations?: boolean;
  renderInput?: ToolCallRenderer;
  renderOutput?: ToolCallRenderer;
  // px of an input or output block before it scrolls
  codeMaxHeight?: number;
  // the code blocks' accent (any hex color); empty keeps the code block's own
  codeAccent?: string;
  // show Approve / Reject on calls awaiting approval
  onApprove?: ToolCallHandler;
  onReject?: ToolCallHandler;
  // shows Retry on failed calls
  onRetry?: ToolCallHandler;
  // titles 13 / 14px, rows 32 / 40px, markers 20 / 24px
  size?: ToolCallTimelineSize;
  // the inline summary's spinner, the card header's icon, the Approve button and focus tints. markers always use the
  // status tones (running is info)
  tone?: Tone;
  // any css color; replaces the tone
  color?: string;
  // a fixed clock for running durations (demos, tests); default the shared ticker
  now?: Date | number;
  locale?: string;
  // replaces the "No steps yet" row
  emptyState?: ReactNode;
  labels?: ToolCallTimelineLabelsInput;
  classNames?: Partial<Record<ToolCallTimelineSlot, string>>;
};

type LiveState = {
  key: string;
  statuses: Map<string, ToolCallStatus>;
  // call id + status pairs already announced: at most once each
  said: Set<string>;
  message: string;
  count: number;
};

const statusKeyOf = (flat: readonly ToolCall[]) =>
  flat
    .map((call) => `${call.id}\u0001${normalizeStatus(call.status)}`)
    .join("\u0000");

export function ToolCallTimeline(toolCallTimelineProps: ToolCallTimelineProps) {
  const {
    calls,
    variant = "timeline",
    title,
    open: openProp,
    defaultOpen = false,
    onOpenChange,
    autoOpen = true,
    expandedKeys,
    defaultExpandedKeys,
    onExpandedKeysChange,
    expandErrors = true,
    showInput = true,
    showOutput = true,
    showToolName = true,
    showDurations = true,
    renderInput,
    renderOutput,
    codeMaxHeight = 240,
    codeAccent,
    onApprove,
    onReject,
    onRetry,
    size = "md",
    tone = "neutral",
    color,
    now,
    locale,
    emptyState,
    labels: labelsProp,
    classNames,
    className,
    style,
    ...props
  } = useDefaults("tool-call-timeline", toolCallTimelineProps);
  const look: ToolCallTimelineVariant = VARIANTS.includes(variant)
    ? variant
    : "timeline";
  const scale: ToolCallTimelineSize = SIZES.includes(size) ? size : "md";
  const safeTone: Tone = Object.hasOwn(toneClasses, tone) ? tone : "neutral";
  const list = useMemo(() => (Array.isArray(calls) ? calls : []), [calls]);
  const flat = useMemo(() => flatten(list), [list]);
  const summary = useMemo(() => summarizeToolCalls(list), [list]);
  const overall = useMemo(() => overallStatus(flat), [flat]);
  const running = summary.running > 0;
  const busy = running || summary.awaiting > 0;
  const maxHeight =
    Number.isFinite(codeMaxHeight) && codeMaxHeight > 0 ? codeMaxHeight : 240;

  const settings = useRowSettings({
    showInput,
    showOutput,
    showToolName,
    showDurations,
    renderInput,
    renderOutput,
    codeAccent,
    onApprove,
    onReject,
    onRetry,
    tone: safeTone,
    color,
    now,
    locale,
    labels: labelsProp,
    classNames,
  });
  const { labels } = settings;
  const slots = settings.classNames;

  const reduced = usePrefersReducedMotion();
  const collapse = useMotionPreset("collapse");
  const chevronTransition = useMotionTransition(springs.snappy);
  const id = useId();
  const titleId = `${id}-title`;
  const bodyId = `${id}-body`;

  // ---------- which calls show their details

  const errorKey = flat
    .filter((call) => normalizeStatus(call.status) === "error")
    .map((call) => call.id)
    .join("\u0000");
  const [expandedList, setExpanded] = useControllableState<string[]>({
    value: expandedKeys,
    defaultValue: expandErrors
      ? Array.from(
          new Set([
            ...(defaultExpandedKeys ?? []),
            ...(errorKey ? errorKey.split("\u0000") : []),
          ]),
        )
      : (defaultExpandedKeys ?? []),
    onChange: onExpandedKeysChange,
  });
  const expanded = useMemo(() => new Set(expandedList), [expandedList]);
  const toggle = useCallback(
    (key: string) =>
      setExpanded((keys) =>
        keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key],
      ),
    [setExpanded],
  );

  // a call that fails opens its details (an app that controls expandedKeys hears about it through the callback)
  const seenErrors = useRef<string[] | null>(null);
  useEffect(() => {
    const ids = errorKey ? errorKey.split("\u0000") : [];
    const before = seenErrors.current;
    seenErrors.current = ids;
    if (!expandErrors) return;
    const fresh =
      before === null ? ids : ids.filter((key) => !before.includes(key));
    if (!fresh.length) return;
    setExpanded((keys) => {
      const add = fresh.filter((key) => !keys.includes(key));
      return add.length ? [...keys, ...add] : keys;
    });
  }, [errorKey, expandErrors, setExpanded]);

  // the card's expand all / collapse all
  const detailIds = useMemo(
    () =>
      flat
        .filter((call) =>
          hasDetails(call, normalizeStatus(call.status), settings),
        )
        .map((call) => call.id),
    [flat, settings],
  );
  const allOpen =
    detailIds.length > 0 && detailIds.every((key) => expanded.has(key));
  const toggleAll = () =>
    setExpanded((keys) =>
      allOpen
        ? keys.filter((key) => !detailIds.includes(key))
        : Array.from(new Set([...keys, ...detailIds])),
    );

  // ---------- inline: open / closed

  const inline = look === "inline";
  const [open, setOpen] = useControllableState({
    value: openProp,
    defaultValue: defaultOpen || (autoOpen && inline && busy),
    onChange: onOpenChange,
  });
  // true while the summary is open because of autoOpen, not because the person opened it
  const autoOpened = useRef(!defaultOpen && autoOpen && inline && busy);
  // the latest open state for the effect below, which must not re-run (and re-open) when the person closes it
  const openNow = useRef(open);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    openNow.current = open;
  });
  useEffect(() => {
    if (!inline || !autoOpen) return;
    if (busy) {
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
      // the person is working inside it (approved a call, opened a row): it stays open and keeps their focus
      if (bodyRef.current?.contains(document.activeElement)) return;
      setOpen(false);
    }, AUTO_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [busy, autoOpen, inline, setOpen]);

  // ---------- announcements: a status change after mount, once per call and status

  const statusKey = statusKeyOf(flat);
  const [live, setLive] = useState<LiveState>(() => ({
    key: statusKey,
    statuses: new Map(
      flat.map((call) => [call.id, normalizeStatus(call.status)]),
    ),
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
        if (prev.statuses.get(call.id) === status || status === "pending")
          continue;
        const token = `${call.id}\u0001${status}`;
        if (said.has(token)) continue;
        said.add(token);
        messages.push(
          labels.announce(
            getToolCallTitle(call),
            labels.status[status] ?? status,
          ),
        );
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

  // ---------- pieces

  const formattedTotal = formatNumber(summary.total, settings.locale);
  const headline = hasContent(title)
    ? title
    : labels.summary(summary.total, formattedTotal);
  const current = useMemo(() => {
    for (let index = flat.length - 1; index >= 0; index--) {
      if (normalizeStatus(flat[index].status) === "running") return flat[index];
    }
    return undefined;
  }, [flat]);

  const liveRegion = (
    <span
      data-slot="tool-call-timeline-live"
      role="status"
      aria-live="polite"
      className="sr-only"
    >
      {live.message ? <span key={live.count}>{live.message}</span> : null}
    </span>
  );

  const items = list.length ? (
    <ol
      data-slot="tool-call-timeline-list"
      aria-labelledby={look === "card" ? titleId : undefined}
      className={cn(
        "flex min-w-0 flex-col",
        inline && SIZE_STYLES[scale].inset,
        slots.list,
      )}
    >
      <AnimatePresence initial={false}>
        {list.map((call, index) => (
          <CallRow
            key={call.id}
            call={call}
            size={scale}
            last={index === list.length - 1}
            expanded={expanded}
            onToggle={toggle}
            settings={settings}
          />
        ))}
      </AnimatePresence>
    </ol>
  ) : hasContent(emptyState) ? (
    emptyState
  ) : (
    <div
      data-slot="tool-call-timeline-empty"
      className={cn(
        "flex items-center gap-3 py-1 text-sm text-muted-foreground",
        slots.empty,
      )}
    >
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-foreground/5 [&_svg]:size-4"
      >
        <Wrench />
      </span>
      {labels.empty}
    </div>
  );

  // the run's total: after the card's progress text, or as its own item in the inline pill (whose gap spaces it)
  const totalDuration = (prefix: ReactNode) =>
    showDurations && list.length ? (
      <TotalDuration
        calls={list}
        running={running}
        pinned={settings.pinned}
        locale={settings.locale}
        prefix={prefix}
      />
    ) : null;

  const rootProps = {
    "data-slot": "tool-call-timeline",
    "data-variant": look,
    "data-size": scale,
    "data-tone": color ? "custom" : safeTone,
    "data-status": overall ?? undefined,
    style: {
      ...colorVars(color),
      "--tool-call-code-max": `${maxHeight}px`,
      ...style,
    } as CSSProperties,
    ...props,
  };
  const keyframes = (
    <style href="ui-tool-call-timeline" precedence="ui-lab">
      {KEYFRAMES}
    </style>
  );

  // a run that waits for a person or failed: the summaries show it with an icon in the status color
  const attention =
    overall === "awaiting-approval" || overall === "error" ? overall : null;

  if (look === "card") {
    // while the run goes on the second line says how far it got; once it is over, what it used (unless the heading
    // already does)
    const unfinished =
      overall === "running" ||
      overall === "pending" ||
      overall === "awaiting-approval";
    const meta = !list.length
      ? labels.empty
      : unfinished
        ? labels.progress(
            summary.complete,
            summary.total,
            formatNumber(summary.complete, settings.locale),
            formattedTotal,
          )
        : hasContent(title)
          ? labels.summary(summary.total, formattedTotal)
          : "";
    return (
      <div
        {...rootProps}
        className={cn(
          toneClasses[safeTone],
          PANEL,
          "@container/tool-call-timeline flex min-w-0 flex-col p-3 sm:p-4",
          className,
        )}
      >
        {keyframes}
        <div
          data-slot="tool-call-timeline-summary"
          className={cn(
            "flex min-w-0 items-center gap-2.5 pb-2",
            slots.summary,
          )}
        >
          <span
            aria-hidden
            data-slot="tool-call-timeline-icon"
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-xl bg-(--tone-soft) text-(--tone-soft-foreground) transition-colors duration-normal ease-smooth [&_svg]:size-4",
              // a run that needs a person or failed says so with the icon too, which carries it alone in a narrow card
              attention && toneClasses[TOOL_CALL_STATUS_TONES[attention]],
              slots.summaryIcon,
            )}
          >
            {attention === "awaiting-approval" ? (
              <Hand />
            ) : attention === "error" ? (
              <CircleAlert />
            ) : (
              <Wrench />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span
              id={titleId}
              data-slot="tool-call-timeline-summary-title"
              className={cn(
                "truncate text-[15px] leading-5 font-semibold tracking-tight",
                slots.summaryTitle,
              )}
            >
              {headline}
            </span>
            <span
              data-slot="tool-call-timeline-summary-meta"
              className={cn(
                "truncate text-xs leading-4 text-muted-foreground",
                slots.summaryMeta,
              )}
            >
              {meta}
              {totalDuration(meta ? " · " : null)}
            </span>
          </div>
          {overall === "running" ? (
            <Spinner
              size="sm"
              tone={safeTone}
              color={color || undefined}
              aria-hidden
              className="shrink-0"
            />
          ) : overall ? (
            <Badge
              size="sm"
              variant="soft"
              tone={TOOL_CALL_STATUS_TONES[overall]}
              // below 448px the title keeps the room: the word stays for screen readers, the icon tile shows it
              className="shrink-0 @max-md/tool-call-timeline:sr-only"
            >
              {labels.status[overall]}
            </Badge>
          ) : null}
          {detailIds.length > 1 ? (
            <Tooltip
              content={allOpen ? labels.hideDetails : labels.showDetails}
            >
              <Button
                variant="ghost"
                size="icon-sm"
                radius="full"
                aria-label={allOpen ? labels.hideDetails : labels.showDetails}
                onClick={toggleAll}
                className="-me-1 shrink-0 text-muted-foreground"
              >
                {allOpen ? <ChevronsDownUp /> : <ChevronsUpDown />}
              </Button>
            </Tooltip>
          ) : null}
        </div>
        {items}
        {liveRegion}
      </div>
    );
  }

  if (inline) {
    const lead =
      running && current ? labels.running(getToolCallTitle(current)) : headline;
    return (
      <div
        {...rootProps}
        className={cn(
          toneClasses[safeTone],
          "@container/tool-call-timeline flex min-w-0 flex-col items-start",
          className,
        )}
      >
        {keyframes}
        {list.length ? (
          <>
            <motion.button
              type="button"
              data-slot="tool-call-timeline-summary"
              aria-expanded={open}
              aria-controls={bodyId}
              onClick={() => {
                // the person takes over: no closing by itself after this
                autoOpened.current = false;
                setOpen(!open);
              }}
              whileTap={reduced ? undefined : press.whileTap}
              transition={press.transition}
              className={cn(PILL, SIZE_STYLES[scale].pill, slots.summary)}
            >
              <span
                aria-hidden
                data-slot="tool-call-timeline-icon"
                className={cn(
                  "me-0.5 flex shrink-0 items-center justify-center",
                  scale === "sm" ? "[&_svg]:size-3" : "[&_svg]:size-3.5",
                  attention === "awaiting-approval" &&
                    "text-warning-soft-foreground",
                  attention === "error" && "text-destructive-soft-foreground",
                  slots.summaryIcon,
                )}
              >
                {running ? (
                  <Spinner
                    size={SIZE_STYLES[scale].pillIcon}
                    tone={safeTone}
                    color={color || undefined}
                    aria-hidden
                  />
                ) : attention === "awaiting-approval" ? (
                  <Hand />
                ) : attention === "error" ? (
                  <CircleAlert />
                ) : (
                  <Wrench />
                )}
              </span>
              <span
                data-slot="tool-call-timeline-summary-title"
                className={cn(
                  "min-w-0 truncate",
                  running && SHIMMER,
                  slots.summaryTitle,
                )}
              >
                {lead}
              </span>
              {totalDuration(
                <>
                  <span aria-hidden>·</span>
                  <span className="sr-only">, </span>
                </>,
              )}
              {attention ? (
                // on a phone the icon carries it (a hand or an alert in the status color) and the word stays for
                // screen readers, so the summary keeps its room
                <>
                  <span
                    aria-hidden
                    className="@max-md/tool-call-timeline:hidden"
                  >
                    ·
                  </span>
                  <span
                    className={cn(
                      "shrink-0 font-medium @max-md/tool-call-timeline:sr-only",
                      attention === "error"
                        ? "text-destructive-soft-foreground"
                        : "text-warning-soft-foreground",
                    )}
                  >
                    <span className="sr-only">, </span>
                    {labels.status[attention]}
                  </span>
                </>
              ) : null}
              <motion.span
                aria-hidden
                data-slot="tool-call-timeline-chevron"
                className={cn(
                  "flex shrink-0 rtl:-scale-x-100 [&_svg]:size-3.5",
                  slots.chevron,
                )}
                initial={false}
                animate={{ rotate: open ? 90 : 0 }}
                transition={chevronTransition}
              >
                <ChevronRight />
              </motion.span>
            </motion.button>
            <AnimatePresence initial={false}>
              {open && (
                <motion.div
                  key="body"
                  {...collapse}
                  ref={bodyRef}
                  id={bodyId}
                  className="w-full overflow-hidden"
                >
                  <div className="pt-1">{items}</div>
                </motion.div>
              )}
            </AnimatePresence>
          </>
        ) : (
          items
        )}
        {liveRegion}
      </div>
    );
  }

  return (
    <div
      {...rootProps}
      className={cn(toneClasses[safeTone], "flex min-w-0 flex-col", className)}
    >
      {keyframes}
      {items}
      {liveRegion}
    </div>
  );
}
