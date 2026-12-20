"use client";

import * as React from "react";
import { motion } from "motion/react";
import { X } from "lucide-react";
import { springs } from "@/lib/motion";
import { cn } from "@/lib/utils";
import type { UiReferenceShowcaseItem } from "@/lib/types";
import type { RightTab } from "./types";

export interface RightPanelTabItem {
  id: RightTab;
  label: string;
  count?: number;
  live?: boolean;
}

export function buildRightPanelTabs(params: {
  activeTab: RightTab;
  runningSubagentsCount: number;
  overviewModifiedCount: number;
  pendingCount: number;
  activeUiReference: UiReferenceShowcaseItem | null;
  allUiReferences: UiReferenceShowcaseItem[];
}): RightPanelTabItem[] {
  const {
    activeTab,
    runningSubagentsCount,
    overviewModifiedCount,
    pendingCount,
    activeUiReference,
    allUiReferences,
  } = params;
  const showPreviewTab =
    activeTab === "preview" || Boolean(activeUiReference) || allUiReferences.length > 0;
  const previewCount =
    activeUiReference?.options.length || allUiReferences[0]?.options.length || undefined;

  return [
    {
      id: "overview",
      label: "Overview",
      count: runningSubagentsCount || overviewModifiedCount || undefined,
      live: runningSubagentsCount > 0,
    },
    ...(showPreviewTab ? [{ id: "preview" as RightTab, label: "Preview", count: previewCount }] : []),
    { id: "files", label: "Files" },
    { id: "diff", label: "Diff", count: pendingCount || undefined },
    { id: "terminal", label: "Terminal" },
    { id: "scratchpad", label: "Notes" },
  ];
}

export function RightPanelTabBar({
  tabs,
  activeTab,
  runningSubagentsCount,
  onTabChange,
  onClose,
}: {
  tabs: RightPanelTabItem[];
  activeTab: RightTab;
  runningSubagentsCount: number;
  onTabChange: (tab: RightTab) => void;
  onClose?: () => void;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={cn(
                "relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs transition-colors duration-150 select-none",
                isActive ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"
              )}
            >
              {isActive && (
                <motion.span
                  layoutId="right-panel-tab-pill"
                  transition={springs.snappy}
                  className="absolute inset-0 rounded-md bg-secondary/90"
                />
              )}
              <span className="relative z-10">{tab.label}</span>
              {tab.live && (
                <span
                  className="relative z-10 size-1.5 animate-pulse rounded-full bg-foreground"
                  title={`${runningSubagentsCount} sub-agent(s) running`}
                />
              )}
              {tab.count !== undefined && tab.count > 0 && (
                <span className="relative z-10 rounded-full bg-background/80 px-1.5 py-px font-mono text-[10px] leading-tight tabular-nums text-foreground/80">
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          title="Hide panel"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
