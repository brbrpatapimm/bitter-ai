"use client";

// Wingo UI · MIT License · https://wingo-ui.com/legal/license#mit

import { useRef, useState, type ComponentProps, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { Button, type ButtonProps, type ButtonRadius } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { CopySource } from "@/hooks/use-clipboard";
import { durations, easings, usePrefersReducedMotion } from "@/lib/motion";
import type { Tone } from "@/lib/tones";
import { useDefaults } from "@/lib/ui-config";
import { cn } from "@/lib/utils";
import {
  DEFAULT_COPY_BUTTON_LABELS,
  ICON_SIZES,
  IconSwap,
  SwapLabel,
  mergeRefs,
  useCopyState,
  type CopyButtonLabels,
  type CopyButtonSize,
  type CopyButtonSlot,
  type CopyButtonState,
  type CopyTextSlot,
} from "@/components/ui/copy-button/primitives";

export { DEFAULT_COPY_BUTTON_LABELS };
export type { CopyButtonLabels, CopyButtonSize, CopyButtonSlot, CopyButtonState, CopyTextSlot };

export type CopyButtonProps = Omit<
  ButtonProps,
  | "value"
  | "children"
  | "size"
  | "radius"
  | "onCopy"
  | "onError"
  | "classNames"
  | "asChild"
  | "leftIcon"
  | "rightIcon"
  | "spinner"
  | "loadingText"
> & {
  value: CopySource;
  html?: string;
  children?: ReactNode;
  size?: CopyButtonSize;
  radius?: ButtonRadius | "auto";
  copyLabel?: string;
  copiedLabel?: string;
  errorLabel?: string;
  tooltip?: boolean;
  timeout?: number;
  icon?: ReactNode;
  copiedIcon?: ReactNode;
  errorIcon?: ReactNode;
  successTone?: Tone;
  onCopy?: (text: string) => void;
  onError?: (error: Error) => void;
  classNames?: Partial<Record<CopyButtonSlot, string>>;
};

function resolveCopyStatusLabel(
  state: CopyButtonState,
  copyLabel: string,
  copiedLabel: string,
  errorLabel: string
): string {
  if (state === "copied") return copiedLabel;
  if (state === "error") return errorLabel;
  return copyLabel;
}

function isRenderableCopyLabel(children: ReactNode): boolean {
  return children !== undefined && children !== null && children !== false && children !== "";
}

function shouldReopenCopyTooltip(
  showTooltip: boolean,
  el: HTMLButtonElement | null,
  pointerType: string
): boolean {
  if (!showTooltip || !el) return false;
  if (pointerType === "touch" || pointerType === "pen") return false;
  return el.matches(":hover, :focus-visible");
}

function resolveCopyTextValue(value: CopySource | undefined, children: ReactNode): CopySource {
  if (value !== undefined) return value;
  return typeof children === "string" || typeof children === "number" ? String(children) : "";
}

function splitCopyButtonProps(raw: CopyButtonProps) {
  const {
    value, html, children, variant = "ghost", size = "sm", radius = "auto", tone = "neutral",
    copyLabel = DEFAULT_COPY_BUTTON_LABELS.copyLabel,
    copiedLabel = DEFAULT_COPY_BUTTON_LABELS.copiedLabel,
    errorLabel = DEFAULT_COPY_BUTTON_LABELS.errorLabel,
    tooltip = true, timeout = 2000, icon, copiedIcon, errorIcon,
    successTone = "success", loading = false, disabled = false,
    onCopy, onError, onClick, onPointerDown, classNames, className, ref, ...domProps
  } = raw;
  const hasLabel = isRenderableCopyLabel(children);
  const safeSize: CopyButtonSize = Object.hasOwn(ICON_SIZES, size) ? size : "sm";
  const resolvedRadius: ButtonRadius = radius === "auto" ? (hasLabel ? "md" : "full") : radius;
  return {
    value, html, children, variant, tone, copyLabel, copiedLabel, errorLabel,
    timeout, icon, copiedIcon, errorIcon, successTone, loading, disabled,
    onCopy, onError, onClick, onPointerDown, classNames, className, ref, domProps,
    hasLabel, safeSize, resolvedRadius, solid: variant === "solid", showTooltip: tooltip && !hasLabel,
  };
}

export function CopyButton(copyButtonProps: CopyButtonProps) {
  const cfg = splitCopyButtonProps(useDefaults("copy-button", copyButtonProps));
  const { state, count, pending, run, pointerRef } = useCopyState({
    value: cfg.value, html: cfg.html, timeout: cfg.timeout,
    copiedLabel: cfg.copiedLabel, errorLabel: cfg.errorLabel, onCopy: cfg.onCopy, onError: cfg.onError,
  });
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [tipOpen, setTipOpen] = useState(false);
  const holding = useRef(false);
  const release = () => setTimeout(() => (holding.current = false), 60);

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    cfg.onPointerDown?.(event);
    pointerRef.current = event.pointerType;
    if (event.pointerType !== "mouse") return;
    holding.current = true;
    document.addEventListener("pointerup", release, { once: true });
  };

  const handleClick = async (event: MouseEvent<HTMLButtonElement>) => {
    cfg.onClick?.(event);
    if (event.defaultPrevented) return;
    if (event.detail === 0) pointerRef.current = "keyboard";
    holding.current = true;
    release();
    await run();
    if (shouldReopenCopyTooltip(cfg.showTooltip, buttonRef.current, pointerRef.current)) {
      setTipOpen(true);
    }
  };

  const tooltipLabel = resolveCopyStatusLabel(state, cfg.copyLabel, cfg.copiedLabel, cfg.errorLabel);
  const button = (
    <Button
      {...cfg.domProps}
      ref={mergeRefs(cfg.ref, buttonRef)}
      variant={cfg.variant}
      tone={cfg.tone}
      size={cfg.hasLabel ? cfg.safeSize : ICON_SIZES[cfg.safeSize]}
      radius={cfg.resolvedRadius}
      loading={cfg.loading || pending}
      disabled={cfg.disabled}
      aria-label={cfg.hasLabel ? cfg.domProps["aria-label"] : (cfg.domProps["aria-label"] ?? cfg.copyLabel)}
      data-slot="copy-button"
      data-state={state}
      className={cfg.className}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
    >
      <IconSwap
        slot="copy-button-icon"
        state={state}
        count={count}
        icon={cfg.icon}
        copiedIcon={cfg.copiedIcon}
        errorIcon={cfg.errorIcon}
        successTone={cfg.solid ? undefined : cfg.successTone}
        errorTone={cfg.solid ? undefined : "danger"}
        className={cfg.classNames?.icon}
      />
      {cfg.hasLabel && (
        <SwapLabel
          copied={state === "copied"}
          label={cfg.children}
          copiedLabel={cfg.copiedLabel}
          className={cfg.classNames?.label}
        />
      )}
    </Button>
  );

  if (!cfg.showTooltip) return button;
  return (
    <Tooltip
      content={tooltipLabel}
      open={tipOpen}
      onOpenChange={(next) => {
        if (!next && holding.current) return;
        setTipOpen(next);
      }}
      longPress={false}
    >
      {button}
    </Tooltip>
  );
}

