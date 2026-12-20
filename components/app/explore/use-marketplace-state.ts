"use client";

import * as React from "react";
import { toast } from "sonner";
import type {
  CustomTab,
  MarketplaceKind,
  MarketplaceMcpClient,
  MarketplaceSkillClient,
} from "./types";

export function useMarketplaceState(activeTab: CustomTab) {
  const [marketKind, setMarketKind] = React.useState<MarketplaceKind>("skills");
  const [marketQuery, setMarketQuery] = React.useState("");
  const [marketLoading, setMarketLoading] = React.useState(false);
  const [curatedSkills, setCuratedSkills] = React.useState<MarketplaceSkillClient[]>([]);
  const [trendingSkills, setTrendingSkills] = React.useState<MarketplaceSkillClient[]>([]);
  const [curatedMcps, setCuratedMcps] = React.useState<MarketplaceMcpClient[]>([]);
  const [trendingMcps, setTrendingMcps] = React.useState<MarketplaceMcpClient[]>([]);
  const [installingMarketId, setInstallingMarketId] = React.useState<string | null>(null);

  const loadMarketplace = React.useCallback(async (kind: MarketplaceKind, q: string) => {
    setMarketLoading(true);
    try {
      const params = new URLSearchParams({ kind });
      if (q.trim()) params.set("q", q.trim());
      const res = await fetch(`/api/customizations/marketplace?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      if (kind === "skills") {
        setCuratedSkills(Array.isArray(data.curated) ? data.curated : []);
        setTrendingSkills(Array.isArray(data.githubTrending) ? data.githubTrending : []);
      } else {
        setCuratedMcps(Array.isArray(data.curated) ? data.curated : []);
        setTrendingMcps(Array.isArray(data.githubTrending) ? data.githubTrending : []);
      }
    } catch {
      toast.error("Failed to load Marketplace");
    } finally {
      setMarketLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (activeTab !== "marketplace") return;
    const t = window.setTimeout(
      () => {
        void loadMarketplace(marketKind, marketQuery);
      },
      marketQuery.trim() ? 320 : 0
    );
    return () => window.clearTimeout(t);
  }, [activeTab, marketKind, marketQuery, loadMarketplace]);

  return {
    marketKind,
    setMarketKind,
    marketQuery,
    setMarketQuery,
    marketLoading,
    curatedSkills,
    trendingSkills,
    curatedMcps,
    trendingMcps,
    installingMarketId,
    setInstallingMarketId,
    loadMarketplace,
  };
}
