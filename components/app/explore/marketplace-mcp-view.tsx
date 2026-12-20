"use client";

import * as React from "react";
import { Check, ExternalLink, Loader2, Plus, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import type { MarketplaceMcpClient, McpServerClient } from "./types";
import { formatStars } from "./utils";

interface MarketplaceMcpViewProps {
  curatedMcps: MarketplaceMcpClient[];
  trendingMcps: MarketplaceMcpClient[];
  servers: McpServerClient[];
  marketLoading: boolean;
  onConfigureMcp: (item: MarketplaceMcpClient) => void;
}

function CuratedMcpCard({
  preset,
  alreadyAdded,
  onConnect,
}: {
  preset: MarketplaceMcpClient;
  alreadyAdded: boolean;
  onConnect: () => void;
}) {
  return (
    <div className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover">
      <div className="flex items-start gap-2.5">
        <BrandAvatar src={preset.avatarUrl} name={preset.name} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">
              {preset.name}
            </span>
            <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px]">
              {preset.category}
            </Badge>
          </div>
          <p className="mt-1 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
            {preset.description}
          </p>
          {preset.requiresSetupNote && (
            <p className="mt-1 font-mono text-[10px] text-muted-foreground">
              {preset.requiresSetupNote}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
        <span className="font-mono text-[10px] uppercase text-muted-foreground">
          {preset.transport}
        </span>
        <Button
          type="button"
          size="xs"
          variant={alreadyAdded ? "secondary" : "default"}
          onClick={onConnect}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          {alreadyAdded ? (
            <>
              <Check className="size-3" />
              <span>Connected</span>
            </>
          ) : (
            <>
              <Plus className="size-3" />
              <span>Connect</span>
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

function TrendingMcpCard({
  item,
  onConfigure,
}: {
  item: MarketplaceMcpClient;
  onConfigure: () => void;
}) {
  return (
    <div className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:border-control-border-hover">
      <div className="flex items-start gap-2.5">
        <BrandAvatar src={item.avatarUrl} name={item.owner} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px] font-medium text-foreground">
              {item.name}
            </span>
            {item.stars ? (
              <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] text-muted-foreground">
                <Star className="size-3" />
                {formatStars(item.stars)}
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
            {item.owner}/{item.name}
          </p>
          <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
            {item.description}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
        {item.repoUrl ? (
          <a
            href={item.repoUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <ExternalLink className="size-3" />
            <span>View repo</span>
          </a>
        ) : (
          <span />
        )}
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={onConfigure}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <Plus className="size-3" />
          <span>Configure</span>
        </Button>
      </div>
    </div>
  );
}

export function MarketplaceMcpView({
  curatedMcps,
  trendingMcps,
  servers,
  marketLoading,
  onConfigureMcp,
}: MarketplaceMcpViewProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            Featured DevTools MCP Servers ({curatedMcps.length})
          </h2>
          <span className="text-[11px] text-muted-foreground">
            Standard MCP servers ready to connect in 1 click
          </span>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          {curatedMcps.map((preset) => (
            <CuratedMcpCard
              key={preset.id}
              preset={preset}
              alreadyAdded={servers.some((s) => s.id === preset.id)}
              onConnect={() => onConfigureMcp(preset)}
            />
          ))}
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            Trending MCP Servers on GitHub
          </h2>
          {marketLoading && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              Searching GitHub...
            </span>
          )}
        </div>

        {!marketLoading && trendingMcps.length === 0 ? (
          <div className="rounded-xl border border-border bg-card px-4 py-6 text-center text-xs text-muted-foreground">
            No trending GitHub MCP servers matched your search right now.
          </div>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {trendingMcps.map((item) => (
              <TrendingMcpCard
                key={`${item.owner}-${item.id}`}
                item={item}
                onConfigure={() => onConfigureMcp(item)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
