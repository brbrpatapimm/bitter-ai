"use client";

// Wingo UI Pro · https://wingo-ui.com/legal/license

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import { Brain, ChevronRight } from "lucide-react";
import { Markdown, markdownToText } from "@/components/ui/markdown";
import { useControllableState } from "@/hooks/use-controllable-state";
import { useLocale } from "@/hooks/use-locale";
import { useStickToBottom } from "@/hooks/use-stick-to-bottom";
import {
  formatDuration,
  getElapsed,
  useTicker,
  type ChatReasoning,
} from "@/lib/ai-chat";
import {
  presets,
  reducePreset,
  springs,
  usePrefersReducedMotion,
} from "@/lib/motion";
import { colorVars, toneClasses, type Tone } from "@/lib/tones";
import { useDefaults, useUIConfig } from "@/lib/ui-config";
import { cn } from "@/lib/utils";

export type ReasoningIndicatorVariant = "ghost" | "soft" | "outline";
export type ReasoningIndicatorSize = "sm" | "md";
export type ReasoningIndicatorSlot =
  "trigger" | "icon" | "label" | "duration" | "peek" | "content" | "body";
export type { Tone as ReasoningIndicatorTone };

// the time shape of ChatReasoning (a Date, an ISO string or epoch ms)
type TimeInput = NonNullable<ChatReasoning["startedAt"]>;

export type ReasoningIndicatorLabels = {
  // the label while it thinks
  thinking: string;
  // the label when done, with the formatted duration ("12 s")
  thought: (duration: string) => string;
  // the label when done without timing data
  thoughtBriefly: string;
  // for a parent whose message was stopped: label={labels.stopped(duration)}
  stopped: (duration: string) => string;
  // sr-only, after the visible label on the trigger
  show: string;
  hide: string;
};

export const DEFAULT_REASONING_INDICATOR_LABELS: ReasoningIndicatorLabels = {
  thinking: "Thinking",
  thought: (duration) => `Thought for ${duration}`,
  thoughtBriefly: "Thought for a few seconds",
  stopped: (duration) => `Stopped after ${duration}`,
  show: "Show reasoning",
  hide: "Hide reasoning",
};

export type ReasoningIndicatorProps = Omit<
  ComponentProps<"div">,
  "children" | "color" | "content"
> & {
  // the reasoning as markdown
  content?: string;
  // replaces the markdown body (steps, a list of searched sites)
  children?: ReactNode;
  // thinking now: shimmer, live timer, peek, follow-scroll
  streaming?: boolean;
  startedAt?: TimeInput;
  endedAt?: TimeInput;
  durationMs?: number;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  // when streaming ends, close again if it was open from the start (never if the person opened it)
  autoCollapse?: boolean;
  // the two-line live preview under the label while streaming and closed
  peek?: boolean;
  // replaces the default label ("Searching the web", a stopped note)
  label?: ReactNode;
  icon?: ReactNode;
  showIcon?: boolean;
  // the live timer while thinking and the time in the done label
  showDuration?: boolean;
  // ghost: a flush text row (in messages); soft / outline: a rounded box (standalone)
  variant?: ReasoningIndicatorVariant;
  // trigger 28 / 32px, 13 / 14px text; the body is markdown sm either way
  size?: ReasoningIndicatorSize;
  // px of the open body before it scrolls; 0 = no cap
  maxHeight?: number;
  // the rail and the icon while streaming
  tone?: Tone;
  // any css color; replaces the tone
  color?: string;
  // the moving highlight on the label while streaming
  shimmer?: boolean;
  // pins the clock (screenshots, tests); default a live ticker while streaming
  now?: Date | number;
  locale?: string;
  labels?: Partial<ReasoningIndicatorLabels>;
  classNames?: Partial<Record<ReasoningIndicatorSlot, string>>;
};

// shimmering status text (W9 1.6). deviation (W9 1.8): it animates background-position on one line of bg-clip-text,
// paint only, no layout
const SHIMMER =
  "bg-[linear-gradient(90deg,var(--muted-foreground)_0%,var(--muted-foreground)_40%,var(--foreground)_50%,var(--muted-foreground)_60%,var(--muted-foreground)_100%)] bg-[length:250%_100%] bg-clip-text text-transparent animate-[ui-reasoning-indicator-shimmer_2.2s_linear_infinite]";

