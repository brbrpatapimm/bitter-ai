import "server-only";
import fs from "fs";
import path from "path";
import OpenAI from "openai";
import { getBitterDataDir } from "@/lib/mcp-store";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import {
  getKnownProviderSecrets,
  listCloudProviderConfigs,
} from "@/lib/cloud-providers";
import {
  getProviderRateLimitState,
  parseRetryAfterMs,
} from "@/lib/provider-queue";
import { redactSecrets } from "@/lib/secret-mask";
import type { AvailableModel } from "@/lib/models";

export interface CachedModels {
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
export const llmState = gLlm.__bitterLlmState;
export const CACHE_TTL_MS = 15_000;
export const OFFLINE_RETRY_TTL_MS = 3_000;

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
    return readJsonFileSync<T>(filePath);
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

  const envBase = (process.env.FREELLMAPI_BASE_URL || "http://127.0.0.1:3001/v1").replace(/\/+$/, "");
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
    try { fs.unlinkSync(p); } catch { /* ignore */ }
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

export function applyRuntimeCooldowns(models: AvailableModel[]): AvailableModel[] {
  const now = Date.now();
  const providerKeyMap = new Map<string, string>();
  for (const cfg of listCloudProviderConfigs()) {
    if (cfg.connected) providerKeyMap.set(cfg.id, cfg.apiKey);
  }

  return models.map((m) => {
    const until = llmState.modelCooldownUntil.get(m.id);
    if (until && now < until) return { ...m, executionStatus: "exhausted" };
    if (m.providerId && providerKeyMap.has(m.providerId)) {
      const rl = getProviderRateLimitState(m.providerId, providerKeyMap.get(m.providerId) || "");
      if (rl.limited) return { ...m, executionStatus: "exhausted" };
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
  return new OpenAI({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey || "freellm", maxRetries: 0 });
}

const TRANSIENT_ERROR_PATTERNS = [
  "timeout", "timed out", "session reset", "acp daemon is not running", "acp exited",
  "connection error", "fetch failed", "econnreset", "socket hang up", "overloaded",
  "empty response", "empty_completion",
];

const RETRYABLE_ERROR_PATTERNS = [
  "no candidate model", "provider_bad_request", "rejected the request as invalid",
  "bad request", "context length", "maximum context", "too many tokens", "lacks tool",
];

export function isRateLimitOrRetryableError(
  err: unknown,
  options?: { knownSecrets?: string[] }
): {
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

  const secretsToRedact = options?.knownSecrets ?? getKnownProviderSecrets();
  const sanitizedMessage = redactSecrets(rawMessage, secretsToRedact);
  const lower = sanitizedMessage.toLowerCase();
  const isBareAbort =
    lower.includes("aborted") && !lower.includes("timeout") && !lower.includes("timed out");
  const rateLimited =
    status === 429 ||
    ["rate limit", "rate-limited", "exhausted", "quota"].some((p) => lower.includes(p));
  const isPermanentClientError = status === 400 || status === 404 || status === 422;
  const transientRetryable =
    !isBareAbort &&
    !isPermanentClientError &&
    (rateLimited ||
      status === 408 ||
      (status !== undefined && status >= 500) ||
      TRANSIENT_ERROR_PATTERNS.some((p) => lower.includes(p)));
  const retryable =
    !isBareAbort &&
    (transientRetryable ||
      isPermanentClientError ||
      RETRYABLE_ERROR_PATTERNS.some((p) => lower.includes(p)));

  return {
    retryable,
    transientRetryable,
    rateLimited,
    retryAfterMs: parseRetryAfterMs(err),
    message: sanitizedMessage,
  };
}