export type CopyTextProps = Omit<ComponentProps<"button">, "value" | "onCopy" | "onError"> & {
  value?: CopySource;
  html?: string;
  mono?: boolean;
  truncate?: boolean;
  copyLabel?: string;
  copiedLabel?: string;
  errorLabel?: string;
  timeout?: number;
  icon?: ReactNode;
  copiedIcon?: ReactNode;
  successTone?: Tone;
  onCopy?: (text: string) => void;
  onError?: (error: Error) => void;
  classNames?: Partial<Record<CopyTextSlot, string>>;
};

export function CopyText(copyTextProps: CopyTextProps) {
  const {
    value, html, mono = false, truncate = true,
    copyLabel = DEFAULT_COPY_BUTTON_LABELS.copyLabel,
    copiedLabel = DEFAULT_COPY_BUTTON_LABELS.copiedLabel,
    errorLabel = DEFAULT_COPY_BUTTON_LABELS.errorLabel,
    timeout = 2000, icon, copiedIcon, successTone = "success",
    onCopy, onError, onClick, onPointerDown, disabled = false,
    classNames, className, children, type = "button", ...props
  } = useDefaults("copy-text", copyTextProps);
  const text = resolveCopyTextValue(value, children);
  const { state, count, run, pointerRef } = useCopyState({
    value: text, html, timeout, copiedLabel, errorLabel, onCopy, onError,
  });
  const reduced = usePrefersReducedMotion();
  const titleLabel = resolveCopyStatusLabel(state, copyLabel, copiedLabel, errorLabel);
  const displayContent = children ?? (typeof value === "string" ? value : null);

  return (
    <button
      type={type}
      disabled={disabled}
      title={titleLabel}
      data-slot="copy-text"
      data-state={state}
      data-disabled={disabled || undefined}
      className={cn(
        "relative -mx-1 inline-flex max-w-full min-w-0 cursor-pointer touch-manipulation items-baseline gap-1 rounded-md px-1 text-start align-baseline text-inherit outline-hidden [-webkit-tap-highlight-color:transparent]",
        "decoration-current/40 decoration-dotted underline-offset-4 hover:underline focus-visible:underline",
        "focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-ring",
        "data-disabled:pointer-events-none data-disabled:opacity-50",
        "pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3",
        className
      )}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        pointerRef.current = event.pointerType;
      }}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (event.detail === 0) pointerRef.current = "keyboard";
        void run();
      }}
      {...props}
    >
      {count > 0 && (
        <motion.span
          key={count}
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-[inherit] bg-foreground/5"
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          transition={{ duration: reduced ? durations.fast : 0.4, ease: easings.out }}
        />
      )}
      <span
        data-slot="copy-text-value"
        className={cn("min-w-0", truncate && "truncate", mono && "font-mono text-[12.5px]", classNames?.value)}
      >
        {displayContent}
      </span>
      <IconSwap
        slot="copy-text-icon"
        state={state}
        count={count}
        icon={icon}
        copiedIcon={copiedIcon}
        successTone={successTone}
        errorTone="danger"
        className={cn(
          "size-3.5 self-center text-muted-foreground [&_svg:not([class*='size-'])]:size-3.5",
          classNames?.icon
        )}
      />
    </button>
  );
}
