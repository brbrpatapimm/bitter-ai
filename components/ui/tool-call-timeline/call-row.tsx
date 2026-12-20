"use client";

import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type NamedExoticComponent,
  type ReactNode,
  type RefObject,
} from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronRight, RotateCcw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_TOOL_CALL_STATUS_LABELS,
  TOOL_CALL_STATUS_TONES,
  getToolCallTitle,
  type ToolCall,
  type ToolCallStatus,
} from "@/lib/ai-chat";
import { springs, useMotionPreset, useMotionTransition, usePrefersReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import {
  ACTION,
  CHIP_WIDE,
  HEADER_INTERACTIVE,
  LOUD,
  MONO_CHIP,
  SHIMMER,
  SIZE_STYLES,
  type LiProps,
  type RowSettings,
  type ToolCallHandler,
  type ToolCallTimelineSize,
} from "./types";
import { hasDetails, normalizeStatus } from "./helpers";
import { CallDuration, ToolCallStatusMarker } from "./status-marker";
import { CallDetails } from "./call-details";

type CallRowProps = {
  call: ToolCall;
  size: ToolCallTimelineSize;
  last: boolean;
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
  settings: RowSettings;
  liProps?: LiProps;
};

type Pending = "approve" | "reject" | "retry" | null;

function CallRowHeaderContent({
  call, size, status, title, statusWord, open, disclosable, nameId, settings, chip, badge,
}: {
  call: ToolCall; size: ToolCallTimelineSize; status: ToolCallStatus; title: string;
  statusWord: string; open: boolean; disclosable: boolean; nameId: string;
  settings: RowSettings; chip: ReactNode; badge: ReactNode;
}) {
  const { classNames } = settings;
  const style = SIZE_STYLES[size];
  const chevronTransition = useMotionTransition(springs.snappy);
  const secondLine = size === "md" && (chip || badge);

  return (
    <>
      <span className={cn("flex w-full min-w-0 items-center", style.line)}>
        <span
          data-slot="tool-call-timeline-title"
          className={cn("min-w-0 shrink truncate font-medium", status === "running" && SHIMMER, classNames.title)}
        >
          {title}
        </span>
        {chip ? (
          <span
            id={nameId}
            data-slot="tool-call-timeline-name"
            aria-hidden
            className={cn(MONO_CHIP, "hidden min-w-0 shrink-[4]", CHIP_WIDE[size], classNames.name)}
          >
            {chip}
          </span>
        ) : null}
        <span data-slot="tool-call-timeline-status" className={cn("sr-only", classNames.status)}>
          , {statusWord}
        </span>
        <span className={cn("ms-auto flex shrink-0 items-center", size === "sm" ? "gap-1.5" : "gap-2")}>
          {badge ? (
            <span className={cn("shrink-0", size === "md" ? "hidden @lg/tool-call:inline-flex" : "inline-flex")}>
              {badge}
            </span>
          ) : null}
          {settings.showDurations ? (
            <CallDuration call={call} status={status} pinned={settings.pinned} locale={settings.locale} className={classNames.duration} />
          ) : null}
          {disclosable ? (
            <motion.span
              data-slot="tool-call-timeline-chevron"
              aria-hidden
              className={cn("flex shrink-0 text-muted-foreground rtl:-scale-x-100 [&_svg]:size-3.5", classNames.chevron)}
              initial={false}
              animate={{ rotate: open ? 90 : 0 }}
              transition={chevronTransition}
            >
              <ChevronRight />
            </motion.span>
          ) : (
            <span aria-hidden className="size-3.5 shrink-0" />
          )}
        </span>
      </span>
      {secondLine ? (
        <span aria-hidden className="-mt-1 flex min-w-0 items-center gap-1.5 pb-2 @lg/tool-call:hidden">
          {chip ? <span data-slot="tool-call-timeline-name" className={cn(MONO_CHIP, "min-w-0", classNames.name)}>{chip}</span> : null}
          {badge}
        </span>
      ) : null}
    </>
  );
}

function CallRowActions({
  actionsRef, approval, pending, title, settings, onRun,
}: {
  actionsRef: RefObject<HTMLDivElement | null>;
  approval: boolean;
  pending: Pending;
  title: string;
  settings: RowSettings;
  onRun: (kind: Exclude<Pending, null>, handler: ToolCallHandler | undefined) => void;
}) {
  const { labels, classNames } = settings;
  return (
    <div
      ref={actionsRef}
      data-slot={approval ? "tool-call-timeline-approval" : "tool-call-timeline-retry"}
      className={cn("flex gap-2 pt-0.5 pb-2 ps-1.5", approval ? classNames.approval : classNames.retry)}
    >
      {approval ? (
        <>
          {settings.onReject ? (
            <Button
              size="sm" variant="soft" leftIcon={<X />} loading={pending === "reject"}
              disabled={pending !== null && pending !== "reject"} aria-label={`${labels.reject}: ${title}`}
              onClick={() => onRun("reject", settings.onReject)} className={ACTION}
            >
              {labels.reject}
            </Button>
          ) : null}
          {settings.onApprove ? (
            <Button
              size="sm" tone={settings.tone} color={settings.color} leftIcon={<Check />} loading={pending === "approve"}
              disabled={pending !== null && pending !== "approve"} aria-label={`${labels.approve}: ${title}`}
              onClick={() => onRun("approve", settings.onApprove)} className={ACTION}
            >
              {labels.approve}
            </Button>
          ) : null}
        </>
      ) : (
        <Button
          size="sm" variant="soft" leftIcon={<RotateCcw />} loading={pending === "retry"}
          aria-label={`${labels.retry}: ${title}`} onClick={() => onRun("retry", settings.onRetry)} className={ACTION}
        >
          {labels.retry}
        </Button>
      )}
    </div>
  );
}

function usePendingCallAction(call: ToolCall) {
  const [pending, setPending] = useState<Pending>(null);
  const run = (kind: Exclude<Pending, null>, handler: ToolCallHandler | undefined) => {
    if (!handler || pending) return;
    const result = handler(call);
    if (result && typeof (result as Promise<unknown>).then === "function") {
      setPending(kind);
      (result as Promise<unknown>).then(() => setPending(null), () => setPending(null));
    }
  };
  return { pending, run };
}

function CallRowHeaderTrigger({
  disclosable,
  headerRef,
  open,
  detailsId,
  describedBy,
  onToggle,
  headerClass,
  children,
}: {
  disclosable: boolean;
  headerRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  detailsId: string;
  describedBy?: string;
  onToggle: () => void;
  headerClass: string;
  children: ReactNode;
}) {
  if (!disclosable) return <div data-slot="tool-call-timeline-header" className={headerClass}>{children}</div>;
  return (
    <button
      ref={headerRef} type="button" data-slot="tool-call-timeline-header"
      aria-expanded={open} aria-controls={detailsId} aria-describedby={describedBy}
      onClick={onToggle} className={headerClass}
    >
      {children}
    </button>
  );
}

function CallRowStatusBadge({ status, statusWord }: { status: ToolCallStatus; statusWord: string }) {
  if (!LOUD.has(status)) return null;
  return (
    <Badge size="sm" variant="soft" tone={TOOL_CALL_STATUS_TONES[status]} aria-hidden className="shrink-0">
      {statusWord}
    </Badge>
  );
}

export const CallRow: NamedExoticComponent<CallRowProps> = memo(function ToolCallRow({
  call, size, last, expanded, onToggle, settings, liProps,
}: CallRowProps) {
  const { labels, classNames } = settings;
  const status = normalizeStatus(call.status);
  const title = getToolCallTitle(call);
  const statusWord = labels.status[status] ?? DEFAULT_TOOL_CALL_STATUS_LABELS[status];
  const open = expanded.has(call.id);
  const disclosable = hasDetails(call, status, settings);
  const style = SIZE_STYLES[size];
  const steps = call.steps?.length ? call.steps : null;

  const reduced = usePrefersReducedMotion();
  const listItem = useMotionPreset("listItem");
  const collapse = useMotionPreset("collapse");
  const id = useId();
  const detailsId = `${id}-details`;
  const nameId = `${id}-name`;
  const headerRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const { pending, run } = usePendingCallAction(call);

  const approval = status === "awaiting-approval" && Boolean(settings.onApprove || settings.onReject);
  const acting = approval || (status === "error" && Boolean(settings.onRetry));

  useEffect(() => {
    if (!acting && actionsRef.current?.contains(document.activeElement)) {
      headerRef.current?.focus({ preventScroll: true });
    }
  }, [acting]);

  const chip = settings.showToolName && call.name ? <span className="truncate" dir="ltr">{call.name}</span> : null;
  const badge = <CallRowStatusBadge status={status} statusWord={statusWord} />;

  const headerClass = cn("relative flex w-full min-w-0 flex-col text-start outline-hidden", style.header, disclosable && HEADER_INTERACTIVE, classNames.header);
  const { className: liClassName, ...liRest } = liProps ?? {};

  return (
    <motion.li
      {...listItem}
      layout={reduced ? false : "position"}
      data-slot="tool-call-timeline-item"
      data-status={status}
      data-expanded={open || undefined}
      className={cn("@container/tool-call relative flex", style.row, classNames.item, liClassName)}
      {...liRest}
    >
      {!last && (
        <span data-slot="tool-call-timeline-rail" aria-hidden className={cn("pointer-events-none absolute w-px bg-foreground/10", style.rail, classNames.rail)} />
      )}
      <div className={cn("flex shrink-0 justify-center", style.column)}>
        <ToolCallStatusMarker status={status} size={size} className={classNames.marker} />
      </div>
      <div className="min-w-0 flex-1">
        <CallRowHeaderTrigger
          disclosable={disclosable} headerRef={headerRef} open={open} detailsId={detailsId}
          describedBy={chip ? nameId : undefined} onToggle={() => onToggle(call.id)} headerClass={headerClass}
        >
          <CallRowHeaderContent
            call={call} size={size} status={status} title={title} statusWord={statusWord}
            open={open} disclosable={disclosable} nameId={nameId} settings={settings} chip={chip} badge={badge}
          />
        </CallRowHeaderTrigger>
        <AnimatePresence initial={false}>
          {disclosable && open && (
            <motion.div key="details" {...collapse} id={detailsId} className="overflow-hidden">
              <CallDetails call={call} status={status} size={size} settings={settings} />
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {acting && (
            <motion.div key={status} {...collapse} className="overflow-hidden">
              <CallRowActions actionsRef={actionsRef} approval={approval} pending={pending} title={title} settings={settings} onRun={run} />
            </motion.div>
          )}
        </AnimatePresence>
        {steps ? (
          <ol data-slot="tool-call-timeline-steps" className={cn("mb-1 ms-3 border-s border-foreground/10 ps-3", classNames.steps)}>
            <AnimatePresence initial={false}>
              {steps.map((step, index) => (
                <CallRow key={step.id} call={step} size="sm" last={index === steps.length - 1} expanded={expanded} onToggle={onToggle} settings={settings} />
              ))}
            </AnimatePresence>
          </ol>
        ) : null}
      </div>
    </motion.li>
  );
});
