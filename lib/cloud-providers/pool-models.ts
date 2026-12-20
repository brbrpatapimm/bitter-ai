import "server-only";
import type { AvailableModel } from "@/lib/models";
import type { MergedCloudProviderConfig, RawPoolModel } from "./types";
import { formatNamespacedModelId, resolveAnthropicApiUrl } from "./url-utils";
import { listCloudProviderConfigs } from "./store";
import { buildProviderModelHeaders, extractCleanModelEntries } from "./discovery";

function buildFallbackModels(cfg: MergedCloudProviderConfig): AvailableModel[] {
  const rawSeed =
    cfg.selectedModels.length > 0
      ? cfg.selectedModels
      : cfg.lastFetchedModels.length > 0
        ? cfg.lastFetchedModels
        : cfg.isCustom
          ? cfg.manualModels
          : cfg.curatedModels;
  const exclude = cfg.category === "paid" || !cfg.includeInAutoPool;
  return rawSeed.map((rawId) => ({
    id: formatNamespacedModelId(cfg.id, rawId),
    name: rawId,
    supportsTools: true,
    supportsReasoning:
      /(?:r1|reasoner|thinking|reasoning|2\.5-pro|qwen3|glm-5|mimo-v2\.[56]-pro|minimax-m3|deepseek-v4|claude-(?:opus|sonnet)-4)/i.test(rawId),
    available: true,
    executionStatus: "ready",
    providerId: cfg.id,
    providerName: cfg.name,
    providerTier: cfg.category,
    autoOrderIndex: cfg.autoOrderIndex,
    ...(exclude ? { excludeFromAutoPool: true } : {}),
  }));
}

function mapPoolModel(
  cfg: MergedCloudProviderConfig,
  rawId: string,
  meta: RawPoolModel | undefined,
  exclude: boolean,
  reasoningRe: RegExp
): AvailableModel {
  const params = Array.isArray(meta?.supported_parameters) ? meta.supported_parameters : null;
  return {
    id: formatNamespacedModelId(cfg.id, rawId),
    name: meta?.name?.trim() || rawId,
    contextWindow: meta?.context_window ?? meta?.context_length ?? null,
    supportsTools: params ? params.includes("tools") : true,
    supportsReasoning: (params ? params.includes("reasoning_effort") : false) || reasoningRe.test(rawId),
    available: true,
    executionStatus: "ready",
    providerId: cfg.id,
    providerName: cfg.name,
    providerTier: cfg.category,
    autoOrderIndex: cfg.autoOrderIndex,
    ...(exclude ? { excludeFromAutoPool: true } : {}),
  };
}

function normalizeProviderRawModels(cfg: MergedCloudProviderConfig, json: { data?: RawPoolModel[]; models?: RawPoolModel[] }): RawPoolModel[] {
  let rawList = extractCleanModelEntries(
    Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : []
  );
  if (cfg.id === "openrouter") {
    const freeOnly = rawList.filter((m) => m.id === "openrouter/free" || (m.id || "").includes(":free"));
    rawList = [{ id: "openrouter/free", name: "OpenRouter Free (Auto)" }, ...freeOnly.filter((m) => m.id !== "openrouter/free")];
  }
  return rawList;
}

function mergeDiscoveredModels(cfg: MergedCloudProviderConfig, rawList: RawPoolModel[]): AvailableModel[] {
  const exclude = cfg.category === "paid" || !cfg.includeInAutoPool;
  const selectedSet = cfg.selectedModels.length > 0 ? new Set(cfg.selectedModels) : null;
  const metaById = new Map<string, RawPoolModel>();
  for (const item of rawList) {
    if (item.id?.trim()) metaById.set(item.id.trim(), item);
  }

  const results: AvailableModel[] = [];
  const seen = new Set<string>();
  const seedIds = cfg.isCustom ? (selectedSet ? cfg.selectedModels : cfg.manualModels) : (selectedSet ? cfg.selectedModels : []);

  for (const rawId of seedIds) {
    if (seen.has(rawId)) continue;
    seen.add(rawId);
    results.push(
      mapPoolModel(cfg, rawId, metaById.get(rawId), exclude, /(?:r1|thinking|reasoning|2\.5-pro|qwen3|glm-5|claude-(?:opus|sonnet)-4)/i)
    );
  }
  if (!selectedSet) {
    for (const item of rawList) {
      const rawId = item.id!.trim();
      if (seen.has(rawId)) continue;
      seen.add(rawId);
      results.push(
        mapPoolModel(cfg, rawId, item, exclude, /(?:r1|thinking|reasoning|2\.5-pro|claude-(?:opus|sonnet)-4)/i)
      );
    }
  }
  return results.length > 0 ? results : buildFallbackModels(cfg);
}

async function fetchSingleProviderModels(cfg: MergedCloudProviderConfig): Promise<AvailableModel[]> {
  const endpoint =
    cfg.protocol === "anthropic"
      ? resolveAnthropicApiUrl(cfg.baseUrl, "/models")
      : `${cfg.baseUrl.replace(/\/+$/, "")}/models`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(endpoint, {
      headers: buildProviderModelHeaders({
        id: cfg.id,
        protocol: cfg.protocol,
        apiKey: cfg.apiKey,
        customHeaders: cfg.customHeaders,
      }),
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);
    if (!res.ok) return buildFallbackModels(cfg);

    const json = (await res.json()) as { data?: RawPoolModel[]; models?: RawPoolModel[] };
    return mergeDiscoveredModels(cfg, normalizeProviderRawModels(cfg, json));
  } catch {
    return buildFallbackModels(cfg);
  }
}

export async function fetchCloudPoolModels(baseDataDir?: string): Promise<AvailableModel[]> {
  const activeProviders = listCloudProviderConfigs(baseDataDir).filter((p) => p.enabled && p.connected);
  if (activeProviders.length === 0) return [];
  const batches = await Promise.all(activeProviders.map((cfg) => fetchSingleProviderModels(cfg)));
  return batches.flat();
}