const KEYFRAMES =
  "@keyframes ui-reasoning-indicator-shimmer{from{background-position:100% 0}to{background-position:0 0}}@keyframes ui-reasoning-indicator-pulse{0%,100%{opacity:1}50%{opacity:.45}}";

// the 44px hit area on coarse pointers comes from a pseudo-element, so the row never grows visually
const TRIGGER_SIZES: Record<ReasoningIndicatorSize, string> = {
  md: "h-8 gap-1.5 px-2 text-sm pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5",
  sm: "h-7 gap-1.5 px-1.5 text-[13px] pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2",
};

// ghost sits flush with the text around it; in a box the row spans the box and keeps its text on the padding line
const TRIGGER_BLEED: Record<
  ReasoningIndicatorSize,
  Record<"flush" | "box", string>
> = {
  md: { flush: "-mx-2", box: "-mx-2 w-[calc(100%+--spacing(4))]" },
  sm: { flush: "-mx-1.5", box: "-mx-1.5 w-[calc(100%+--spacing(3))]" },
};

const VARIANTS: Record<ReasoningIndicatorVariant, string> = {
  ghost: "",
  soft: "rounded-2xl bg-foreground/5 px-3 py-2",
  outline: "rounded-2xl border border-foreground/10 px-3 py-2",
};

const TRIGGER_BASE =
  "group relative inline-flex max-w-full min-w-0 items-center text-muted-foreground outline-hidden";

const PRESSABLE =
  "cursor-pointer touch-manipulation select-none [-webkit-tap-highlight-color:transparent] transition-colors duration-fast ease-smooth hover:text-foreground aria-expanded:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring";

const toMs = (value: Date | number) =>
  value instanceof Date ? value.getTime() : value;

const PEEK_SOURCE = 1200;
const PEEK_CHARS = 240;

