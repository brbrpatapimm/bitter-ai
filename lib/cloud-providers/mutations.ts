import "server-only";
import { CLOUD_PROVIDER_BY_ID, CLOUD_PROVIDER_ID_SET } from "./catalog";
import type {
  BuiltinCloudProviderId,
  CloudProviderId,
  CloudProviderPublicStatus,
  CustomCloudProviderId,
  CustomProviderProtocol,
  StoredCloudProviderEntry,
} from "./types";
import {
  buildCloudflareBaseUrl,
  buildCustomProviderId,
  clampConcurrency,
  isCustomProviderId,
  sanitizeCustomHeaders,
  sanitizeModelIdList,
  validateGatewayBaseUrl,
} from "./url-utils";
import {
  buildEffectiveAutoOrder,
  listCloudProviderPublicStatus,
  readStore,
  writeStoreAtomic,
} from "./store";

function resolvePresetBaseUrl(
  metaId: BuiltinCloudProviderId,
  inputBaseUrl: string | undefined,
  nextAccountId: string | undefined,
  currentBaseUrl: string | undefined,
  protocol: CustomProviderProtocol
): string | undefined {
  if (typeof inputBaseUrl === "string" && inputBaseUrl.trim()) {
    return validateGatewayBaseUrl(inputBaseUrl.trim(), protocol);
  }
  if (metaId === "cloudflare") {
    if (nextAccountId) return buildCloudflareBaseUrl(nextAccountId);
    if (currentBaseUrl) return validateGatewayBaseUrl(currentBaseUrl, protocol);
    throw new Error("Account ID is required.");
  }
  return currentBaseUrl;
}

function resolveNextApiKey(
  clearApiKey: boolean | undefined,
  inputApiKey: string | undefined,
  currentKey: string | undefined
): string {
  if (clearApiKey) return "";
  if (inputApiKey !== undefined && inputApiKey.trim().length > 0) return inputApiKey.trim();
  return currentKey ?? "";
}

function mergeOptionalProviderLists(
  target: StoredCloudProviderEntry,
  input: { manualModels?: string[]; selectedModels?: string[]; lastFetchedModels?: string[]; customHeaders?: Record<string, string> },
  current?: StoredCloudProviderEntry
): void {
  const manual = input.manualModels !== undefined ? sanitizeModelIdList(input.manualModels, 40) : (current?.manualModels ?? []);
  const selected = input.selectedModels !== undefined ? sanitizeModelIdList(input.selectedModels, 120) : current?.selectedModels;
  const lastFetched = input.lastFetchedModels !== undefined ? sanitizeModelIdList(input.lastFetchedModels, 120) : current?.lastFetchedModels;
  const headers = input.customHeaders !== undefined ? sanitizeCustomHeaders(input.customHeaders) : current?.customHeaders;
  if (manual.length > 0) target.manualModels = manual;
  if (selected && selected.length > 0) target.selectedModels = selected;
  if (lastFetched && lastFetched.length > 0) target.lastFetchedModels = lastFetched;
  if (headers) target.customHeaders = headers;
}

function resolveProtocol(
  inputProtocol: CustomProviderProtocol | undefined,
  currentProtocol: CustomProviderProtocol | undefined
): CustomProviderProtocol {
  if (inputProtocol === "anthropic") return "anthropic";
  if (inputProtocol === "openai") return "openai";
  return currentProtocol ?? "openai";
}

function resolvePresetAutoPool(
  category: string,
  inputAuto: boolean | undefined,
  currentAuto: boolean | undefined
): boolean {
  if (category === "paid") return false;
  return inputAuto ?? currentAuto ?? (category === "local" || category === "free");
}

