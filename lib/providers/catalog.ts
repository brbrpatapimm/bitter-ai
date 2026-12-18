import type { CloudProviderId } from "@/lib/cloud-providers";
import { FEATURED_PROVIDERS_CATALOG } from "./catalog-featured";
import { MORE_PROVIDERS_CATALOG } from "./catalog-more";
import type { ProviderHubCatalogEntry } from "./types";

export const PROVIDERS_HUB_CATALOG: readonly ProviderHubCatalogEntry[] = [
  ...FEATURED_PROVIDERS_CATALOG,
  ...MORE_PROVIDERS_CATALOG,
];

export const HUB_BY_ID = new Map(PROVIDERS_HUB_CATALOG.map((p) => [p.id, p]));

export function getProviderGatewayId(entry: ProviderHubCatalogEntry): CloudProviderId {
  if (entry.builtinCloudId) return entry.builtinCloudId;
  return `custom-hub-${entry.id}` as CloudProviderId;
}
