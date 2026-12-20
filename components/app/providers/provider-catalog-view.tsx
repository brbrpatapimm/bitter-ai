"use client";

import * as React from "react";
import { ChevronRight, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Card,
  CardDescription,
  CardRow,
  CardSectionHeading,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ProviderLogo } from "@/components/ui/provider-logos";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { partitionProviders } from "./provider-helpers";
import type { ProviderHubItem } from "./types";

interface ProviderCatalogRowProps {
  logoId: string;
  title: string;
  subtitle: string;
  onClick: () => void;
}

function ProviderCatalogRow({
  logoId,
  title,
  subtitle,
  onClick,
}: ProviderCatalogRowProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-secondary/60 focus-visible:bg-secondary/60"
    >
      <div className="flex min-w-0 items-center gap-3.5">
        <ProviderLogo id={logoId} size="md" />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">
            {title}
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {subtitle}
          </div>
        </div>
      </div>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

interface ProviderCatalogViewProps {
  providers: ProviderHubItem[];
  defaultProviderId: string;
  search: string;
  showMoreProviders: boolean;
  onSearchChange: (value: string) => void;
  onToggleShowMore: () => void;
  onSetDefault: (id: string) => void;
  onSelectProvider: (provider: ProviderHubItem) => void;
  onOpenCustomProvider: () => void;
}

export function ProviderCatalogView({
  providers,
  defaultProviderId,
  search,
  showMoreProviders,
  onSearchChange,
  onToggleShowMore,
  onSetDefault,
  onSelectProvider,
  onOpenCustomProvider,
}: ProviderCatalogViewProps) {
  const query = search.trim().toLowerCase();
  const { connectedList, otherFeatured, otherMore } = React.useMemo(
    () => partitionProviders(providers, query),
    [providers, query]
  );

  return (
    <div className="space-y-6">
      <Card>
        <CardRow className="flex-wrap sm:flex-nowrap">
          <div className="min-w-0 space-y-0.5">
            <CardTitle>Default provider</CardTitle>
            <CardDescription>New agents start with this provider.</CardDescription>
          </div>

          <Select value={defaultProviderId} onValueChange={onSetDefault}>
            <SelectTrigger className="w-full sm:w-[200px]">
              <SelectValue placeholder="Choose provider" />
            </SelectTrigger>
            <SelectContent align="end">
              {providers.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  <span className="inline-flex items-center gap-2">
                    <ProviderLogo id={p.id} size="sm" />
                    <span>{p.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardRow>
      </Card>

      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <CardSectionHeading>Connected</CardSectionHeading>
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search providers"
              aria-label="Search providers"
              className="pl-9 pr-10 text-xs"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => onSearchChange("")}
                className="absolute right-0 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        <Card className="divide-y divide-border overflow-hidden">
          {connectedList.length === 0 ? (
            <div className="px-4 py-4 text-xs text-muted-foreground">
              No providers connected yet. Choose one below to sign in or add an API key.
            </div>
          ) : (
            connectedList.map((p) => (
              <ProviderCatalogRow
                key={p.id}
                logoId={p.id}
                title={p.name}
                subtitle={p.statusLabel}
                onClick={() => onSelectProvider(p)}
              />
            ))
          )}
        </Card>
      </section>

      <section className="space-y-2.5">
        <CardSectionHeading>Other providers</CardSectionHeading>

        <Card className="divide-y divide-border overflow-hidden">
          {otherFeatured.map((p) => (
            <ProviderCatalogRow
              key={p.id}
              logoId={p.id}
              title={p.name}
              subtitle={p.statusLabel}
              onClick={() => onSelectProvider(p)}
            />
          ))}

          {otherMore.length > 0 && !query && (
            <button
              type="button"
              onClick={onToggleShowMore}
              className="flex min-h-12 w-full items-center justify-between px-4 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
            >
              <span>
                {showMoreProviders
                  ? "Hide additional providers"
                  : `Show ${otherMore.length} more providers (Groq, NVIDIA, Z.AI, Sakelar, MiniMax...)`}
              </span>
              <ChevronRight
                className={cn(
                  "size-4 transition-transform duration-150",
                  showMoreProviders && "rotate-90"
                )}
              />
            </button>
          )}

          {(showMoreProviders || Boolean(query)) &&
            otherMore.map((p) => (
              <ProviderCatalogRow
                key={p.id}
                logoId={p.id}
                title={p.name}
                subtitle={p.statusLabel}
                onClick={() => onSelectProvider(p)}
              />
            ))}

          <ProviderCatalogRow
            logoId="custom"
            title="Custom provider"
            subtitle="Your own model endpoint"
            onClick={onOpenCustomProvider}
          />
        </Card>
      </section>
    </div>
  );
}
