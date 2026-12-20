"use client";

import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { AnimatePresence, motion, type Transition } from "motion/react";
import { Copy, X } from "lucide-react";
import type { ButtonSize } from "@/components/ui/button";
import { useClipboard, type CopySource } from "@/hooks/use-clipboard";
import { durations, easings, springs, usePrefersReducedMotion } from "@/lib/motion";
import { toneClasses, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";

export type CopyButtonState = "idle" | "copied" | "error";
export type CopyButtonSize = "sm" | "md" | "lg";
export type CopyButtonSlot = "icon" | "label";
export type CopyTextSlot = "value" | "icon";
export type CopyButtonLabels = { copyLabel: string; copiedLabel: string; errorLabel: string };

export const DEFAULT_COPY_BUTTON_LABELS: CopyButtonLabels = {
  copyLabel: "Copy",
  copiedLabel: "Copied",
  errorLabel: "Copy failed",
};

export const ICON_SIZES: Record<CopyButtonSize, ButtonSize> = {
  sm: "icon-sm",
  md: "icon",
  lg: "icon-lg",
};

const PENDING_DELAY = 300;
export const STACK = "grid place-items-center [grid-template-areas:'stack'] *:[grid-area:stack]";

const markTone = (tone: Tone | undefined) =>
  tone && tone !== "neutral"
    ? cn(toneClasses[tone] ?? toneClasses.success, "text-(--tone-soft-foreground)")
    : undefined;

async function readValue(value: CopySource): Promise<string> {
  const text = typeof value === "function" ? await value() : value;
  if (!text) throw new Error("Nothing to copy");
  return text;
}

let region: HTMLElement | null = null;
let announceTimer: ReturnType<typeof setTimeout> | undefined;

function liveRegion() {
  if (region?.isConnected) return region;
  region = document.createElement("div");
  region.setAttribute("data-slot", "copy-button-status");
  region.setAttribute("role", "status");
  region.setAttribute("aria-live", "polite");
  region.setAttribute("aria-atomic", "true");
  region.style.cssText =
    "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0";
  document.body.appendChild(region);
  return region;
}

function announce(text: string) {
  const node = liveRegion();
  clearTimeout(announceTimer);
  node.textContent = "";
  announceTimer = setTimeout(() => {
    node.textContent = text;
    announceTimer = setTimeout(() => (node.textContent = ""), 4000);
  }, 50);
}

export function mergeRefs<T>(...refs: (Ref<T> | undefined)[]) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    }
  };
}

type CopyStateOptions = {
  value: CopySource;
  html?: string;
  timeout: number;
  copiedLabel: string;
  errorLabel: string;
  onCopy?: (text: string) => void;
  onError?: (error: Error) => void;
};

export function useCopyState({
  value,
  html,
  timeout,
  copiedLabel,
  errorLabel,
  onCopy,
  onError,
}: CopyStateOptions) {
  const pointerRef = useRef<string>("mouse");
  const { copy, copied, error, reset } = useClipboard({
    timeout,
    onCopy: (text) => {
      if (pointerRef.current === "touch" || pointerRef.current === "pen") navigator.vibrate?.(10);
      onCopy?.(text);
    },
    onError,
  });
  const [count, setCount] = useState(0);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  useEffect(() => {
    liveRegion();
  }, []);

  useEffect(() => {
    if (!error || timeout <= 0) return;
    const timer = setTimeout(reset, timeout);
    return () => clearTimeout(timer);
  }, [error, timeout, reset]);

  const run = async () => {
    if (busy.current) return false;
    busy.current = true;
    const slow = setTimeout(() => setPending(true), PENDING_DELAY);
    const source: CopySource = typeof value === "string" && value ? value : () => readValue(value);
    const ok = await copy(source, html ? { html } : undefined);
    announce(ok ? copiedLabel : errorLabel);
    clearTimeout(slow);
    setPending(false);
    busy.current = false;
    if (ok) setCount((n) => n + 1);
    return ok;
  };

  const state: CopyButtonState = error ? "error" : copied ? "copied" : "idle";
  return { state, count, pending, run, pointerRef };
}

function DrawnCheck({ reduced }: { reduced: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <motion.path
        d="M4 12l5 5L20 6"
        initial={{ pathLength: reduced ? 1 : 0 }}
        animate={{ pathLength: 1 }}
        transition={{ ...springs.snappy, delay: 0.04 }}
      />
    </svg>
  );
}

export function IconSwap({
  state,
  count,
  icon,
  copiedIcon,
  errorIcon,
  successTone,
  errorTone,
  className,
  slot,
}: {
  state: CopyButtonState;
  count: number;
  icon?: ReactNode;
  copiedIcon?: ReactNode;
  errorIcon?: ReactNode;
  successTone?: Tone;
  errorTone?: Tone;
  className?: string;
  slot: string;
}) {
  const reduced = usePrefersReducedMotion();
  const fade: Transition = { duration: durations.fast, ease: easings.out };
  const pop: Transition = reduced ? fade : { ...springs.bouncy, opacity: fade };
  const hidden = reduced ? { opacity: 0 } : { opacity: 0, scale: 0.5 };
  const shown = reduced ? { opacity: 1 } : { opacity: 1, scale: 1 };
  const leave = { ...hidden, transition: reduced ? fade : { ...springs.snappy, opacity: fade } };

  return (
    <span data-slot={slot} data-state={state} aria-hidden className={cn(STACK, "shrink-0", className)}>
      <motion.span
        className="inline-flex"
        initial={false}
        animate={state === "idle" ? shown : hidden}
        transition={reduced ? fade : { ...springs.snappy, opacity: fade }}
      >
        {icon ?? <Copy />}
      </motion.span>
      <AnimatePresence initial={false}>
        {state === "copied" && (
          <motion.span
            key={`copied-${count}`}
            className={cn("inline-flex", markTone(successTone))}
            initial={hidden}
            animate={shown}
            exit={leave}
            transition={pop}
          >
            {copiedIcon ?? <DrawnCheck reduced={reduced} />}
          </motion.span>
        )}
        {state === "error" && (
          <motion.span
            key="error"
            className={cn("inline-flex", markTone(errorTone))}
            initial={hidden}
            animate={shown}
            exit={leave}
            transition={pop}
          >
            {errorIcon ?? <X />}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

export function SwapLabel({
  copied,
  label,
  copiedLabel,
  className,
}: {
  copied: boolean;
  label: ReactNode;
  copiedLabel: ReactNode;
  className?: string;
}) {
  const reduced = usePrefersReducedMotion();
  const transition: Transition = reduced
    ? { duration: durations.fast, ease: easings.out }
    : { ...springs.snappy, opacity: { duration: durations.fast, ease: easings.out } };
  const offset = reduced ? 0 : 5;
  return (
    <span data-slot="copy-button-label" className={cn(STACK, "justify-items-start", className)}>
      <motion.span initial={false} animate={{ opacity: copied ? 0 : 1, y: copied ? -offset : 0 }} transition={transition}>
        {label}
      </motion.span>
      <motion.span aria-hidden initial={false} animate={{ opacity: copied ? 1 : 0, y: copied ? 0 : offset }} transition={transition}>
        {copiedLabel}
      </motion.span>
    </span>
  );
}
