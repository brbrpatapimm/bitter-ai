import "server-only";
import {
  fetchCloudPoolModels,
  parseNamespacedModelId,
} from "@/lib/cloud-providers";
import {
  fetchSignedInCliModels,
  getHiddenHubModelsByGateway,
  refreshCopilotApiTokenIfNeeded,
  refreshGoogleOAuthTokenIfNeeded,
} from "@/lib/providers-hub";
import {
  VERIFIED_FALLBACK_MODELS,
  type AvailableModel,
} from "@/lib/models";
import { readAgentPreferences } from "@/lib/agent-context";
import { discoverLocalOfflineLlms } from "@/lib/local-llm-hub";
import { reportSwallowedError } from "@/lib/metrics/swallowed-errors";
import {
  CACHE_TTL_MS,
  OFFLINE_RETRY_TTL_MS,
  applyRuntimeCooldowns,
  llmState,
  resolveGatewayConfig,
} from "@/lib/llm/gateway";

interface RawCatalogModel {
  id: string;
  name?: string;
  context_window?: number | null;
  context_length?: number | null;
  supports_tools?: boolean;
  available?: boolean;
  execution_status?: string | null;
  supported_parameters?: string[];
}

async function fetchPrimaryGatewayModels(
  baseUrl: string,
  apiKey: string,
  primaryProviderName: string
): Promise<{ models: AvailableModel[]; live: boolean }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(`${baseUrl}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const json = (await res.json()) as { data?: RawCatalogModel[]; models?: RawCatalogModel[] };
    const rawList = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : [];
    if (rawList.length === 0) throw new Error("Empty model catalog");

    const mapped: AvailableModel[] = rawList.map((m) => {
      const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : null;
      const supportsTools =
        typeof m.supports_tools === "boolean"
          ? m.supports_tools
          : params
            ? params.includes("tools")
            : true;
      return {
        id: m.id,
        name: m.name || m.id,
        contextWindow: m.context_window ?? m.context_length ?? null,
        supportsTools,
        supportsReasoning: params ? params.includes("reasoning_effort") : false,
        available: typeof m.available === "boolean" ? m.available : true,
        executionStatus: m.execution_status ?? "slot",
        providerId: "freellmapi",
        providerName: primaryProviderName,
      };
    });

    if (!mapped.some((m) => m.id === "auto")) {
      mapped.unshift({
        id: "auto",
        name: "Auto",
        contextWindow: 102400,
        supportsTools: true,
        available: true,
        executionStatus: "slot",
        providerId: "freellmapi",
        providerName: primaryProviderName,
      });
    }
    return { models: mapped, live: true };
  } catch {
    return {
      models: VERIFIED_FALLBACK_MODELS.map((m) => ({
        ...m,
        providerId: "freellmapi",
        providerName: primaryProviderName,
      })),
      live: false,
    };
  }
}

export function getInitialModelsForSsr(): { models: AvailableModel[]; live: boolean } {
  if (llmState.modelsCache && llmState.modelsCache.models.length > 0) {
    return {
      models: applyRuntimeCooldowns(llmState.modelsCache.models),
      live: llmState.modelsCache.live,
    };
  }
  void fetchLiveModels().catch((err) => {
    reportSwallowedError("llm_catalog", "ssr_background_refresh", err);
  });
  const cfg = resolveGatewayConfig();
  const primaryProviderName = cfg.mode === "custom" ? "Custom Gateway" : "FreeLLMAPI";
  return {
    models: VERIFIED_FALLBACK_MODELS.map((m) => ({
      ...m,
      providerId: "freellmapi",
      providerName: primaryProviderName,
    })),
    live: false,
  };
}

export async function fetchLiveModels(
  forceRefresh = false
): Promise<{ models: AvailableModel[]; live: boolean }> {
  await Promise.all([
    refreshGoogleOAuthTokenIfNeeded().catch((err) => {
      reportSwallowedError("llm_catalog", "refresh_google_oauth", err);
      return false;
    }),
    refreshCopilotApiTokenIfNeeded().catch((err) => {
      reportSwallowedError("llm_catalog", "refresh_copilot_token", err);
      return false;
    }),
  ]);
  if (!forceRefresh && llmState.modelsCache) {
    const ttl = llmState.modelsCache.live ? CACHE_TTL_MS : OFFLINE_RETRY_TTL_MS;
    if (Date.now() - llmState.modelsCache.fetchedAt < ttl) {
      return {
        models: applyRuntimeCooldowns(llmState.modelsCache.models),
        live: llmState.modelsCache.live,
      };
    }
  }

  const cfg = resolveGatewayConfig();
  const primaryProviderName = cfg.mode === "custom" ? "Custom Gateway" : "FreeLLMAPI";
  const prefs = readAgentPreferences();

  if (prefs.localOnlyPrivacyMode) {
    const localHub = await discoverLocalOfflineLlms({
      forceRefresh,
      customBaseUrl: prefs.customLocalLlmUrl,
    });
    const isLiveLocal = localHub.models.length > 0;
    llmState.modelsCache = { models: localHub.models, live: isLiveLocal, fetchedAt: Date.now() };
    return { models: applyRuntimeCooldowns(localHub.models), live: isLiveLocal };
  }

  const [primaryRes, poolModels, cliModels, localHub] = await Promise.all([
    fetchPrimaryGatewayModels(cfg.baseUrl, cfg.apiKey, primaryProviderName),
    fetchCloudPoolModels().catch((err) => {
      reportSwallowedError("llm_catalog", "fetch_cloud_pool_models", err);
      return [] as AvailableModel[];
    }),
    fetchSignedInCliModels().catch((err) => {
      reportSwallowedError("llm_catalog", "fetch_cli_models", err);
      return [] as AvailableModel[];
    }),
    discoverLocalOfflineLlms({
      forceRefresh,
      customBaseUrl: prefs.customLocalLlmUrl,
    }).catch((err) => {
      reportSwallowedError("llm_catalog", "discover_local_llms", err);
      return { models: [] as AvailableModel[] };
    }),
  ]);

  const hiddenByGateway = getHiddenHubModelsByGateway();
  const visiblePoolModels = poolModels.filter((model) => {
    const hiddenSet = model.providerId ? hiddenByGateway.get(model.providerId) : undefined;
    if (!hiddenSet) return true;
    const { rawModelId } = parseNamespacedModelId(model.id);
    return !hiddenSet.has(rawModelId) && !hiddenSet.has(model.id);
  });

  const mergedMap = new Map<string, AvailableModel>();
  const primarySeed = primaryRes.live || visiblePoolModels.length === 0 ? primaryRes.models : [];
  for (const model of [...primarySeed, ...visiblePoolModels, ...cliModels, ...localHub.models]) {
    if (!mergedMap.has(model.id)) mergedMap.set(model.id, model);
  }

  const merged = Array.from(mergedMap.values());
  const isLive =
    primaryRes.live ||
    visiblePoolModels.length > 0 ||
    cliModels.length > 0 ||
    localHub.models.length > 0;
  llmState.modelsCache = { models: merged, live: isLive, fetchedAt: Date.now() };
  return { models: applyRuntimeCooldowns(merged), live: isLive };
}
