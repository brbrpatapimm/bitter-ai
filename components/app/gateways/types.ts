export interface GatewayProviderItem {
  id: string;
  name: string;
  description: string;
  category?: "local" | "free" | "paid" | "custom";
  tag?: "Local" | "Free" | "Paid" | "Custom";
  requiresKey?: boolean;
  requiresAccountId?: boolean;
  dataPolicyUrl?: string;
  docsUrl?: string;
  defaultBaseUrl?: string;
  baseUrl: string;
  accountId?: string;
  enabled: boolean;
  connected?: boolean;
  hasKey: boolean;
  keyPreview: string;
  curatedModelsCount: number;
  modelsCount?: number;
  selectedModels?: string[];
  availableModels?: string[];
  isCustom?: boolean;
  protocol?: "openai" | "anthropic";
  manualModels?: string[];
  includeInAutoPool?: boolean;
  maxConcurrency?: number;
  autoOrderIndex?: number;
  rateLimited?: boolean;
  customHeaders?: Record<string, string>;
}

export interface GatewayInfoPayload {
  mode: "custom" | "embedded" | "env";
  baseUrl: string;
  dashboardUrl: string;
  connected: boolean;
  readyModelsCount: number;
  hasCustomOverride: boolean;
  autoOrder?: string[];
  cloudProviders?: GatewayProviderItem[];
}

export interface PresetCardMeta {
  id: string;
  name: string;
  tag: "Local" | "Free";
  group: "local" | "free";
  defaultBaseUrl: string;
  requiresKey: boolean;
  requiresAccountId?: boolean;
  dataPolicyUrl?: string;
  docsUrl?: string;
}

export const PRESET_CARDS: readonly PresetCardMeta[] = [
  {
    id: "9router",
    name: "9Router",
    tag: "Local",
    group: "local",
    defaultBaseUrl: "http://localhost:20128/v1",
    requiresKey: false,
    docsUrl: "https://github.com/decolua/9router",
  },
  {
    id: "ollama",
    name: "Ollama / LM Studio",
    tag: "Local",
    group: "local",
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresKey: false,
    docsUrl: "https://ollama.com",
  },
  {
    id: "openrouter",
    name: "OpenRouter Free",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresKey: true,
    dataPolicyUrl: "https://openrouter.ai/privacy",
  },
  {
    id: "groq",
    name: "Groq",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresKey: true,
    dataPolicyUrl: "https://www.groq.com/privacy-policy",
  },
  {
    id: "gemini",
    name: "Google AI Studio",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    requiresKey: true,
    dataPolicyUrl: "https://ai.google.dev/gemini-api/docs/privacy",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
    requiresKey: true,
    dataPolicyUrl: "https://www.nvidia.com/en-us/about-nvidia/privacy-policy/",
  },
  {
    id: "mistral",
    name: "Mistral",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    requiresKey: true,
    dataPolicyUrl: "https://mistral.ai/privacy/",
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    tag: "Free",
    group: "free",
    defaultBaseUrl: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1",
    requiresKey: true,
    requiresAccountId: true,
    dataPolicyUrl: "https://developers.cloudflare.com/workers-ai/platform/data-usage/",
  },
];

export function parseHeadersText(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k && v) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function serializeHeadersText(headers?: Record<string, string>): string {
  if (!headers) return "";
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}
