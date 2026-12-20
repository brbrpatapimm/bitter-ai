"use client";

import * as React from "react";
import { Loader2 } from "lucide-react";
import { ProviderCatalogView } from "./providers/provider-catalog-view";
import { ProviderDetailView } from "./providers/provider-detail-view";
import type { ProvidersSectionProps } from "./providers/types";
import { useProviderHubState } from "./providers/use-provider-hub-state";

export type {
  ProviderHubItem,
  ProviderHubModelItem,
  ProviderPublicEnvVar,
} from "./providers/types";

export function ProvidersSection({
  onOpenCustomProvider,
  onModelsUpdated,
}: ProvidersSectionProps) {
  const controller = useProviderHubState(onModelsUpdated);

  if (controller.loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        <span>Checking providers...</span>
      </div>
    );
  }

  if (controller.selectedProvider) {
    return (
      <ProviderDetailView
        provider={controller.selectedProvider}
        controller={controller}
      />
    );
  }

  return (
    <ProviderCatalogView
      providers={controller.providers}
      defaultProviderId={controller.defaultProviderId}
      search={controller.search}
      showMoreProviders={controller.showMoreProviders}
      onSearchChange={controller.setSearch}
      onToggleShowMore={() => controller.setShowMoreProviders((v) => !v)}
      onSetDefault={(id) => void controller.handleSetDefault(id)}
      onSelectProvider={controller.openProviderDetail}
      onOpenCustomProvider={onOpenCustomProvider}
    />
  );
}