function buildPresetEntry(
  meta: NonNullable<ReturnType<typeof CLOUD_PROVIDER_BY_ID.get>>,
  input: Parameters<typeof savePresetProviderConfig>[0],
  current: StoredCloudProviderEntry | undefined
): StoredCloudProviderEntry {
  const nextKey = resolveNextApiKey(input.clearApiKey, input.apiKey, current?.apiKey);
  if (meta.requiresKey && !nextKey) throw new Error("API key is required.");

  const protocol = resolveProtocol(input.protocol, current?.protocol);
  const nextAccountId = input.accountId !== undefined ? input.accountId.trim() || undefined : current?.accountId;
  const nextBaseUrl = resolvePresetBaseUrl(meta.id, input.baseUrl, nextAccountId, current?.baseUrl, protocol);

  const nextEntry: StoredCloudProviderEntry = {
    id: input.id,
    apiKey: nextKey,
    enabled: input.enabled ?? current?.enabled ?? true,
    protocol,
    includeInAutoPool: resolvePresetAutoPool(meta.category, input.includeInAutoPool, current?.includeInAutoPool),
    maxConcurrency: clampConcurrency(input.maxConcurrency ?? current?.maxConcurrency, meta.defaultConcurrency),
  };
  if (nextBaseUrl) nextEntry.baseUrl = nextBaseUrl;
  if (nextAccountId) nextEntry.accountId = nextAccountId;
  mergeOptionalProviderLists(nextEntry, input, current);
  delete nextEntry.manualModels;
  return nextEntry;
}

export function savePresetProviderConfig(
  input: {
    id: BuiltinCloudProviderId;
    apiKey?: string;
    clearApiKey?: boolean;
    enabled?: boolean;
    baseUrl?: string;
    accountId?: string;
    protocol?: CustomProviderProtocol;
    selectedModels?: string[];
    lastFetchedModels?: string[];
    includeInAutoPool?: boolean;
    maxConcurrency?: number;
    customHeaders?: Record<string, string>;
  },
  baseDataDir?: string
): { provider: CloudProviderPublicStatus; providers: CloudProviderPublicStatus[] } {
  const meta = CLOUD_PROVIDER_BY_ID.get(input.id);
  if (!meta) throw new Error(`Unsupported cloud provider: ${input.id}`);

  const store = readStore(baseDataDir);
  const current = store.entries.find((e) => e.id === input.id);
  const nextEntry = buildPresetEntry(meta, input, current);

  const nextEntries = [...store.entries.filter((e) => e.id !== input.id), nextEntry];
  writeStoreAtomic({ entries: nextEntries, autoOrder: buildEffectiveAutoOrder(nextEntries, store.autoOrder) }, baseDataDir);

  const providers = listCloudProviderPublicStatus(baseDataDir);
  const saved = providers.find((p) => p.id === input.id);
  if (!saved) throw new Error("Failed to save provider.");
  return { provider: saved, providers };
}

export function saveCloudProviderConfig(
  input: { id: BuiltinCloudProviderId; apiKey?: string; enabled?: boolean; baseUrl?: string },
  baseDataDir?: string
): CloudProviderPublicStatus[] {
  return savePresetProviderConfig(input, baseDataDir).providers;
}

