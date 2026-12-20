import "server-only";

export type BuiltinCloudProviderId =
  | "9router"
  | "ollama"
  | "lmstudio"
  | "openrouter"
  | "groq"
  | "gemini"
  | "nvidia"
  | "mistral"
  | "cloudflare"
  | "deepseek"
  | "zai"
  | "mimo"
  | "minimax"
  | "cerebras";

export type CustomCloudProviderId = `custom-${string}`;
export type CloudProviderId = BuiltinCloudProviderId | CustomCloudProviderId;
export type CustomProviderProtocol = "openai" | "anthropic";
export type ProviderCategory = "local" | "free" | "paid" | "custom";

export interface CloudProviderMeta {
  id: BuiltinCloudProviderId;
  name: string;
  defaultBaseUrl: string;
  curatedModels: string[];
  description: string;
  category: Exclude<ProviderCategory, "custom">;
  tag: "Local" | "Free" | "Paid";
  requiresKey: boolean;
  requiresAccountId?: boolean;
  defaultConcurrency: number;
  dataPolicyUrl?: string;
  docsUrl?: string;
}

export interface StoredCloudProviderEntry {
  id: CloudProviderId;
  enabled: boolean;
  apiKey: string;
  baseUrl?: string;
  accountId?: string;
  name?: string;
  protocol?: CustomProviderProtocol;
  manualModels?: string[];
  selectedModels?: string[];
  lastFetchedModels?: string[];
  includeInAutoPool?: boolean;
  maxConcurrency?: number;
  customHeaders?: Record<string, string>;
}

export interface StoredCloudProvidersStore {
  entries: StoredCloudProviderEntry[];
  autoOrder: string[];
}

export interface MergedCloudProviderConfig {
  id: CloudProviderId;
  name: string;
  description: string;
  category: ProviderCategory;
  tag: "Local" | "Free" | "Paid" | "Custom";
  requiresKey: boolean;
  requiresAccountId: boolean;
  dataPolicyUrl?: string;
  docsUrl?: string;
  defaultBaseUrl: string;
  baseUrl: string;
  accountId?: string;
  enabled: boolean;
  connected: boolean;
  apiKey: string;
  curatedModels: string[];
  selectedModels: string[];
  lastFetchedModels: string[];
  isCustom: boolean;
  protocol: CustomProviderProtocol;
  manualModels: string[];
  includeInAutoPool: boolean;
  maxConcurrency: number;
  autoOrderIndex: number;
  customHeaders?: Record<string, string>;
}

export interface CloudProviderPublicStatus {
  id: CloudProviderId;
  name: string;
  description: string;
  category: ProviderCategory;
  tag: "Local" | "Free" | "Paid" | "Custom";
  requiresKey: boolean;
  requiresAccountId: boolean;
  dataPolicyUrl?: string;
  docsUrl?: string;
  defaultBaseUrl: string;
  baseUrl: string;
  accountId?: string;
  enabled: boolean;
  connected: boolean;
  hasKey: boolean;
  keyPreview: string;
  curatedModelsCount: number;
  modelsCount: number;
  selectedModels: string[];
  availableModels: string[];
  isCustom: boolean;
  protocol: CustomProviderProtocol;
  manualModels: string[];
  includeInAutoPool: boolean;
  maxConcurrency: number;
  autoOrderIndex: number;
  rateLimited: boolean;
  customHeaders?: Record<string, string>;
}

export interface RawPoolModel {
  id?: string;
  name?: string;
  context_window?: number | null;
  context_length?: number | null;
  supported_parameters?: string[];
}
