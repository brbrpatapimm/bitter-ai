import "server-only";
import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import { maskApiKey } from "@/lib/secret-mask";
import { listRateLimitedProviderIds } from "@/lib/provider-queue";
import { CLOUD_PROVIDER_BY_ID, CLOUD_PROVIDER_CATALOG, CLOUD_PROVIDER_ID_SET } from "./catalog";
import type {
  CloudProviderId,
  CloudProviderPublicStatus,
  CustomProviderProtocol,
  MergedCloudProviderConfig,
  StoredCloudProviderEntry,
  StoredCloudProvidersStore,
} from "./types";
import {
  clampConcurrency,
  isCustomProviderId,
  isLocalhostUrl,
  normalizeCustomBaseUrl,
  sanitizeCustomHeaders,
  sanitizeModelIdList,
} from "./url-utils";

function getCloudProvidersStorePath(baseDataDir?: string): string {
  const root = baseDataDir ?? getBitterDataDir();
  if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  return path.join(root, "cloud-providers.json");
}

function attachOptionalEntryFields(
  entry: StoredCloudProviderEntry,
  rec: Record<string, unknown>,
  isCustom: boolean,
  defaultConcurrency: number
): void {
  if (typeof rec.accountId === "string" && rec.accountId.trim()) entry.accountId = rec.accountId.trim();
  if (isCustom && typeof rec.name === "string" && rec.name.trim()) entry.name = rec.name.trim().slice(0, 60);
  const manualModels = sanitizeModelIdList(rec.manualModels, 40);
  const selectedModels = sanitizeModelIdList(rec.selectedModels, 120);
  const lastFetchedModels = sanitizeModelIdList(rec.lastFetchedModels, 120);
  const customHeaders = sanitizeCustomHeaders(rec.customHeaders);
  if (manualModels.length > 0) entry.manualModels = manualModels;
  if (selectedModels.length > 0) entry.selectedModels = selectedModels;
  if (lastFetchedModels.length > 0) entry.lastFetchedModels = lastFetchedModels;
  if (typeof rec.maxConcurrency === "number") {
    entry.maxConcurrency = clampConcurrency(rec.maxConcurrency, defaultConcurrency);
  }
  if (customHeaders) entry.customHeaders = customHeaders;
}

function resolveIncludeInAutoPool(
  category: string | undefined,
  explicit: unknown
): boolean {
  if (category === "paid") return false;
  if (typeof explicit === "boolean") return explicit;
  return category === "local" || category === "free";
}

function parseStoredEntry(item: unknown): StoredCloudProviderEntry | null {
  if (!item || typeof item !== "object") return null;
  const rec = item as Record<string, unknown>;
  const id = typeof rec.id === "string" ? rec.id.trim() : "";
  const isBuiltin = CLOUD_PROVIDER_ID_SET.has(id);
  const isCustom = !isBuiltin && isCustomProviderId(id);
  if (!isBuiltin && !isCustom) return null;

  const meta = isBuiltin ? CLOUD_PROVIDER_BY_ID.get(id) : undefined;
  const protocol: CustomProviderProtocol = rec.protocol === "anthropic" ? "anthropic" : "openai";
  const rawUrl = typeof rec.baseUrl === "string" ? rec.baseUrl.trim() : "";
  const normalizedUrl = rawUrl ? normalizeCustomBaseUrl(rawUrl, protocol) : undefined;
  if (isCustom && !normalizedUrl) return null;

  const storedKeyRaw = typeof rec.apiKey === "string" ? rec.apiKey.trim() : "";
  const entry: StoredCloudProviderEntry = {
    id: id as CloudProviderId,
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : true,
    apiKey: storedKeyRaw ? decryptSecret(storedKeyRaw) : "",
    protocol,
    includeInAutoPool: resolveIncludeInAutoPool(meta?.category, rec.includeInAutoPool),
    ...(normalizedUrl ? { baseUrl: normalizedUrl } : {}),
  };
  attachOptionalEntryFields(entry, rec, isCustom, meta?.defaultConcurrency ?? 2);
  return entry;
}

export function readStore(baseDataDir?: string): StoredCloudProvidersStore {
  const storePath = getCloudProvidersStorePath(baseDataDir);
  if (!fs.existsSync(storePath)) return { entries: [], autoOrder: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, "utf8").replace(/^\uFEFF/, "")) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { providers?: unknown[] }).providers)
        ? (parsed as { providers: unknown[] }).providers
        : [];
    const rawAutoOrder =
      parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray((parsed as { autoOrder?: unknown[] }).autoOrder)
        ? (parsed as { autoOrder: unknown[] }).autoOrder
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .map((v) => v.trim())
        : [];

    const entries = list.map(parseStoredEntry).filter((e): e is StoredCloudProviderEntry => e !== null);
    return { entries, autoOrder: Array.from(new Set(rawAutoOrder)) };
  } catch {
    return { entries: [], autoOrder: [] };
  }
}

