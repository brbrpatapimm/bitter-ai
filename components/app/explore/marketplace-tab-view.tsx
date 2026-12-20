"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Plug, Search, Sparkles, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { springs } from "@/lib/motion";
import type {
  MarketplaceKind,
  MarketplaceMcpClient,
  MarketplaceSkillClient,
  McpServerClient,
} from "./types";
import { MarketplaceSkillsView } from "./marketplace-skills-view";
import { MarketplaceMcpView } from "./marketplace-mcp-view";

interface MarketplaceTabViewProps {
  marketKind: MarketplaceKind;
  marketQuery: string;
  marketLoading: boolean;
  curatedSkills: MarketplaceSkillClient[];
  trendingSkills: MarketplaceSkillClient[];
  curatedMcps: MarketplaceMcpClient[];
  trendingMcps: MarketplaceMcpClient[];
  servers: McpServerClient[];
  installingMarketId: string | null;
  isSkillInstalled: (item: MarketplaceSkillClient) => boolean;
  onMarketKindChange: (kind: MarketplaceKind) => void;
  onMarketQueryChange: (query: string) => void;
  onInstallSkill: (installUrl: string, itemId: string) => void;
  onConfigureMcp: (item: MarketplaceMcpClient) => void;
}

const MARKET_KINDS = [
  { id: "skills", label: "Skills", icon: Sparkles },
  { id: "mcp", label: "MCP Servers", icon: Plug },
] as const;

export function MarketplaceTabView({
  marketKind,
  marketQuery,
  marketLoading,
  curatedSkills,
  trendingSkills,
  curatedMcps,
  trendingMcps,
  servers,
  installingMarketId,
  isSkillInstalled,
  onMarketKindChange,
  onMarketQueryChange,
  onInstallSkill,
  onConfigureMcp,
}: MarketplaceTabViewProps) {
  return (
    <motion.div
      key="tab-marketplace"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={springs.smooth}
      className="mt-5 space-y-5"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex rounded-lg border border-border bg-card p-0.5 text-xs">
          {MARKET_KINDS.map((k) => {
            const active = marketKind === k.id;
            const Icon = k.icon;
            return (
              <button
                key={k.id}
                type="button"
                onClick={() => onMarketKindChange(k.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors",
                  active
                    ? "bg-secondary font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Icon className="size-3.5" />
                <span>{k.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-lg border border-border bg-card px-3 transition-colors focus-within:border-foreground/28">
          <Search className="size-4 shrink-0 stroke-[1.5] text-muted-foreground" />
          <input
            data-bare-focus="true"
            value={marketQuery}
            onChange={(e) => onMarketQueryChange(e.target.value)}
            placeholder={
              marketKind === "skills"
                ? "Search DevTools skills or trending GitHub SKILL.md repos..."
                : "Search DevTools MCP servers or trending GitHub MCP repos..."
            }
            className="h-full w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground"
          />
          {marketQuery && (
            <button
              type="button"
              onClick={() => onMarketQueryChange("")}
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      {marketKind === "skills" ? (
        <MarketplaceSkillsView
          curatedSkills={curatedSkills}
          trendingSkills={trendingSkills}
          marketLoading={marketLoading}
          installingMarketId={installingMarketId}
          isSkillInstalled={isSkillInstalled}
          onInstallSkill={onInstallSkill}
        />
      ) : (
        <MarketplaceMcpView
          curatedMcps={curatedMcps}
          trendingMcps={trendingMcps}
          servers={servers}
          marketLoading={marketLoading}
          onConfigureMcp={onConfigureMcp}
        />
      )}
    </motion.div>
  );
}