export function saveCustomCloudProviderConfig(
  input: {
    id?: string;
    name: string;
    protocol?: CustomProviderProtocol;
    baseUrl: string;
    apiKey?: string;
    clearApiKey?: boolean;
    enabled?: boolean;
    manualModels?: string[];
    selectedModels?: string[];
    lastFetchedModels?: string[];
    includeInAutoPool?: boolean;
    maxConcurrency?: number;
    customHeaders?: Record<string, string>;
  },
  baseDataDir?: string
): { provider: CloudProviderPublicStatus; providers: CloudProviderPublicStatus[] } {
  const cleanName = (input.name || "").trim().slice(0, 60);
  if (!cleanName) throw new Error("Provider name is required.");

  const protocol: CustomProviderProtocol = input.protocol === "anthropic" ? "anthropic" : "openai";
  const normalizedUrl = validateGatewayBaseUrl(input.baseUrl, protocol);

  const store = readStore(baseDataDir);
  const requestedId = (input.id || "").trim();
  const requestedIsCustom = Boolean(requestedId && isCustomProviderId(requestedId));
  const current = requestedIsCustom ? store.entries.find((e) => e.id === requestedId) : undefined;
  const targetId: CustomCloudProviderId = requestedIsCustom
    ? (requestedId as CustomCloudProviderId)
    : buildCustomProviderId(cleanName, store.entries.map((e) => e.id));

  const nextEntry: StoredCloudProviderEntry = {
    id: targetId,
    name: cleanName,
    protocol,
    baseUrl: normalizedUrl,
    apiKey: resolveNextApiKey(input.clearApiKey, input.apiKey, current?.apiKey),
    enabled: input.enabled ?? current?.enabled ?? true,
    includeInAutoPool: input.includeInAutoPool ?? current?.includeInAutoPool ?? false,
    maxConcurrency: clampConcurrency(input.maxConcurrency, current?.maxConcurrency ?? 2),
  };
  mergeOptionalProviderLists(nextEntry, input, current);

  const nextEntries = [...store.entries.filter((e) => e.id !== targetId), nextEntry];
  writeStoreAtomic({ entries: nextEntries, autoOrder: buildEffectiveAutoOrder(nextEntries, store.autoOrder) }, baseDataDir);

  const providers = listCloudProviderPublicStatus(baseDataDir);
  const saved = providers.find((p) => p.id === targetId);
  if (!saved) throw new Error("Failed to read saved custom provider.");
  return { provider: saved, providers };
}

export function updateProviderSettingsConfig(
  input: { id: CloudProviderId; enabled?: boolean; includeInAutoPool?: boolean; maxConcurrency?: number },
  baseDataDir?: string
): CloudProviderPublicStatus[] {
  const store = readStore(baseDataDir);
  const idx = store.entries.findIndex((e) => e.id === input.id);
  if (idx === -1) throw new Error("Provider not found.");
  const current = store.entries[idx];
  const meta = CLOUD_PROVIDER_BY_ID.get(input.id);

  const nextEntry: StoredCloudProviderEntry = {
    ...current,
    ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
    ...(typeof input.includeInAutoPool === "boolean"
      ? { includeInAutoPool: meta?.category === "paid" ? false : input.includeInAutoPool }
      : {}),
    ...(typeof input.maxConcurrency === "number"
      ? { maxConcurrency: clampConcurrency(input.maxConcurrency, meta?.defaultConcurrency ?? 2) }
      : {}),
  };

  const nextEntries = [...store.entries];
  nextEntries[idx] = nextEntry;
  writeStoreAtomic({ entries: nextEntries, autoOrder: buildEffectiveAutoOrder(nextEntries, store.autoOrder) }, baseDataDir);
  return listCloudProviderPublicStatus(baseDataDir);
}

export function saveAutoProviderOrder(order: string[], baseDataDir?: string): CloudProviderPublicStatus[] {
  const store = readStore(baseDataDir);
  const cleanOrder = order
    .map((v) => v.trim())
    .filter((v) => CLOUD_PROVIDER_ID_SET.has(v) || isCustomProviderId(v));
  writeStoreAtomic({ entries: store.entries, autoOrder: buildEffectiveAutoOrder(store.entries, cleanOrder) }, baseDataDir);
  return listCloudProviderPublicStatus(baseDataDir);
}

export function removeCloudProviderConfig(id: CloudProviderId, baseDataDir?: string): CloudProviderPublicStatus[] {
  const store = readStore(baseDataDir);
  const nextEntries = store.entries.filter((e) => e.id !== id);
  const nextOrder = store.autoOrder.filter((item) => item !== id);
  writeStoreAtomic({ entries: nextEntries, autoOrder: nextOrder }, baseDataDir);
  return listCloudProviderPublicStatus(baseDataDir);
}
