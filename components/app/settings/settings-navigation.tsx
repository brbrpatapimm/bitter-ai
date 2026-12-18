"use client";

import * as React from "react";
import { ChevronLeft, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import type { CanonicalSettingsTab, SettingsNavItem } from "./settings-types";

interface SettingsNavigationProps {
  activeTab: CanonicalSettingsTab;
  filteredNav: SettingsNavItem[];
  sidebarSearch: string;
  onSearchChange: (value: string) => void;
  onSelectTab: (tab: CanonicalSettingsTab) => void;
  onClose: () => void;
}

export function SettingsNavigation({
  activeTab,
  filteredNav,
  sidebarSearch,
  onSearchChange,
  onSelectTab,
  onClose,
}: SettingsNavigationProps) {
  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-border bg-sidebar px-3 py-3 select-none md:w-[236px] md:border-r md:border-b-0 md:py-4">
      <div className="flex items-center justify-between gap-2 px-1">
        <h1 className="text-[18px] font-semibold tracking-tight text-foreground">
          Settings
        </h1>
        <button
          type="button"
          onClick={onClose}
          aria-label="Back to workspace"
          title="Back"
          className="flex size-11 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronLeft className="size-4" />
        </button>
      </div>

      {/* Sidebar Search */}
      <div className="relative mt-2.5">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={sidebarSearch}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Search settings..."
          aria-label="Search settings"
          className="pl-9 pr-10 text-xs"
        />
        {sidebarSearch && (
          <button
            type="button"
            onClick={() => onSearchChange("")}
            aria-label="Clear search"
            className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {/* Categories */}
      <nav
        aria-label="Settings sections"
        className="no-scrollbar mt-3 flex flex-row gap-1 overflow-x-auto pb-1 md:flex-1 md:flex-col md:space-y-0.5 md:overflow-x-visible md:overflow-y-auto md:pb-0"
      >
        {filteredNav.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={cn(
                "flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none md:w-full",
                isActive
                  ? "bg-secondary font-medium text-foreground"
                  : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
              )}
            >
              <Icon className="size-4 shrink-0" />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
        {filteredNav.length === 0 && (
          <div className="px-3 py-3 text-xs text-muted-foreground">
            No matches
          </div>
        )}
      </nav>
    </aside>
  );
}
