"use client";

// Wingo UI · MIT License · https://wingo-ui.com/legal/license#mit

import { useMemo, useState, type ReactNode } from "react";
import { Drawer } from "vaul";
import useMeasure from "react-use-measure";
import { motion, AnimatePresence } from "motion/react";
import clsx from "clsx";
import { useDefaults } from "@/lib/ui-config";
import { CloseIcon, DotsIcon } from "@/components/ui/family-drawer/icons";
import {
  DEFAULT_ACCENT,
  DEFAULT_DANGER,
  buildDefaultFamilyDrawerViews,
  type FamilyDrawerApi,
  type FamilyDrawerView,
  type SetView,
} from "@/components/ui/family-drawer/views";

export type { FamilyDrawerApi, FamilyDrawerView };
export {
  Button,
  SecondaryButton,
  Header,
  Phrase,
  Key,
  RemoveWallet,
  DefaultView,
} from "@/components/ui/family-drawer/views";
export {
  RecoveryPhraseIcon,
  ShieldIcon,
  PassIcon,
  BannedIcon,
  FaceIDIcon,
  DangerIcon,
  CloseIcon,
  LockIcon,
  WarningIcon,
  PhraseIcon,
  CrossIcon,
} from "@/components/ui/family-drawer/icons";

export type FamilyDrawerSize = "sm" | "md" | "lg";

export type FamilyDrawerProps = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  triggerLabel?: string;
  views?: Record<string, FamilyDrawerView>;
  defaultView?: string;
  onViewChange?: (view: string) => void;
  title?: string;
  accent?: string;
  size?: FamilyDrawerSize;
  radius?: number;
  showCloseButton?: boolean;
  dismissible?: boolean;
  danger?: string;
  surface?: string;
  closeLabel?: string;
  className?: string;
};

const WIDTHS: Record<FamilyDrawerSize, number> = { sm: 320, md: 361, lg: 420 };

function DefaultDrawerTrigger({ label }: { label: string }) {
  return (
    <button
      type="button"
      data-slot="family-drawer-trigger"
      className="inline-flex h-11 items-center gap-2 rounded-full bg-foreground px-5 text-[15px] font-medium text-background shadow-sm outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-95"
      style={{ fontFamily: "var(--font-open-runde)" }}
    >
      <DotsIcon />
      {label}
    </button>
  );
}

function resolveDrawerOpacityDuration(from: number, to: number): number {
  const MIN_DURATION = 0.15;
  const MAX_DURATION = 0.27;
  if (!from) return MIN_DURATION;
  return Math.min(Math.max(Math.abs(to - from) / 500, MIN_DURATION), MAX_DURATION);
}

function normalizeFamilyDrawerProps(raw: FamilyDrawerProps) {
  return {
    openProp: raw.open,
    defaultOpen: raw.defaultOpen ?? false,
    onOpenChange: raw.onOpenChange,
    trigger: raw.trigger,
    triggerLabel: raw.triggerLabel ?? "Try it out",
    views: raw.views,
    defaultView: raw.defaultView ?? "default",
    onViewChange: raw.onViewChange,
    title: raw.title ?? "Options",
    accent: raw.accent ?? DEFAULT_ACCENT,
    size: raw.size ?? ("md" as FamilyDrawerSize),
    radius: raw.radius ?? 36,
    showCloseButton: raw.showCloseButton ?? true,
    dismissible: raw.dismissible ?? true,
    danger: raw.danger ?? DEFAULT_DANGER,
    surface: raw.surface ?? "",
    closeLabel: raw.closeLabel ?? "Close",
    className: raw.className,
  };
}

export default function FamilyDrawer(familyDrawerProps: FamilyDrawerProps) {
  const cfg = normalizeFamilyDrawerProps(useDefaults("family-drawer", familyDrawerProps));
  const [openState, setOpenState] = useState(cfg.defaultOpen);
  const isOpen = cfg.openProp ?? openState;
  const setIsOpen = (next: boolean) => {
    if (cfg.openProp === undefined) setOpenState(next);
    cfg.onOpenChange?.(next);
  };

  const [view, setViewState] = useState(cfg.defaultView);
  const setView: SetView = (next) => {
    setViewState(next);
    cfg.onViewChange?.(next);
  };

  const [elementRef, bounds] = useMeasure({ offsetSize: true });
  const [heights, setHeights] = useState({ from: 0, to: 0 });
  if (bounds.height !== heights.to) setHeights({ from: heights.to, to: bounds.height });

  const allViews = useMemo(
    () => cfg.views ?? buildDefaultFamilyDrawerViews(cfg.title, cfg.accent, cfg.danger),
    [cfg.views, cfg.title, cfg.accent, cfg.danger]
  );
  const current = allViews[view] ?? allViews[cfg.defaultView];
  const content = typeof current === "function" ? current({ view, setView, close: () => setIsOpen(false) }) : current;
  const opacityDuration = resolveDrawerOpacityDuration(heights.from, heights.to);

  return (
    <Drawer.Root open={isOpen} onOpenChange={setIsOpen} dismissible={cfg.dismissible}>
      <Drawer.Trigger asChild>{cfg.trigger ?? <DefaultDrawerTrigger label={cfg.triggerLabel} />}</Drawer.Trigger>
      <Drawer.Portal>
        <Drawer.Overlay
          className="fixed inset-0 z-overlay bg-black/30 backdrop-blur-xs"
          onClick={cfg.dismissible ? () => setIsOpen(false) : undefined}
        />
        <Drawer.Content
          asChild
          aria-describedby={undefined}
          className={clsx(
            "fixed inset-x-4 bottom-4 z-modal mx-auto overflow-hidden outline-hidden md:mx-auto md:w-full",
            !cfg.surface && "bg-popover",
            "mb-[env(safe-area-inset-bottom)]",
            cfg.className
          )}
          style={{
            maxWidth: WIDTHS[cfg.size] ?? WIDTHS.md,
            borderRadius: cfg.radius,
            ...(cfg.surface && { backgroundColor: cfg.surface }),
          }}
        >
          <motion.div data-slot="family-drawer" animate={{ height: bounds.height }}>
            <Drawer.Title className="sr-only">{cfg.title}</Drawer.Title>
            {cfg.showCloseButton && (
              <Drawer.Close asChild>
                <button
                  type="button"
                  aria-label={cfg.closeLabel}
                  data-vaul-no-drag=""
                  className="focus-visible:shadow-focus-ring-button absolute top-7 right-8 z-10 flex h-8 w-8 touch-manipulation items-center [-webkit-tap-highlight-color:transparent] after:absolute after:-inset-1.5 after:content-[''] justify-center rounded-full bg-secondary text-muted-foreground transition-transform focus:scale-95 active:scale-75"
                >
                  <CloseIcon />
                </button>
              </Drawer.Close>
            )}
            <AnimatePresence mode="popLayout">
              <motion.div
                key={view}
                transition={{ duration: opacityDuration, ease: [0.26, 0.08, 0.25, 1] }}
                initial={{ opacity: 0, scale: 0.96 }}
                exit={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                ref={elementRef}
                className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain px-6 pt-2.5 pb-12 antialiased [scrollbar-width:none]"
                style={{ fontFamily: "var(--font-open-runde)" }}
              >
                {content}
              </motion.div>
            </AnimatePresence>
          </motion.div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
