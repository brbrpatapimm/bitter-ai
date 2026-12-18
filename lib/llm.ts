import "server-only";
import fs from "fs";
import path from "path";
import OpenAI from "openai";
import { createAnthropicCompatibleOpenAIClient } from "@/lib/anthropic-compat";
import {
  createCliProviderOpenAIClient,
  type CliProviderKind,
} from "@/lib/cli-provider-compat";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  fetchCloudPoolModels,
  getKnownProviderSecrets,
  listCloudProviderConfigs,
  parseNamespacedModelId,
} from "@/lib/cloud-providers";
import {
  fetchSignedInCliModels,
  getHiddenHubModelsByGateway,
  getProviderEnvMap,
  refreshCopilotApiTokenIfNeeded,
  refreshGoogleOAuthTokenIfNeeded,
} from "@/lib/providers-hub";
import {
  getProviderRateLimitState,
  parseRetryAfterMs,
} from "@/lib/provider-queue";
import { redactSecrets } from "@/lib/secret-mask";
import {
  VERIFIED_FALLBACK_MODELS,
  type AvailableModel,
} from "@/lib/models";
import { readAgentPreferences } from "@/lib/agent-context";
import {
  discoverLocalOfflineLlms,
  resolveLocalEngineEndpoint,
} from "@/lib/local-llm-hub";

interface CachedModels {
  models: AvailableModel[];
  live: boolean;
  fetchedAt: number;
}

interface LlmRuntimeGlobalState {
  modelsCache: CachedModels | null;
  modelCooldownUntil: Map<string, number>;
}

const gLlm = globalThis as unknown as { __bitterLlmState?: LlmRuntimeGlobalState };
if (!gLlm.__bitterLlmState) {
  gLlm.__bitterLlmState = {
    modelsCache: null,
    modelCooldownUntil: new Map<string, number>(),
  };
}
const llmState = gLlm.__bitterLlmState;
const CACHE_TTL_MS = 15_000;
const OFFLINE_RETRY_TTL_MS = 3_000;

interface ManagedGatewayFile {
  baseUrl?: string;
  dashboardUrl?: string;
  apiKey?: string;
  port?: number;
  managedByBitter?: boolean;
  updatedAt?: string;
}

interface CustomGatewayOverrideFile {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  updatedAt?: string;
}

export interface ResolvedGatewayConfig {
  mode: "custom" | "embedded" | "env";
  baseUrl: string;
  dashboardUrl: string;
  apiKey: string;
  managedByBitter: boolean;
  hasCustomOverride: boolean;
}

function getManagedGatewayPath(): string {
  return path.join(getBitterDataDir(), "gateway.json");
}

