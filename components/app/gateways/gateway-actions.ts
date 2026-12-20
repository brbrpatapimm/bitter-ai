import {
  PRESET_CARDS,
  parseHeadersText,
  serializeHeadersText,
  type GatewayInfoPayload,
  type GatewayProviderItem,
} from "./types";

export type GatewayActionResponse = GatewayInfoPayload & {
  ok?: boolean;
  models?: string[];
  message?: string;
  reachable?: boolean;
  requiresKey?: boolean;
  refreshed?: { ok: boolean; count: number; message: string };
  error?: string;
};

export async function postGatewayAction(payload: Record<string, unknown>) {
  const res = await fetch("/api/gateway", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as GatewayActionResponse;
  return { ok: res.ok, data };
}

export function tierRank(p: GatewayProviderItem): number {
  if (p.category === "local" || p.tag === "Local") return 0;
  if (p.category === "free" || p.tag === "Free") return 1;
  if (p.category === "custom" || p.isCustom) return 2;
  return 3;
}

export function sortConnectedProviders(providers: GatewayProviderItem[]): GatewayProviderItem[] {
  return [...providers.filter((p) => p.connected)].sort((a, b) => {
    const tDiff = tierRank(a) - tierRank(b);
    if (tDiff !== 0) return tDiff;
    const oA = a.autoOrderIndex ?? 999;
    const oB = b.autoOrderIndex ?? 999;
    return oA !== oB ? oA - oB : a.name.localeCompare(b.name);
  });
}

export interface GatewayFormDraftValues {
  editingCustomId: string | null;
  name: string;
  url: string;
  accountId: string;
  protocol: "openai" | "anthropic";
  autoMode: boolean;
  concurrency: number;
  headers: string;
  showAdvanced: boolean;
  fetchedModels: string[];
  selectedModels: string[];
}

function resolvePresetDefaultUrl(
  presetId: string,
  cardDefault: string | undefined,
  existing: GatewayProviderItem | undefined
): string {
  if (existing?.baseUrl) return existing.baseUrl;
  if (presetId === "cloudflare") return "";
  return cardDefault || existing?.defaultBaseUrl || "";
}

function resolvePresetMetaFields(
  presetId: string,
  existing: GatewayProviderItem | undefined
) {
  const cardMeta = PRESET_CARDS.find((c) => c.id === presetId);
  const category = existing?.category;
  const autoMode = category === "paid" ? false : (existing?.includeInAutoPool ?? true);
  const defaultConcurrency = category === "local" ? 4 : 2;
  return {
    name: existing?.name || cardMeta?.name || presetId,
    url: resolvePresetDefaultUrl(presetId, cardMeta?.defaultBaseUrl, existing),
    accountId: existing?.accountId || "",
    autoMode,
    concurrency: existing?.maxConcurrency ?? defaultConcurrency,
  };
}

export function buildPresetFormDraft(
  presetId: string,
  existing: GatewayProviderItem | undefined
): GatewayFormDraftValues {
  const existingModels = existing?.availableModels ?? [];
  const meta = resolvePresetMetaFields(presetId, existing);
  return {
    editingCustomId: null,
    ...meta,
    protocol: existing?.protocol === "anthropic" ? "anthropic" : "openai",
    headers: serializeHeadersText(existing?.customHeaders),
    showAdvanced: Boolean(existing?.customHeaders),
    fetchedModels: existingModels,
    selectedModels: existing?.selectedModels?.length ? existing.selectedModels : existingModels,
  };
}

export function buildCustomFormDraft(existing?: GatewayProviderItem): GatewayFormDraftValues {
  if (!existing) {
    return {
      editingCustomId: null,
      name: "",
      url: "",
      accountId: "",
      protocol: "openai",
      autoMode: false,
      concurrency: 2,
      headers: "",
      showAdvanced: false,
      fetchedModels: [],
      selectedModels: [],
    };
  }
  const hText = serializeHeadersText(existing.customHeaders);
  const existingList = existing.availableModels ?? existing.manualModels ?? [];
  return {
    editingCustomId: existing.id,
    name: existing.name,
    url: existing.baseUrl,
    accountId: "",
    protocol: existing.protocol === "anthropic" ? "anthropic" : "openai",
    autoMode: Boolean(existing.includeInAutoPool),
    concurrency: existing.maxConcurrency ?? 2,
    headers: hText,
    showAdvanced: Boolean(hText),
    fetchedModels: existingList,
    selectedModels: existing.selectedModels?.length ? existing.selectedModels : existingList,
  };
}

export function resolveTargetGatewayUrl(
  targetId: string | undefined,
  accountIdDraft: string,
  urlDraft: string,
  overrideUrl?: string
): string {
  if (overrideUrl) return overrideUrl;
  if (targetId === "cloudflare" && accountIdDraft.trim()) {
    return `https://api.cloudflare.com/client/v4/accounts/${accountIdDraft.trim()}/ai/v1`;
  }
  return urlDraft.trim();
}

export function buildCustomSavePayload(params: {
  editingCustomId: string | null;
  name: string;
  url: string;
  protocol: "openai" | "anthropic";
  keyDraft: string;
  selectedModels: string[];
  fetchedModels: string[];
  autoModeDraft: boolean;
  concurrencyDraft: number;
  headersDraft: string;
}): Record<string, unknown> {
  return {
    action: "save_custom_provider",
    ...(params.editingCustomId ? { id: params.editingCustomId } : {}),
    name: params.name,
    protocol: params.protocol,
    baseUrl: params.url,
    ...(params.keyDraft.trim() ? { apiKey: params.keyDraft.trim() } : {}),
    enabled: true,
    manualModels: params.selectedModels.length > 0 ? params.selectedModels : params.fetchedModels,
    selectedModels: params.selectedModels,
    lastFetchedModels: params.fetchedModels,
    includeInAutoPool: params.autoModeDraft,
    maxConcurrency: params.concurrencyDraft,
    customHeaders: parseHeadersText(params.headersDraft),
  };
}

export function buildPresetSavePayload(params: {
  id: string;
  keyDraft: string;
  targetUrl: string;
  accountIdDraft: string;
  protocol: "openai" | "anthropic";
  selectedModels: string[];
  fetchedModels: string[];
  isPaidForm: boolean;
  autoModeDraft: boolean;
  concurrencyDraft: number;
  headersDraft: string;
}): Record<string, unknown> {
  return {
    action: "save_preset_provider",
    id: params.id,
    ...(params.keyDraft.trim() ? { apiKey: params.keyDraft.trim() } : {}),
    ...(params.targetUrl ? { baseUrl: params.targetUrl } : {}),
    ...(params.accountIdDraft.trim() ? { accountId: params.accountIdDraft.trim() } : {}),
    protocol: params.protocol,
    enabled: true,
    selectedModels: params.selectedModels,
    lastFetchedModels: params.fetchedModels,
    includeInAutoPool: params.isPaidForm ? false : params.autoModeDraft,
    maxConcurrency: params.concurrencyDraft,
    customHeaders: parseHeadersText(params.headersDraft),
  };
}