export function writeStoreAtomic(store: StoredCloudProvidersStore, baseDataDir?: string): void {
  const storePath = getCloudProvidersStorePath(baseDataDir);
  const encryptedProviders = store.entries.map((entry) => ({
    ...entry,
    apiKey: entry.apiKey ? encryptSecret(entry.apiKey) : "",
  }));

  const payload = JSON.stringify(
    { version: 2, autoOrder: Array.from(new Set(store.autoOrder)), providers: encryptedProviders },
    null,
    2
  );

  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmpPath, storePath);
  } catch {
    fs.writeFileSync(storePath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup failure
    }
  }
}

export function buildEffectiveAutoOrder(entries: StoredCloudProviderEntry[], savedOrder: string[]): string[] {
  const connectedPoolIds: string[] = [];
  for (const meta of CLOUD_PROVIDER_CATALOG) {
    const saved = entries.find((e) => e.id === meta.id);
    if (!saved) continue;
    const isConnected = !meta.requiresKey || Boolean(saved.apiKey);
    if (isConnected && meta.category !== "paid") connectedPoolIds.push(meta.id);
  }
  for (const entry of entries) {
    if (isCustomProviderId(entry.id) && entry.baseUrl) connectedPoolIds.push(entry.id);
  }

  const order: string[] = [];
  for (const id of savedOrder) {
    if (connectedPoolIds.includes(id) && !order.includes(id)) order.push(id);
  }
  const remainingLocal = connectedPoolIds.filter(
    (id) => !order.includes(id) && CLOUD_PROVIDER_BY_ID.get(id)?.category === "local"
  );
  const remainingOther = connectedPoolIds.filter(
    (id) => !order.includes(id) && CLOUD_PROVIDER_BY_ID.get(id)?.category !== "local"
  );
  return [...remainingLocal, ...order, ...remainingOther].filter((id, idx, arr) => arr.indexOf(id) === idx);
}

export function getAutoProviderOrder(baseDataDir?: string): string[] {
  const store = readStore(baseDataDir);
  return buildEffectiveAutoOrder(store.entries, store.autoOrder);
}

function resolveBuiltinBaseUrl(
  meta: (typeof CLOUD_PROVIDER_CATALOG)[number],
  saved: StoredCloudProviderEntry | undefined
): string {
  if (saved?.baseUrl) return saved.baseUrl;
  if (meta.id === "cloudflare" && saved?.accountId) {
    return `https://api.cloudflare.com/client/v4/accounts/${saved.accountId}/ai/v1`;
  }
  return meta.defaultBaseUrl;
}

function attachBuiltinOptionalMeta(
  cfg: MergedCloudProviderConfig,
  meta: (typeof CLOUD_PROVIDER_CATALOG)[number],
  saved: StoredCloudProviderEntry | undefined
): void {
  if (meta.dataPolicyUrl) cfg.dataPolicyUrl = meta.dataPolicyUrl;
  if (meta.docsUrl) cfg.docsUrl = meta.docsUrl;
  if (saved?.accountId) cfg.accountId = saved.accountId;
  if (saved?.customHeaders) cfg.customHeaders = saved.customHeaders;
}

function buildBuiltinMergedConfig(
  meta: (typeof CLOUD_PROVIDER_CATALOG)[number],
  saved: StoredCloudProviderEntry | undefined,
  autoOrderIndex: number
): MergedCloudProviderConfig {
  const isConnected = Boolean(saved) && (!meta.requiresKey || Boolean(saved?.apiKey));
  const cfg: MergedCloudProviderConfig = {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    category: meta.category,
    tag: meta.tag,
    requiresKey: meta.requiresKey,
    requiresAccountId: Boolean(meta.requiresAccountId),
    defaultBaseUrl: meta.defaultBaseUrl,
    baseUrl: resolveBuiltinBaseUrl(meta, saved),
    enabled: isConnected ? (saved?.enabled ?? true) : false,
    connected: isConnected,
    apiKey: saved?.apiKey ?? "",
    curatedModels: meta.curatedModels,
    selectedModels: saved?.selectedModels ?? [],
    lastFetchedModels: saved?.lastFetchedModels ?? [],
    isCustom: false,
    protocol: saved?.protocol === "anthropic" ? "anthropic" : "openai",
    manualModels: [],
    includeInAutoPool: resolveIncludeInAutoPool(meta.category, saved?.includeInAutoPool),
    maxConcurrency: clampConcurrency(saved?.maxConcurrency, meta.defaultConcurrency),
    autoOrderIndex,
  };
  attachBuiltinOptionalMeta(cfg, meta, saved);
  return cfg;
}