// the tail of the reasoning as plain lines: only the last part of the source is converted, so 20.000 characters
// cost the same as 200
function peekLines(content: string): string[] {
  const source =
    content.length > PEEK_SOURCE ? content.slice(-PEEK_SOURCE) : content;
  const text = markdownToText(source);
  const tail = text.length > PEEK_CHARS ? text.slice(-PEEK_CHARS) : text;
  return tail
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function ReasoningIndicator(
  reasoningIndicatorProps: ReasoningIndicatorProps,
) {
  const {
    content = "",
    children,
    streaming = false,
    startedAt,
    endedAt,
    durationMs,
    open: openProp,
    defaultOpen = false,
    onOpenChange,
    autoCollapse = true,
    peek = true,
    label = "",
    icon = <Brain />,
    showIcon = true,
    showDuration = true,
    variant = "ghost",
    size = "md",
    maxHeight = 320,
    tone = "neutral",
    color = "",
    shimmer = true,
    now,
    locale: localeProp = "",
    labels: labelsProp,
    classNames,
    className,
    style,
    ...props
  } = useDefaults("reasoning-indicator", reasoningIndicatorProps);
  const uiLocale = useUIConfig().locale;
  const locale = useLocale(localeProp || uiLocale);
  const reduced = usePrefersReducedMotion();
  const id = useId();
  const triggerId = `${id}-trigger`;
  const contentId = `${id}-content`;

  const labels = useMemo(
    () => ({ ...DEFAULT_REASONING_INDICATOR_LABELS, ...labelsProp }),
    [labelsProp],
  );
  const safeSize: ReasoningIndicatorSize = TRIGGER_SIZES[size] ? size : "md";
  const safeVariant: ReasoningIndicatorVariant =
    variant in VARIANTS ? variant : "ghost";
  const boxed = safeVariant !== "ghost";

  const [open, setOpen] = useControllableState({
    value: openProp,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  });

  // autoCollapse: remember whether this stream started open and whether the person touched the trigger since
  const run = useRef({
    streaming,
    startedOpen: streaming && open,
    touched: false,
  });
  useEffect(() => {
    const current = run.current;
    if (current.streaming === streaming) return;
    const collapse =
      !streaming && autoCollapse && current.startedOpen && !current.touched;
    run.current = { streaming, startedOpen: streaming && open, touched: false };
    if (collapse) setOpen(false);
  }, [streaming, autoCollapse, open, setOpen]);

  // tenths tick every 100ms below 10 s, then whole seconds every 1000ms (pure dual-ticker, no render-time setState)
  const pinned = now !== undefined;
  const ticking = streaming && !pinned;
  const coarse = useTicker(ticking, 1000);
  const coarseElapsed = streaming ? getElapsed({ startedAt }, coarse) : null;
  const fine = useTicker(
    ticking && (coarseElapsed === null || coarseElapsed < 10_000),
    100,
  );
  const clock = pinned ? toMs(now) : (fine ?? coarse);
  const elapsed = streaming
    ? getElapsed({ startedAt }, clock)
    : getElapsed({ startedAt, endedAt, durationMs });

  const hasBody = Boolean(content.trim()) || children != null;
  const duration =
    elapsed === null ? null : formatDuration(elapsed, { locale });
  const customLabel =
    label !== "" && label !== null && label !== undefined && label !== false;

  const text: ReactNode = customLabel
    ? label
    : streaming
      ? labels.thinking
      : showDuration && duration
        ? labels.thought(duration)
        : labels.thoughtBriefly;
  const liveDuration = streaming && showDuration && duration;
  const animated = streaming && shimmer && !reduced;

  const lines = useMemo(
    () => (streaming && peek && !open && content ? peekLines(content) : []),
    [streaming, peek, open, content],
  );
  // a new paragraph gets a new key, so it slides in once; tokens landing on the same line do not remount it
  const lastLineKey = useMemo(
    () => (lines.length ? content.split("\n").length : 0),
    [lines.length, content],
  );

  const toggle = () => {
    run.current.touched = true;
    setOpen(!open);
  };

  const iconNode = showIcon ? (
    <span
      data-slot="reasoning-indicator-icon"
      aria-hidden
      className={cn(
        "inline-flex shrink-0 transition-colors duration-fast [&_svg]:size-4",
        streaming && "text-(--tone-soft-foreground)",
        animated &&
          "motion-safe:animate-[ui-reasoning-indicator-pulse_1.8s_ease-in-out_infinite]",
        classNames?.icon,
      )}
    >
      {icon}
    </span>
  ) : null;

  const labelNode = (
    <span
      data-slot="reasoning-indicator-label"
      className={cn(
        "min-w-0 truncate pr-1.5 font-medium",
        animated && SHIMMER,
        classNames?.label,
      )}
    >
      {text}
    </span>
  );

  const durationNode = liveDuration ? (
    <span
      data-slot="reasoning-indicator-duration"
      className={cn(
        "shrink-0 tabular-nums text-muted-foreground",
        classNames?.duration,
      )}
    >
      <span aria-hidden>· </span>
      {duration}
    </span>
  ) : null;

  const chevronTransition = reduced ? { duration: 0 } : springs.snappy;

  return (
    <div
      data-slot="reasoning-indicator"
      data-state={open && hasBody ? "open" : "closed"}
      data-streaming={streaming || undefined}
      data-variant={safeVariant}
      data-size={safeSize}
      data-tone={color ? "custom" : tone}
      aria-busy={streaming || undefined}
      className={cn(
        "flex min-w-0 max-w-full flex-col items-start",
        toneClasses[tone] ?? toneClasses.neutral,
        VARIANTS[safeVariant],
        boxed && "items-stretch",
        className,
      )}
      style={{ ...colorVars(color || undefined), ...style }}
      {...props}
    >
      <style href="ui-reasoning-indicator" precedence="ui-lab">
        {KEYFRAMES}
      </style>
      {hasBody ? (
        <button
          type="button"
          id={triggerId}
          data-slot="reasoning-indicator-trigger"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={toggle}
          className={cn(
            TRIGGER_BASE,
            PRESSABLE,
            TRIGGER_SIZES[safeSize],
            TRIGGER_BLEED[safeSize][boxed ? "box" : "flush"],
            boxed ? "rounded-xl" : "rounded-full",
            classNames?.trigger,
          )}
        >
          {iconNode}
          {labelNode}
          {durationNode}
          <span className="sr-only"> {open ? labels.hide : labels.show}</span>
          <motion.span
            aria-hidden
            data-slot="reasoning-indicator-chevron"
            className={cn(
              "inline-flex shrink-0 opacity-70 transition-opacity duration-fast group-hover:opacity-100 [&_svg]:size-3.5",
              boxed && "ms-auto",
            )}
            initial={false}
            animate={{ rotate: open ? 90 : 0 }}
            transition={chevronTransition}
          >
            <ChevronRight />
          </motion.span>
        </button>
      ) : (
        <div
          id={triggerId}
          data-slot="reasoning-indicator-trigger"
          className={cn(
            TRIGGER_BASE,
            TRIGGER_SIZES[safeSize],
            TRIGGER_BLEED[safeSize][boxed ? "box" : "flush"],
            classNames?.trigger,
          )}
        >
          {iconNode}
          {labelNode}
          {durationNode}
        </div>
      )}

      {lines.length > 0 && (
        // pointer shortcut to the trigger (which stays the keyboard and screen reader path)
        <div
          data-slot="reasoning-indicator-peek"
          aria-hidden
          onClick={hasBody ? toggle : undefined}
          className={cn(
            "relative mt-1 flex max-h-12 w-full cursor-pointer touch-manipulation flex-col justify-end overflow-hidden ps-3 text-[13px] leading-6 text-muted-foreground select-none [-webkit-tap-highlight-color:transparent]",
            // fade the older line only when there is one above the newest
            lines.length > 1 &&
              "[mask-image:linear-gradient(to_bottom,transparent,black_45%)]",
            classNames?.peek,
          )}
        >
          {lines.map((line, index) =>
            index === lines.length - 1 && !reduced ? (
              <motion.p
                key={`last-${lastLineKey}`}
                className="shrink-0 [overflow-wrap:anywhere]"
                {...presets.fade}
              >
                {line}
              </motion.p>
            ) : (
              <p key={index} className="shrink-0 [overflow-wrap:anywhere]">
                {line}
              </p>
            ),
          )}
        </div>
      )}

      <AnimatePresence initial={false}>
        {open && hasBody && (
          <motion.div
            key="content"
            id={contentId}
            role="region"
            aria-labelledby={triggerId}
            data-slot="reasoning-indicator-content"
            className={cn(
              "w-full min-w-0 overflow-hidden",
              classNames?.content,
            )}
            {...(reduced
              ? {
                  ...reducePreset(presets.collapse, true),
                  transition: { duration: 0 },
                }
              : presets.collapse)}
          >
            <ReasoningBody
              streaming={streaming}
              maxHeight={maxHeight}
              className={classNames?.body}
            >
              {children ?? (
                <Markdown
                  size="sm"
                  variant="compact"
                  streaming={streaming}
                  caret="none"
                  className="text-muted-foreground"
                >
                  {content}
                </Markdown>
              )}
            </ReasoningBody>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// mounted when the disclosure opens, so the scroller starts at the newest thought while streaming and at the top
// once done
function ReasoningBody({
  streaming,
  maxHeight,
  className,
  children,
}: {
  streaming: boolean;
  maxHeight: number;
  className?: string;
  children: ReactNode;
}) {
  const { scrollRef, contentRef, scrollToBottom } =
    useStickToBottom<HTMLDivElement>({
      enabled: streaming,
      initial: streaming ? "instant" : false,
    });

  // a second phase of thinking picks up following again
  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (streaming && !wasStreaming.current) scrollToBottom("instant");
    wasStreaming.current = streaming;
  }, [streaming, scrollToBottom]);

  const capped = maxHeight > 0;

  return (
    <div
      data-slot="reasoning-indicator-body"
      className={cn(
        "mt-2 mb-1 border-s-2 border-(--tone-border) ps-3",
        className,
      )}
    >
      <div
        ref={scrollRef}
        tabIndex={capped ? 0 : undefined}
        className={cn(
          "overflow-y-auto overscroll-contain rounded-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring",
          // on a phone a long chain of thought never pushes the answer off screen
          capped &&
            "max-h-(--reasoning-max-height) max-md:max-h-[min(var(--reasoning-max-height),40dvh)]",
        )}
        style={
          capped
            ? ({ "--reasoning-max-height": `${maxHeight}px` } as CSSProperties)
            : undefined
        }
      >
        <div ref={contentRef}>{children}</div>
      </div>
    </div>
  );
}

export default ReasoningIndicator;
