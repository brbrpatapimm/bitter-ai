"use client";

import * as React from "react";
import { ChevronLeft, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { RightTab } from "./types";

export const RIGHT_PANEL_VIEWS: ReadonlyArray<{
  id: Exclude<RightTab, "overview">;
  label: string;
}> = [
  { id: "diff", label: "Review" },
  { id: "files", label: "Files" },
  { id: "terminal", label: "Terminal" },
  { id: "docs", label: "Docs" },
  { id: "scratchpad", label: "Docs" },
  { id: "preview", label: "Preview" },
];

function getViewLabel(tab: RightTab): string {
  if (tab === "overview") return "Overview";
  return RIGHT_PANEL_VIEWS.find((view) => view.id === tab)?.label ?? "Overview";
}

export function RightPanelHeader({
  activeTab,
  runningSubagentsCount,
  detailTitle,
  onBack,
  onClose,
}: {
  activeTab: RightTab;
  runningSubagentsCount: number;
  detailTitle?: string | null;
  onBack: () => void;
  onClose?: () => void;
}) {
  const isOverview = activeTab === "overview";
  const viewLabel = getViewLabel(activeTab);

  return (
    <header
      className={cn(
        "relative z-10 flex shrink-0 items-center justify-between gap-2 px-3.5",
        isOverview
          ? "pt-3 pb-2"
          : "h-11 border-b border-foreground/[0.06]"
      )}
    >
      {isOverview ? (
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[12px] font-medium tracking-[-0.01em] text-foreground/75">
            Overview
          </span>
          {runningSubagentsCount > 0 && (
            <span
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400/80"
              title={`${runningSubagentsCount} sub-agent(s) running`}
            />
          )}
        </div>
      ) : (
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-7 items-center gap-1 rounded-lg px-1.5 -ml-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground active:bg-foreground/[0.09] focus-visible:outline-none"
          >
            <ChevronLeft className="size-3.5 shrink-0" />
            <span>{detailTitle ? viewLabel : "Overview"}</span>
          </button>
          <span className="text-xs text-muted-foreground/40 select-none">/</span>
          <span
            className={
              detailTitle
                ? "truncate font-mono text-xs font-medium text-foreground"
                : "truncate text-xs font-medium text-foreground"
            }
          >
            {detailTitle || viewLabel}
          </span>
        </div>
      )}

      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          title="Hide panel"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground/80 transition-colors hover:bg-foreground/[0.07] hover:text-foreground/90 active:bg-foreground/[0.1] focus-visible:outline-none"
        >
          <X className="size-3.5" />
        </button>
      )}
    </header>
  );
}