function getCustomOverridePath(): string {
  return path.join(getBitterDataDir(), "gateway-override.json");
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function deriveDashboardUrl(baseUrl: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim().replace(/\/+$/, "");
  try {
    return new URL(baseUrl).origin;
  } catch {
    return "http://127.0.0.1:3001";
  }
}

export function resolveGatewayConfig(): ResolvedGatewayConfig {
  // 1. Explicit user custom gateway override from Settings -> Model -> LLM Gateway
  const override = readJsonSafe<CustomGatewayOverrideFile>(getCustomOverridePath());
  if (override?.enabled && override.baseUrl?.trim()) {
    const cleanUrl = override.baseUrl.trim().replace(/\/+$/, "");
    return {
      mode: "custom",
      baseUrl: cleanUrl,
      dashboardUrl: deriveDashboardUrl(cleanUrl),
      apiKey: override.apiKey?.trim() || "freellm",
      managedByBitter: false,
      hasCustomOverride: true,
    };
  }

  // 2. Auto-managed embedded FreeLLMAPI spawned by Bitter AI Desktop (works 100% standalone on any PC)
  const managed = readJsonSafe<ManagedGatewayFile>(getManagedGatewayPath());
  const isManagedEnv = process.env.BITTER_MANAGED_GATEWAY === "1";
  const envKey = (process.env.FREELLMAPI_API_KEY || "").trim();
  const hasRealEnvKey = Boolean(envKey && envKey !== "your-freellmapi-key");

  if (managed?.baseUrl && managed.apiKey && (isManagedEnv || !hasRealEnvKey)) {
    const cleanUrl = managed.baseUrl.trim().replace(/\/+$/, "");
    return {
      mode: "embedded",
      baseUrl: cleanUrl,
      dashboardUrl: deriveDashboardUrl(cleanUrl, managed.dashboardUrl),
      apiKey: managed.apiKey.trim(),
      managedByBitter: true,
      hasCustomOverride: false,
    };
  }

  // 3. Default environment (.env.local / externally running FreeLLMAPI)
  const envBase = (process.env.FREELLMAPI_BASE_URL || "http://127.0.0.1:3001/v1").replace(
    /\/+$/,
    ""
  );
  return {
    mode: "env",
    baseUrl: envBase,
    dashboardUrl: deriveDashboardUrl(envBase),
    apiKey: envKey || "freellm",
    managedByBitter: false,
    hasCustomOverride: false,
  };
}

export function resetModelsCache(): void {
  llmState.modelsCache = null;
}

export function saveGatewayOverride(baseUrl: string, apiKey: string): ResolvedGatewayConfig {
  const cleanUrl = baseUrl.trim().replace(/\/+$/, "");
  const payload: CustomGatewayOverrideFile = {
    enabled: true,
    baseUrl: cleanUrl,
    apiKey: apiKey.trim(),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(getCustomOverridePath(), JSON.stringify(payload, null, 2), "utf8");
  resetModelsCache();
  return resolveGatewayConfig();
}

export function clearGatewayOverride(): ResolvedGatewayConfig {
  const p = getCustomOverridePath();
  if (fs.existsSync(p)) {
    try {
      fs.unlinkSync(p);
    } catch {
      // Ignore delete errors
    }
  }
  resetModelsCache();
  return resolveGatewayConfig();
}

export function markModelTemporarilyUnavailable(modelId: string, ttlMs = 90_000): void {
  if (!modelId || modelId === "auto" || modelId.startsWith("auto:")) return;
  llmState.modelCooldownUntil.set(modelId, Date.now() + ttlMs);
}

export function clearModelCooldown(modelId: string): void {
  if (!modelId) return;
  llmState.modelCooldownUntil.delete(modelId);
}

export function isModelOnCooldown(modelId: string): boolean {
  const until = llmState.modelCooldownUntil.get(modelId);
  if (!until) return false;
  if (Date.now() >= until) {
    llmState.modelCooldownUntil.delete(modelId);
    return false;
  }
  return true;
}

function applyRuntimeCooldowns(models: AvailableModel[]): AvailableModel[] {
  const now = Date.now();
  const providerKeyMap = new Map<string, string>();
  for (const cfg of listCloudProviderConfigs()) {
    if (cfg.connected) {
      providerKeyMap.set(cfg.id, cfg.apiKey);
    }
  }

  return models.map((m) => {
    const until = llmState.modelCooldownUntil.get(m.id);
    if (until && now < until) {
      return { ...m, executionStatus: "exhausted" };
    }
    if (m.providerId && providerKeyMap.has(m.providerId)) {
      const rl = getProviderRateLimitState(
        m.providerId,
        providerKeyMap.get(m.providerId) || ""
      );
      if (rl.limited) {
        return { ...m, executionStatus: "exhausted" };
      }
    }
    return m;
  });
}

export function getFreeLlmBaseUrl(): string {
  return resolveGatewayConfig().baseUrl;
}

export function getFreeLlmApiKey(): string {
  return resolveGatewayConfig().apiKey;
}

export function getFreeLlmClient(): OpenAI {
  const cfg = resolveGatewayConfig();
  return new OpenAI({
    baseURL: cfg.baseUrl,
    apiKey: cfg.apiKey || "freellm",
  });
}

/**
 * Resolves a candidate model ID (either FreeLLMAPI/override or namespaced `<provider>::<model>`)
 * to its OpenAI-compatible client instance and upstream model identifier.
 */
export function getClientForModel(modelId: string): {
  client: OpenAI;
  upstreamModel: string;
  providerId: string;
  providerName: string;
  apiKey: string;
  maxConcurrency: number;
  providerTier: "local" | "free" | "paid" | "custom";
} {
  // Local offline inference engines on 127.0.0.1 (Ollama, LM Studio, llama.cpp, Atomic Chat API)
  const localEngine = resolveLocalEngineEndpoint(
    modelId,
    readAgentPreferences().customLocalLlmUrl
  );
  if (localEngine) {
    return {
      client: new OpenAI({
        baseURL: localEngine.baseUrl,
        apiKey: "local-offline",
      }),
      upstreamModel: localEngine.upstreamModel,
      providerId: `local-${localEngine.kind}`,
      providerName: localEngine.name,
      apiKey: "",
      maxConcurrency: 2,
      providerTier: "local",
    };
  }

  // Official signed-in CLI provider adapter (antigravity::, gemini-cli::, claude-cli::, codex-cli::)
  const cliPrefixMatch = modelId.match(
    /^(antigravity|gemini-cli|claude-cli|codex-cli)::(.+)$/i
  );
  if (cliPrefixMatch) {
    const kind = cliPrefixMatch[1].toLowerCase() as CliProviderKind;
    const rawCliModel = cliPrefixMatch[2].trim();
    const hubId =
      kind === "antigravity" || kind === "gemini-cli"
        ? "gemini"
        : kind === "claude-cli"
          ? "claude"
          : "chatgpt";
    const providerName =
      kind === "antigravity" || kind === "gemini-cli"
        ? "Gemini"
        : kind === "claude-cli"
          ? "Claude"
          : "ChatGPT";
    return {
      client: createCliProviderOpenAIClient({
        kind,
        extraEnv: getProviderEnvMap(hubId),
      }),
      upstreamModel: rawCliModel,
      providerId: kind,
      providerName,
      apiKey: "",
      maxConcurrency: kind === "antigravity" ? 5 : 3,
      providerTier: "local",
    };
  }

  const { providerId, rawModelId } = parseNamespacedModelId(modelId);
  if (providerId !== "freellmapi") {
    const providerCfg = listCloudProviderConfigs().find(
      (p) => p.id === providerId && p.enabled && p.connected
    );
    if (providerCfg) {
      if (providerCfg.protocol === "anthropic") {
        return {
          client: createAnthropicCompatibleOpenAIClient({
            baseUrl: providerCfg.baseUrl,
            apiKey: providerCfg.apiKey,
            customHeaders: providerCfg.customHeaders,
          }),
          upstreamModel: rawModelId,
          providerId: providerCfg.id,
          providerName: providerCfg.name,
          apiKey: providerCfg.apiKey,
          maxConcurrency: providerCfg.maxConcurrency,
          providerTier: providerCfg.category,
        };
      }

      const defaultHeaders: Record<string, string> = {
        ...(providerCfg.id === "openrouter"
          ? {
              "HTTP-Referer": "https://bitter.ai",
              "X-Title": "Bitter AI",
            }
          : {}),
        ...(providerCfg.customHeaders ?? {}),
      };

      return {
        client: new OpenAI({
          baseURL: providerCfg.baseUrl,
          apiKey: providerCfg.apiKey || "local",
          ...(Object.keys(defaultHeaders).length > 0 ? { defaultHeaders } : {}),
        }),
        upstreamModel: rawModelId,
        providerId: providerCfg.id,
        providerName: providerCfg.name,
        apiKey: providerCfg.apiKey,
        maxConcurrency: providerCfg.maxConcurrency,
        providerTier: providerCfg.category,
      };
    }
  }

  const primaryCfg = resolveGatewayConfig();
  return {
    client: getFreeLlmClient(),
    upstreamModel: rawModelId,
    providerId: "freellmapi",
    providerName: primaryCfg.mode === "custom" ? "Custom Gateway" : "FreeLLMAPI",
    apiKey: primaryCfg.apiKey,
    maxConcurrency: 6,
    providerTier: primaryCfg.mode === "custom" ? "custom" : "local",
  };
}

/**
 * Non-blocking SSR model seed: returns warm cached catalog immediately in 0ms,
 * or kicks off `fetchLiveModels()` in the background while returning verified
 * fallback models instantly so `/app` SSR never blocks 4-8s on cold boot.
 */
export function getInitialModelsForSsr(): {
  models: AvailableModel[];
  live: boolean;
} {
  if (llmState.modelsCache && llmState.modelsCache.models.length > 0) {
    return {
      models: applyRuntimeCooldowns(llmState.modelsCache.models),
      live: llmState.modelsCache.live,
    };
  }
  void fetchLiveModels().catch(() => {});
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

export async function fetchLiveModels(forceRefresh = false): Promise<{
  models: AvailableModel[];
  live: boolean;
}> {
  await Promise.all([
    refreshGoogleOAuthTokenIfNeeded().catch(() => false),
    refreshCopilotApiTokenIfNeeded().catch(() => false),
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
  const baseUrl = cfg.baseUrl;
  const apiKey = cfg.apiKey;
  const primaryProviderName = cfg.mode === "custom" ? "Custom Gateway" : "FreeLLMAPI";

  const fetchPrimaryModels = async (): Promise<{ models: AvailableModel[]; live: boolean }> => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(`${baseUrl}/models`, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
        signal: controller.signal,
        cache: "no-store",
      });
      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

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

      const json = (await res.json()) as {
        data?: RawCatalogModel[];
        models?: RawCatalogModel[];
      };

      const rawList = Array.isArray(json.data)
        ? json.data
        : Array.isArray(json.models)
          ? json.models
          : [];

      if (rawList.length === 0) {
        throw new Error("Empty model catalog");
      }

      const mapped: AvailableModel[] = rawList.map((m) => {
        const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : null;
        const supportsTools =
          typeof m.supports_tools === "boolean"
            ? m.supports_tools
            : params
              ? params.includes("tools")
              : true;
        const supportsReasoning = params ? params.includes("reasoning_effort") : false;

        return {
          id: m.id,
          name: m.name || m.id,
          contextWindow: m.context_window ?? m.context_length ?? null,
          supportsTools,
          supportsReasoning,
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
  };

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
    fetchPrimaryModels(),
    fetchCloudPoolModels().catch(() => [] as AvailableModel[]),
    fetchSignedInCliModels().catch(() => [] as AvailableModel[]),
    discoverLocalOfflineLlms({
      forceRefresh,
      customBaseUrl: prefs.customLocalLlmUrl,
    }).catch(() => ({ models: [] as AvailableModel[] })),
  ]);

  const hiddenByGateway = getHiddenHubModelsByGateway();
  const visiblePoolModels = poolModels.filter((model) => {
    const gwId = model.providerId;
    if (!gwId) return true;
    const hiddenSet = hiddenByGateway.get(gwId);
    if (!hiddenSet) return true;
    const { rawModelId } = parseNamespacedModelId(model.id);
    return !hiddenSet.has(rawModelId) && !hiddenSet.has(model.id);
  });

  const mergedMap = new Map<string, AvailableModel>();
  const primarySeed =
    primaryRes.live || visiblePoolModels.length === 0 ? primaryRes.models : [];
  for (const model of [...primarySeed, ...visiblePoolModels, ...cliModels, ...localHub.models]) {
    if (!mergedMap.has(model.id)) {
      mergedMap.set(model.id, model);
    }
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

export function isRateLimitOrRetryableError(err: unknown): {
  retryable: boolean;
  transientRetryable: boolean;
  rateLimited: boolean;
  retryAfterMs: number | null;
  message: string;
} {
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: unknown }).status)
      : undefined;
  const rawMessage =
    err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";

  const sanitizedMessage = redactSecrets(rawMessage, getKnownProviderSecrets());
  const lower = sanitizedMessage.toLowerCase();
  const isBareAbort =
    lower.includes("aborted") &&
    !lower.includes("timeout") &&
    !lower.includes("timed out");
  const rateLimited =
    status === 429 ||
    lower.includes("rate limit") ||
    lower.includes("rate-limited") ||
    lower.includes("exhausted") ||
    lower.includes("quota");
  const isPermanentClientError = status === 400 || status === 404 || status === 422;
  const transientRetryable =
    !isBareAbort &&
    !isPermanentClientError &&
    (rateLimited ||
      status === 408 ||
      (status !== undefined && status >= 500) ||
      lower.includes("timeout") ||
      lower.includes("timed out") ||
      lower.includes("session reset") ||
      lower.includes("acp daemon is not running") ||
      lower.includes("acp exited") ||
      lower.includes("connection error") ||
      lower.includes("fetch failed") ||
      lower.includes("econnreset") ||
      lower.includes("socket hang up") ||
      lower.includes("overloaded") ||
      lower.includes("empty response") ||
      lower.includes("empty_completion"));
  const retryable =
    !isBareAbort &&
    (transientRetryable ||
      isPermanentClientError ||
      lower.includes("no candidate model") ||
      lower.includes("provider_bad_request") ||
      lower.includes("rejected the request as invalid") ||
      lower.includes("bad request") ||
      lower.includes("context length") ||
      lower.includes("maximum context") ||
      lower.includes("too many tokens") ||
      lower.includes("lacks tool"));

  return {
    retryable,
    transientRetryable,
    rateLimited,
    retryAfterMs: parseRetryAfterMs(err),
    message: sanitizedMessage,
  };
}
