import "server-only";

export type {
  BuiltinCloudProviderId,
  CustomCloudProviderId,
  CloudProviderId,
  CustomProviderProtocol,
  ProviderCategory,
  CloudProviderMeta,
  StoredCloudProviderEntry,
  MergedCloudProviderConfig,
  CloudProviderPublicStatus,
} from "./cloud-providers/types";

export { CLOUD_PROVIDER_CATALOG } from "./cloud-providers/catalog";

export {
  isCustomProviderId,
  buildCustomProviderId,
  normalizeCustomBaseUrl,
  resolveAnthropicApiUrl,
  isLocalhostUrl,
  validateGatewayBaseUrl,
  buildCloudflareBaseUrl,
  formatNamespacedModelId,
  parseNamespacedModelId,
} from "./cloud-providers/url-utils";

export {
  getAutoProviderOrder,
  listCloudProviderConfigs,
  getKnownProviderSecrets,
  listCloudProviderPublicStatus,
} from "./cloud-providers/store";

export {
  savePresetProviderConfig,
  saveCloudProviderConfig,
  saveCustomCloudProviderConfig,
  updateProviderSettingsConfig,
  saveAutoProviderOrder,
  removeCloudProviderConfig,
} from "./cloud-providers/mutations";

export {
  detectLocal9Router,
  fetchPresetModels,
  testCustomProviderConnection,
  refreshStoredProviderModels,
} from "./cloud-providers/discovery";

export { fetchCloudPoolModels } from "./cloud-providers/pool-models";
