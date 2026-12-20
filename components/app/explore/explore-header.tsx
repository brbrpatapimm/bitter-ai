"use client";

import * as React from "react";
import { motion } from "motion/react";
import {
  Code2,
  FolderGit2,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { TablerBlocksIcon } from "@/components/ui/tabler-icons";
import { press, springs } from "@/lib/motion";
import type { CustomTab } from "./types";
import { SKILL_SECONDARY_BUTTON_CLASS } from "./utils";

interface ExploreHeaderProps {
  workspaceName: string;
  activeTab: CustomTab;
  enabledSkillsCount: number;
  enabledMcpCount: number;
  isRefreshing: boolean;
  onTabChange: (tab: CustomTab) => void;
  onRefresh: () => void;
}

export function ExploreHeader({
  workspaceName,
  activeTab,
  enabledSkillsCount,
  enabledMcpCount,
  isRefreshing,
  onTabChange,
  onRefresh,
}: ExploreHeaderProps) {
  const tabs = [
    { id: "skills", label: "Skills", count: enabledSkillsCount, icon: Sparkles },
    { id: "mcp", label: "MCP", count: enabledMcpCount, icon: Plug },
    { id: "marketplace", label: "Marketplace", count: null, icon: Store },
  ] as const;

  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex items-center gap-3">
        <div className="flex size-8 items-center justify-center rounded-lg border border-border bg-card">
          <TablerBlocksIcon className="size-4 text-foreground" />
        </div>
        <div>
          <h1 className="text-[18px] font-medium tracking-[-0.01em] text-foreground">
            Extensions
          </h1>
          <p className="text-xs text-muted-foreground">
            Skills, MCP servers &amp; Marketplace · {workspaceName}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            const Icon = tab.icon;
            return (
              <motion.button
                key={tab.id}
                type="button"
                {...press}
                onClick={() => onTabChange(tab.id)}
                className={cn(
                  "relative inline-flex items-center gap-1.5 rounded-md px-3 py-1 transition-colors duration-150",
                  active
                    ? "font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {active && (
                  <motion.span
                    layoutId="custom-tab-pill"
                    transition={springs.snappy}
                    className="surface-active absolute inset-0 rounded-md"
                  />
                )}
                <Icon className="relative z-10 size-3.5 stroke-[1.5]" />
                <span className="relative z-10">{tab.label}</span>
                {tab.count !== null && (
                  <span className="relative z-10 font-mono text-[11px] tabular-nums text-muted-foreground">
                    {tab.count}
                  </span>
                )}
              </motion.button>
            );
          })}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh"
          title="Refresh"
          onClick={onRefresh}
        >
          <RefreshCw className={cn("size-3.5", isRefreshing && "animate-spin")} />
        </Button>
      </div>
    </div>
  );
}

interface ExploreSearchToolbarProps {
  activeTab: "skills" | "mcp";
  query: string;
  hasServers: boolean;
  testingAll: boolean;
  onQueryChange: (q: string) => void;
  onOpenMarketplace: (kind: "skills" | "mcp") => void;
  onOpenGithubDialog: () => void;
  onOpenCreateSkill: () => void;
  onOpenAddMcp: () => void;
  onOpenJsonDialog: () => void;
  onTestAllMcp: () => void;
}

export function ExploreSearchToolbar({
  activeTab,
  query,
  hasServers,
  testingAll,
  onQueryChange,
  onOpenMarketplace,
  onOpenGithubDialog,
  onOpenCreateSkill,
  onOpenAddMcp,
  onOpenJsonDialog,
  onTestAllMcp,
}: ExploreSearchToolbarProps) {
  return (
    <div className="mt-5 flex flex-wrap items-center gap-2.5">
      <div className="flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 transition-colors focus-within:border-foreground/28">
        <Search className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
        <input
          data-bare-focus="true"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={
            activeTab === "skills" ? "Search skills..." : "Search MCP servers..."
          }
          className="h-full w-full bg-transparent text-xs text-foreground placeholder:text-foreground/60"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => onQueryChange("")}
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded text-foreground/75 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {activeTab === "skills" ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenMarketplace("skills")}
            className={SKILL_SECONDARY_BUTTON_CLASS}
          >
            <Store className="size-3.5" />
            <span>Marketplace</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onOpenGithubDialog}
            className={SKILL_SECONDARY_BUTTON_CLASS}
          >
            <FolderGit2 className="size-3.5" />
            <span>Install GitHub URL</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onOpenCreateSkill}
            className={SKILL_SECONDARY_BUTTON_CLASS}
          >
            <Plus className="size-3.5" />
            <span>New Skill</span>
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            onClick={onOpenAddMcp}
            className="h-9 gap-1.5 rounded-lg px-3 text-xs"
          >
            <Plus className="size-3.5" />
            <span>Add MCP</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenMarketplace("mcp")}
            className="h-9 gap-1.5 rounded-lg px-3 text-xs"
          >
            <Store className="size-3.5" />
            <span>Marketplace</span>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onOpenJsonDialog}
            className="h-9 gap-1.5 rounded-lg px-3 text-xs"
          >
            <Code2 className="size-3.5" />
            <span>JSON</span>
          </Button>
          {hasServers && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={testingAll}
              onClick={onTestAllMcp}
              className="h-9 gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground hover:text-foreground"
            >
              {testingAll ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              <span>Test all</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
