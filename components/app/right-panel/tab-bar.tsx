"use client";

import * as React from "react";
import { ChevronLeft, X } from "lucide-react";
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
    <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/35 bg-background px-4">
      {isOverview ? (
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-medium tracking-[-0.01em] text-foreground">
            Overview
          </span>
          {runningSubagentsCount > 0 && (
            <span
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500"
              title={`${runningSubagentsCount} sub-agent(s) running`}
            />
          )}
        </div>
      ) : (
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 -ml-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
          >
            <ChevronLeft className="size-3.5 shrink-0" />
            <span>{detailTitle ? viewLabel : "Overview"}</span>
          </button>
          <span className="text-xs text-muted-foreground/45 select-none">/</span>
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
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground active:bg-secondary/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border/80"
        >
          <X className="size-3.5" />
        </button>
      )}
    </header>
  );
}
