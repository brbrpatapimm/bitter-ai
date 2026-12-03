"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Tooltip as TooltipPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { MotionBoundary, presets } from "@/lib/motion";

function TooltipProvider({
  delayDuration = 180,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  );
}

type TooltipProps = React.ComponentProps<typeof TooltipPrimitive.Root> & {
  /** Wingo UI shorthand: pass `content` to wrap `children` automatically */
  content?: React.ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  sideOffset?: number;
  longPress?: boolean;
};

function Tooltip({
  content,
  side = "top",
  sideOffset = 6,
  longPress: _longPress,
  children,
  open: openProp,
  defaultOpen,
  onOpenChange,
  ...props
}: TooltipProps) {
  void _longPress;
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen ?? false);
  const isOpen = openProp !== undefined ? openProp : internalOpen;
  const handleOpenChange = (next: boolean) => {
    if (openProp === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };

  if (content !== undefined) {
    return (
      <TooltipPrimitive.Root
        data-slot="tooltip"
        open={isOpen}
        onOpenChange={handleOpenChange}
        {...props}
      >
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <MotionBoundary>
          <AnimatePresence>
            {isOpen && (
              <TooltipPrimitive.Portal forceMount>
                <TooltipPrimitive.Content
                  forceMount
                  asChild
                  side={side}
                  sideOffset={sideOffset}
                >
                  <motion.div
                    {...presets.tooltip}
                    data-slot="tooltip-content"
                    style={{
                      transformOrigin: "var(--radix-tooltip-content-transform-origin)",
                    }}
                    className="z-[var(--z-tooltip)] w-fit rounded-lg border border-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow-[var(--elevation-floating)]"
                  >
                    {content}
                  </motion.div>
                </TooltipPrimitive.Content>
              </TooltipPrimitive.Portal>
            )}
          </AnimatePresence>
        </MotionBoundary>
      </TooltipPrimitive.Root>
    );
  }

  return (
    <TooltipPrimitive.Root
      data-slot="tooltip"
      open={openProp}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      {...props}
    >
      {children}
    </TooltipPrimitive.Root>
  );
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  sideOffset = 6,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-[var(--z-tooltip)] w-fit origin-(--radix-tooltip-content-transform-origin) rounded-lg border border-border bg-popover px-2.5 py-1 text-xs text-balance text-popover-foreground shadow-[var(--elevation-floating)]",
          className
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