export function listCloudProviderConfigs(baseDataDir?: string): MergedCloudProviderConfig[] {
  const store = readStore(baseDataDir);
  const byId = new Map(store.entries.map((s) => [s.id, s]));
  const effectiveOrder = buildEffectiveAutoOrder(store.entries, store.autoOrder);
  const orderIdxMap = new Map(effectiveOrder.map((id, idx) => [id, idx]));

  const builtins = CLOUD_PROVIDER_CATALOG.map((meta) =>
    buildBuiltinMergedConfig(meta, byId.get(meta.id), orderIdxMap.get(meta.id) ?? 999)
  );

  const customs: MergedCloudProviderConfig[] = store.entries
    .filter((entry) => isCustomProviderId(entry.id) && Boolean(entry.baseUrl))
    .map((entry) => {
      const baseUrl = entry.baseUrl!;
      const manualModels = entry.manualModels ?? [];
      return {
        id: entry.id,
        name: entry.name?.trim() || entry.id,
        description: baseUrl,
        category: "custom",
        tag: isLocalhostUrl(baseUrl) ? "Local" : "Custom",
        requiresKey: false,
        requiresAccountId: false,
        defaultBaseUrl: baseUrl,
        baseUrl,
        enabled: entry.enabled ?? true,
        connected: true,
        apiKey: entry.apiKey ?? "",
        curatedModels: manualModels,
        selectedModels: entry.selectedModels ?? [],
        lastFetchedModels: entry.lastFetchedModels ?? [],
        isCustom: true,
        protocol: entry.protocol === "anthropic" ? "anthropic" : "openai",
        manualModels,
        includeInAutoPool: entry.includeInAutoPool === true,
        maxConcurrency: clampConcurrency(entry.maxConcurrency, 2),
        autoOrderIndex: orderIdxMap.get(entry.id) ?? 999,
        ...(entry.customHeaders ? { customHeaders: entry.customHeaders } : {}),
      };
    });

  return [...builtins, ...customs];
}

export function getKnownProviderSecrets(baseDataDir?: string): string[] {
  return listCloudProviderConfigs(baseDataDir)
    .map((c) => c.apiKey)
    .filter((k) => k.length >= 6);
}

export function listCloudProviderPublicStatus(baseDataDir?: string): CloudProviderPublicStatus[] {
  const rateLimitedIds = listRateLimitedProviderIds();
  return listCloudProviderConfigs(baseDataDir).map((cfg) => {
    const availableModels = Array.from(
      new Set(
        cfg.lastFetchedModels.length > 0
          ? cfg.lastFetchedModels
          : cfg.isCustom
            ? cfg.manualModels
            : cfg.curatedModels
      )
    );
    const activeModelsCount = cfg.selectedModels.length > 0 ? cfg.selectedModels.length : availableModels.length;

    return {
      id: cfg.id,
      name: cfg.name,
      description: cfg.description,
      category: cfg.category,
      tag: cfg.tag,
      requiresKey: cfg.requiresKey,
      requiresAccountId: cfg.requiresAccountId,
      ...(cfg.dataPolicyUrl ? { dataPolicyUrl: cfg.dataPolicyUrl } : {}),
      ...(cfg.docsUrl ? { docsUrl: cfg.docsUrl } : {}),
      defaultBaseUrl: cfg.defaultBaseUrl,
      baseUrl: cfg.baseUrl,
      ...(cfg.accountId ? { accountId: cfg.accountId } : {}),
      enabled: cfg.enabled,
      connected: cfg.connected,
      hasKey: Boolean(cfg.apiKey),
      keyPreview: maskApiKey(cfg.apiKey),
      curatedModelsCount: cfg.curatedModels.length,
      modelsCount: activeModelsCount,
      selectedModels: cfg.selectedModels,
      availableModels,
      isCustom: cfg.isCustom,
      protocol: cfg.protocol,
      manualModels: cfg.manualModels,
      includeInAutoPool: cfg.includeInAutoPool,
      maxConcurrency: cfg.maxConcurrency,
      autoOrderIndex: cfg.autoOrderIndex,
      rateLimited: rateLimitedIds.has(cfg.id),
      ...(cfg.customHeaders ? { customHeaders: cfg.customHeaders } : {}),
    };
  });
}
