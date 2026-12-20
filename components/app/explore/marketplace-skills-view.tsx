"use client";

import * as React from "react";
import { Check, Download, ExternalLink, Loader2, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { BrandAvatar } from "@/components/ui/tabler-icons";
import type { MarketplaceSkillClient } from "./types";
import { formatStars } from "./utils";

interface MarketplaceSkillsViewProps {
  curatedSkills: MarketplaceSkillClient[];
  trendingSkills: MarketplaceSkillClient[];
  marketLoading: boolean;
  installingMarketId: string | null;
  isSkillInstalled: (item: MarketplaceSkillClient) => boolean;
  onInstallSkill: (installUrl: string, itemId: string) => void;
}

function CuratedSkillCard({
  item,
  installed,
  isInstalling,
  onInstall,
}: {
  item: MarketplaceSkillClient;
  installed: boolean;
  isInstalling: boolean;
  onInstall: () => void;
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
            <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px]">
              {item.category}
            </Badge>
          </div>
          <p className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">{item.repo}</p>
          <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
            {item.description}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
        <a
          href={item.repoUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <ExternalLink className="size-3" />
          <span>GitHub</span>
        </a>
        <Button
          type="button"
          size="xs"
          variant={installed ? "secondary" : "default"}
          disabled={isInstalling}
          onClick={onInstall}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          {isInstalling ? (
            <Loader2 className="size-3 animate-spin" />
          ) : installed ? (
            <Check className="size-3" />
          ) : (
            <Download className="size-3" />
          )}
          <span>{installed ? "Reinstall" : "Install"}</span>
        </Button>
      </div>
    </div>
  );
}

function TrendingSkillCard({
  item,
  isInstalling,
  onInstall,
}: {
  item: MarketplaceSkillClient;
  isInstalling: boolean;
  onInstall: () => void;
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
            {item.repo}
          </p>
          <p className="mt-1.5 line-clamp-2 text-[11.5px] leading-relaxed text-text-secondary">
            {item.description}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2.5">
        <a
          href={item.repoUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <ExternalLink className="size-3" />
          <span>View repo</span>
        </a>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={isInstalling}
          onClick={onInstall}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          {isInstalling ? (
            <Loader2 className="size-3 animate-spin" />
          ) : (
            <Download className="size-3" />
          )}
          <span>Install</span>
        </Button>
      </div>
    </div>
  );
}

export function MarketplaceSkillsView({
  curatedSkills,
  trendingSkills,
  marketLoading,
  installingMarketId,
  isSkillInstalled,
  onInstallSkill,
}: MarketplaceSkillsViewProps) {
  return (
    <div className="space-y-6">
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            Featured DevTools Skills ({curatedSkills.length})
          </h2>
          <span className="text-[11px] text-muted-foreground">
            Verified 1-click install from official GitHub repositories
          </span>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          {curatedSkills.map((item) => (
            <CuratedSkillCard
              key={item.id}
              item={item}
              installed={isSkillInstalled(item)}
              isInstalling={installingMarketId === item.id}
              onInstall={() => onInstallSkill(item.installUrl, item.id)}
            />
          ))}
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-muted-foreground">
            Trending Skills on GitHub
          </h2>
          {marketLoading && (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Loader2 className="size-3 animate-spin" />
              Searching GitHub...
            </span>
          )}
        </div>

        {!marketLoading && trendingSkills.length === 0 ? (
          <div className="rounded-xl border border-border bg-card px-4 py-6 text-center text-xs text-muted-foreground">
            No GitHub trending skills matched your search right now.
          </div>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {trendingSkills.map((item) => (
              <TrendingSkillCard
                key={item.id}
                item={item}
                isInstalling={installingMarketId === item.id}
                onInstall={() => onInstallSkill(item.installUrl, item.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
