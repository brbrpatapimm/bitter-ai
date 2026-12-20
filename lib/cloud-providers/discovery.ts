import "server-only";
import { CLOUD_PROVIDER_BY_ID } from "./catalog";
import type {
  CloudProviderId,
  CloudProviderPublicStatus,
  CustomProviderProtocol,
  RawPoolModel,
} from "./types";
import {
  buildCloudflareBaseUrl,
  resolveAnthropicApiUrl,
  sanitizeModelIdList,
  validateGatewayBaseUrl,
} from "./url-utils";
import {
  listCloudProviderConfigs,
  listCloudProviderPublicStatus,
  readStore,
  writeStoreAtomic,
} from "./store";

export function buildProviderModelHeaders(cfg: {
  id?: string;
  protocol: CustomProviderProtocol;
  apiKey: string;
  customHeaders?: Record<string, string>;
}): Record<string, string> {
  const headers: Record<string, string> = {};
  if (cfg.protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (cfg.apiKey) headers["x-api-key"] = cfg.apiKey;
  } else if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  if (cfg.id === "openrouter") {
    headers["HTTP-Referer"] = "https://bitter.ai";
    headers["X-Title"] = "Bitter AI";
  }
  if (cfg.customHeaders) {
    for (const [k, v] of Object.entries(cfg.customHeaders)) headers[k] = v;
  }
  return headers;
}

export function extractCleanModelEntries(rawList: RawPoolModel[]): RawPoolModel[] {
  return rawList.filter((m) => {
    const id = typeof m.id === "string" ? m.id.trim() : "";
    if (!id) return false;
    return !/(?:embed|embedding|whisper|tts|audio|moderation|rerank|guard|bge-|e5-|dall-e|imagen|flux)/i.test(id);
  });
}

function filterOpenRouterFreeIds(ids: string[]): string[] {
  const freeOnly = ids.filter((id) => id === "openrouter/free" || id.includes(":free"));
  const out = freeOnly.length > 0 ? freeOnly : ids;
  return ["openrouter/free", ...out.filter((id) => id !== "openrouter/free")];
}

export async function detectLocal9Router(): Promise<{
  reachable: boolean;
  requiresKey: boolean;
  models: string[];
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1800);
  try {
    const res = await fetch("http://localhost:20128/v1/models", {
      signal: controller.signal,
      cache: "no-store",
    });
    if (res.status === 401 || res.status === 403) return { reachable: true, requiresKey: true, models: [] };
    if (!res.ok) return { reachable: false, requiresKey: false, models: [] };
    const json = (await res.json().catch(() => ({}))) as { data?: RawPoolModel[]; models?: RawPoolModel[] };
    const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    const ids = Array.from(new Set(extractCleanModelEntries(rawList).map((m) => m.id!.trim())));
    return { reachable: true, requiresKey: false, models: ids };
  } catch {
    return { reachable: false, requiresKey: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

type FetchPresetModelsResult = {
  ok: boolean;
  status?: number;
  models: string[];
  message: string;
  errorCode?: "invalid_key" | "not_reachable" | "rate_limited" | "invalid_url" | "unknown";
};

function handlePresetModelsHttpError(status: number, providerId?: string): FetchPresetModelsResult {
  if (status === 401 || status === 403) {
    return { ok: false, status, models: [], errorCode: "invalid_key", message: "Invalid key" };
  }
  if (status === 429) {
    return { ok: false, status, models: [], errorCode: "rate_limited", message: "Rate limited" };
  }
  const meta = providerId ? CLOUD_PROVIDER_BY_ID.get(providerId) : undefined;
  if ((status === 404 || status === 405) && meta && meta.curatedModels.length > 0) {
    return { ok: true, status, models: [...meta.curatedModels], message: `Connected · ${meta.curatedModels.length} models` };
  }
  return {
    ok: false,
    status,
    models: [],
    errorCode: "unknown",
    message: status === 404 || status === 405 ? "Endpoint has no /models list" : `Gateway error (${status})`,
  };
}

export async function fetchPresetModels(input: {
  id?: string;
  protocol?: CustomProviderProtocol;
  baseUrl: string;
  apiKey?: string;
  accountId?: string;
  customHeaders?: Record<string, string>;
}): Promise<FetchPresetModelsResult> {
  const protocol: CustomProviderProtocol = input.protocol === "anthropic" ? "anthropic" : "openai";
  let normalizedUrl = input.baseUrl.trim();
  if (input.id === "cloudflare" && input.accountId?.trim()) {
    normalizedUrl = buildCloudflareBaseUrl(input.accountId);
  }

  try {
    normalizedUrl = validateGatewayBaseUrl(normalizedUrl, protocol);
  } catch (err) {
    return { ok: false, models: [], errorCode: "invalid_url", message: err instanceof Error ? err.message : "Invalid URL" };
  }

  const endpoint =
    protocol === "anthropic" ? resolveAnthropicApiUrl(normalizedUrl, "/models") : `${normalizedUrl}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(endpoint, {
      headers: buildProviderModelHeaders({
        id: input.id,
        protocol,
        apiKey: (input.apiKey || "").trim(),
        customHeaders: input.customHeaders,
      }),
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return handlePresetModelsHttpError(res.status, input.id);

    const json = (await res.json()) as { data?: RawPoolModel[]; models?: RawPoolModel[] };
    const rawList = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
    let ids = Array.from(new Set(extractCleanModelEntries(rawList).map((m) => m.id!.trim())));
    if (input.id === "openrouter") ids = filterOpenRouterFreeIds(ids);

    return {
      ok: true,
      status: res.status,
      models: ids,
      message: `Connected · ${ids.length} model${ids.length === 1 ? "" : "s"}`,
    };
  } catch {
    return { ok: false, models: [], errorCode: "not_reachable", message: "Not reachable" };
  } finally {
    clearTimeout(timer);
  }
}

export async function testCustomProviderConnection(input: {
  protocol: CustomProviderProtocol;
  baseUrl: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}): Promise<{ ok: boolean; status?: number; models: string[]; message: string }> {
  const res = await fetchPresetModels(input);
  return { ok: res.ok, status: res.status, models: res.models, message: res.message };
}

export async function refreshStoredProviderModels(
  id: CloudProviderId,
  baseDataDir?: string
): Promise<{ ok: boolean; count: number; message: string; providers: CloudProviderPublicStatus[] }> {
  const cfg = listCloudProviderConfigs(baseDataDir).find((c) => c.id === id);
  if (!cfg) throw new Error("Provider not found.");

  const fetched = await fetchPresetModels({
    id: cfg.id,
    protocol: cfg.protocol,
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    accountId: cfg.accountId,
    customHeaders: cfg.customHeaders,
  });

  if (fetched.ok) {
    const store = readStore(baseDataDir);
    const idx = store.entries.findIndex((e) => e.id === id);
    if (idx >= 0) {
      store.entries[idx] = { ...store.entries[idx], lastFetchedModels: sanitizeModelIdList(fetched.models, 120) };
      writeStoreAtomic(store, baseDataDir);
    }
  }

  return {
    ok: fetched.ok,
    count: fetched.models.length,
    message: fetched.message,
    providers: listCloudProviderPublicStatus(baseDataDir),
  };
}
