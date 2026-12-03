import "server-only";

import fs from "node:fs";
import path from "node:path";
import { getBitterDataDir } from "@/lib/mcp-store";
import { decryptSecret, encryptSecret } from "@/lib/secret-crypto";
import { maskApiKey } from "@/lib/secret-mask";
import { listRateLimitedProviderIds } from "@/lib/provider-queue";
import type { AvailableModel } from "@/lib/models";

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

export const CLOUD_PROVIDER_CATALOG: readonly CloudProviderMeta[] = [
  {
    id: "9router",
    name: "9Router",
    defaultBaseUrl: "http://localhost:20128/v1",
    curatedModels: [],
    description: "Local router",
    category: "local",
    tag: "Local",
    requiresKey: false,
    defaultConcurrency: 4,
    docsUrl: "https://github.com/decolua/9router",
  },
  {
    id: "ollama",
    name: "Ollama",
    defaultBaseUrl: "http://localhost:11434/v1",
    curatedModels: ["qwen3:latest", "llama3.3:latest"],
    description: "Local server",
    category: "local",
    tag: "Local",
    requiresKey: false,
    defaultConcurrency: 4,
    docsUrl: "https://ollama.com",
  },
  {
    id: "lmstudio",
    name: "LM Studio",
    defaultBaseUrl: "http://localhost:1234/v1",
    curatedModels: [],
    description: "Local server",
    category: "local",
    tag: "Local",
    requiresKey: false,
    defaultConcurrency: 4,
    docsUrl: "https://lmstudio.ai",
  },
  {
    id: "openrouter",
    name: "OpenRouter Free",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    curatedModels: [
      "openrouter/free",
      "qwen/qwen3-coder:free",
      "deepseek/deepseek-r1-0528:free",
      "z-ai/glm-4.5-air:free",
      "meta-llama/llama-3.3-70b-instruct:free",
      "google/gemma-3-27b-it:free",
    ],
    description: "Limits vary",
    category: "free",
    tag: "Free",
    requiresKey: true,
    defaultConcurrency: 2,
    dataPolicyUrl: "https://openrouter.ai/privacy",
  },
  {
    id: "groq",
    name: "Groq",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    curatedModels: [
      "llama-3.3-70b-versatile",
      "qwen/qwen3-32b",
      "moonshotai/kimi-k2-instruct",
      "llama-3.1-8b-instant",
    ],
    description: "Limits vary",
    category: "free",
    tag: "Free",
    requiresKey: true,
    defaultConcurrency: 2,
    dataPolicyUrl: "https://www.groq.com/privacy-policy",
  },
  {
    id: "gemini",
    name: "Google AI Studio",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    curatedModels: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
    description: "Limits vary",
    category: "free",
    tag: "Free",
    requiresKey: true,
    defaultConcurrency: 2,
    dataPolicyUrl: "https://ai.google.dev/gemini-api/docs/privacy",
  },
  {
    id: "nvidia",
    name: "NVIDIA NIM",
    defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
    curatedModels: [
      "nvidia/llama-3.1-nemotron-ultra-253b-v1",
      "deepseek-ai/deepseek-r1",
      "deepseek-ai/deepseek-v3.2",
      "qwen/qwen3-235b-a22b",
      "meta/llama-3.3-70b-instruct",
    ],
    description: "Limits vary",
    category: "free",
    tag: "Free",
    requiresKey: true,
    defaultConcurrency: 2,
    dataPolicyUrl: "https://www.nvidia.com/en-us/about-nvidia/privacy-policy/",
  },
  {
    id: "mistral",
    name: "Mistral",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    curatedModels: ["mistral-small-latest", "codestral-latest", "open-mistral-nemo"],
    description: "Limits vary",
    category: "free",
    tag: "Free",
    requiresKey: true,
    defaultConcurrency: 2,
    dataPolicyUrl: "https://mistral.ai/privacy/",
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    defaultBaseUrl: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1",
    curatedModels: [
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "@cf/qwen/qwen2.5-coder-32b-instruct",
      "@cf/meta/llama-3.1-8b-instruct",
    ],
    description: "Limits vary",
    category: "free",
    tag: "Free",
    requiresKey: true,
    requiresAccountId: true,
    defaultConcurrency: 2,
    dataPolicyUrl: "https://developers.cloudflare.com/workers-ai/platform/data-usage/",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    curatedModels: [
      "deepseek-reasoner",
      "deepseek-chat",
      "deepseek-v4-pro",
      "deepseek-flash",
    ],
    description: "Paid gateway",
    category: "paid",
    tag: "Paid",
    requiresKey: true,
    defaultConcurrency: 2,
  },
  {
    id: "zai",
    name: "Z.AI (GLM)",
    defaultBaseUrl: "https://api.z.ai/api/paas/v4",
    curatedModels: ["glm-5.3", "glm-5.3-flash", "glm-5.1", "glm-4.5-flash"],
    description: "Paid gateway",
    category: "paid",
    tag: "Paid",
    requiresKey: true,
    defaultConcurrency: 2,
  },
  {
    id: "mimo",
    name: "Xiaomi MiMo",
    defaultBaseUrl: "https://api.xiaomimimo.com/v1",
    curatedModels: ["mimo-v2.6-pro", "mimo-v2.6-flash", "mimo-v2.5-pro"],
    description: "Paid gateway",
    category: "paid",
    tag: "Paid",
    requiresKey: true,
    defaultConcurrency: 2,
  },
  {
    id: "minimax",
    name: "MiniMax",
    defaultBaseUrl: "https://api.minimax.io/v1",
    curatedModels: ["MiniMax-M3", "MiniMax-M3.1-Flash"],
    description: "Paid gateway",
    category: "paid",
    tag: "Paid",
    requiresKey: true,
    defaultConcurrency: 2,
  },
  {
    id: "cerebras",
    name: "Cerebras",
    defaultBaseUrl: "https://api.cerebras.ai/v1",
    curatedModels: [
      "qwen-3-235b-a22b-instruct-2507",
      "qwen-3-32b",
      "llama-3.3-70b",
      "llama3.1-8b",
    ],
    description: "Trial / paid",
    category: "paid",
    tag: "Paid",
    requiresKey: true,
    defaultConcurrency: 2,
  },
] as const;

const CLOUD_PROVIDER_ID_SET = new Set<string>(
  CLOUD_PROVIDER_CATALOG.map((p) => p.id)
);
const CLOUD_PROVIDER_BY_ID = new Map<string, CloudProviderMeta>(
  CLOUD_PROVIDER_CATALOG.map((p) => [p.id, p])
);
const CUSTOM_PROVIDER_ID_RE = /^custom-[a-z0-9][a-z0-9-]{0,48}$/;

export function isCustomProviderId(id: string): id is CustomCloudProviderId {
  return CUSTOM_PROVIDER_ID_RE.test((id || "").trim());
}

export function buildCustomProviderId(
  name: string,
  existingIds?: Iterable<string>
): CustomCloudProviderId {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  const base: CustomCloudProviderId = `custom-${slug || "provider"}`;
  if (!existingIds) return base;
  const taken = new Set(Array.from(existingIds));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`custom-${slug || "provider"}-${n}`)) {
    n += 1;
  }
  return `custom-${slug || "provider"}-${n}`;
}

export function normalizeCustomBaseUrl(
  rawUrl: string,
  protocol: CustomProviderProtocol = "openai"
): string {
  let clean = (rawUrl || "").trim().replace(/\/+$/, "");
  if (protocol === "openai") {
    clean = clean.replace(/\/(?:chat\/completions|models)$/i, "");
  } else {
    clean = clean.replace(/\/v1\/messages$/i, "").replace(/\/messages$/i, "");
  }
  return clean.replace(/\/+$/, "");
}

export function resolveAnthropicApiUrl(
  baseUrl: string,
  suffix: "/messages" | "/models"
): string {
  const clean = normalizeCustomBaseUrl(baseUrl, "anthropic");
  if (/\/v1$/i.test(clean)) {
    return `${clean}${suffix}`;
  }
  return `${clean}/v1${suffix}`;
}

export function isLocalhostUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

export function validateGatewayBaseUrl(
  rawUrl: string,
  protocol: CustomProviderProtocol = "openai"
): string {
  const normalized = normalizeCustomBaseUrl(rawUrl, protocol);
  if (!normalized || normalized.includes("{accountId}")) {
    throw new Error("Enter a valid base URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("Invalid URL format.");
  }
  if (parsed.protocol === "https:") {
    return normalized;
  }
  if (parsed.protocol === "http:" && isLocalhostUrl(normalized)) {
    return normalized;
  }
  throw new Error("Use https:// for remote URLs");
}

export function buildCloudflareBaseUrl(accountId: string): string {
  const cleanId = (accountId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleanId) {
    throw new Error("Account ID is required.");
  }
  return `https://api.cloudflare.com/client/v4/accounts/${cleanId}/ai/v1`;
}

function sanitizeModelIdList(raw: unknown, maxItems = 120): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeCustomHeaders(
  raw: unknown
): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = k.trim();
    const cleanVal = typeof v === "string" ? v.trim() : "";
    if (!cleanKey || !cleanVal) continue;
    if (/^[\r\n]+$/.test(cleanKey) || /[\r\n]/.test(cleanVal)) continue;
    out[cleanKey] = cleanVal;
    count += 1;
    if (count >= 12) break;
  }
  return count > 0 ? out : undefined;
}

function clampConcurrency(val: unknown, fallback: number): number {
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.max(1, Math.min(16, Math.floor(num)));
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

interface StoredCloudProvidersStore {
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

function getCloudProvidersStorePath(baseDataDir?: string): string {
  const root = baseDataDir ?? getBitterDataDir();
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  return path.join(root, "cloud-providers.json");
}

function readStore(baseDataDir?: string): StoredCloudProvidersStore {
  const storePath = getCloudProvidersStorePath(baseDataDir);
  if (!fs.existsSync(storePath)) {
    return { entries: [], autoOrder: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, "utf8")) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { providers?: unknown[] }).providers)
        ? (parsed as { providers: unknown[] }).providers
        : [];
    const rawAutoOrder =
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Array.isArray((parsed as { autoOrder?: unknown[] }).autoOrder)
        ? (parsed as { autoOrder: unknown[] }).autoOrder
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .map((v) => v.trim())
        : [];

    const entries: StoredCloudProviderEntry[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      const isBuiltin = CLOUD_PROVIDER_ID_SET.has(id);
      const isCustom = !isBuiltin && isCustomProviderId(id);
      if (!isBuiltin && !isCustom) continue;

      const meta = isBuiltin ? CLOUD_PROVIDER_BY_ID.get(id) : undefined;
      const protocol: CustomProviderProtocol =
        rec.protocol === "anthropic" ? "anthropic" : "openai";
      const rawUrl = typeof rec.baseUrl === "string" ? rec.baseUrl.trim() : "";
      const normalizedUrl = rawUrl
        ? normalizeCustomBaseUrl(rawUrl, protocol)
        : undefined;
      const manualModels = sanitizeModelIdList(rec.manualModels, 40);
      const selectedModels = sanitizeModelIdList(rec.selectedModels, 120);
      const lastFetchedModels = sanitizeModelIdList(rec.lastFetchedModels, 120);
      const customHeaders = sanitizeCustomHeaders(rec.customHeaders);
      const accountId =
        typeof rec.accountId === "string" && rec.accountId.trim()
          ? rec.accountId.trim()
          : undefined;
      const storedKeyRaw = typeof rec.apiKey === "string" ? rec.apiKey.trim() : "";
      const decryptedKey = storedKeyRaw ? decryptSecret(storedKeyRaw) : "";

      if (isCustom && !normalizedUrl) continue;

      const defaultAuto =
        meta && (meta.category === "local" || meta.category === "free");
      const includeInAutoPool =
        meta?.category === "paid"
          ? false
          : typeof rec.includeInAutoPool === "boolean"
            ? rec.includeInAutoPool
            : Boolean(defaultAuto);

      entries.push({
        id: id as CloudProviderId,
        enabled: typeof rec.enabled === "boolean" ? rec.enabled : true,
        apiKey: decryptedKey,
        ...(normalizedUrl ? { baseUrl: normalizedUrl } : {}),
        ...(accountId ? { accountId } : {}),
        ...(isCustom && typeof rec.name === "string" && rec.name.trim()
          ? { name: rec.name.trim().slice(0, 60) }
          : {}),
        protocol,
        ...(manualModels.length > 0 ? { manualModels } : {}),
        ...(selectedModels.length > 0 ? { selectedModels } : {}),
        ...(lastFetchedModels.length > 0 ? { lastFetchedModels } : {}),
        includeInAutoPool,
        ...(typeof rec.maxConcurrency === "number"
          ? {
              maxConcurrency: clampConcurrency(
                rec.maxConcurrency,
                meta?.defaultConcurrency ?? 2
              ),
            }
          : {}),
        ...(customHeaders ? { customHeaders } : {}),
      });
    }
    return { entries, autoOrder: Array.from(new Set(rawAutoOrder)) };
  } catch {
    return { entries: [], autoOrder: [] };
  }
}

function writeStoreAtomic(
  store: StoredCloudProvidersStore,
  baseDataDir?: string
): void {
  const storePath = getCloudProvidersStorePath(baseDataDir);
  const encryptedProviders = store.entries.map((entry) => ({
    ...entry,
    apiKey: entry.apiKey ? encryptSecret(entry.apiKey) : "",
  }));

  const payload = JSON.stringify(
    {
      version: 2,
      autoOrder: Array.from(new Set(store.autoOrder)),
      providers: encryptedProviders,
    },
    null,
    2
  );

  const tmpPath = `${storePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 7)}.tmp`;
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

export function formatNamespacedModelId(
  providerId: "freellmapi" | CloudProviderId,
  rawModelId: string
): string {
  if (providerId === "freellmapi") return rawModelId;
  const prefix = `${providerId}::`;
  return rawModelId.startsWith(prefix) ? rawModelId : `${prefix}${rawModelId}`;
}

export function parseNamespacedModelId(modelId: string): {
  providerId: "freellmapi" | CloudProviderId;
  rawModelId: string;
} {
  const idx = modelId.indexOf("::");
  if (idx > 0) {
    const candidate = modelId.slice(0, idx);
    if (CLOUD_PROVIDER_ID_SET.has(candidate) || isCustomProviderId(candidate)) {
      return {
        providerId: candidate as CloudProviderId,
        rawModelId: modelId.slice(idx + 2),
      };
    }
  }
  return { providerId: "freellmapi", rawModelId: modelId };
}

function buildEffectiveAutoOrder(
  entries: StoredCloudProviderEntry[],
  savedOrder: string[]
): string[] {
  const connectedPoolIds: string[] = [];
  for (const meta of CLOUD_PROVIDER_CATALOG) {
    const saved = entries.find((e) => e.id === meta.id);
    if (!saved) continue;
    const isConnected = !meta.requiresKey || Boolean(saved.apiKey);
    if (isConnected && meta.category !== "paid") {
      connectedPoolIds.push(meta.id);
    }
  }
  for (const entry of entries) {
    if (isCustomProviderId(entry.id) && entry.baseUrl) {
      connectedPoolIds.push(entry.id);
    }
  }

  const order: string[] = [];
  for (const id of savedOrder) {
    if (connectedPoolIds.includes(id) && !order.includes(id)) {
      order.push(id);
    }
  }
  // Local first, then free, then custom
  const remainingLocal = connectedPoolIds.filter(
    (id) => !order.includes(id) && CLOUD_PROVIDER_BY_ID.get(id)?.category === "local"
  );
  const remainingOther = connectedPoolIds.filter(
    (id) => !order.includes(id) && CLOUD_PROVIDER_BY_ID.get(id)?.category !== "local"
  );
  return [...remainingLocal, ...order, ...remainingOther].filter(
    (id, idx, arr) => arr.indexOf(id) === idx
  );
}

export function getAutoProviderOrder(baseDataDir?: string): string[] {
  const store = readStore(baseDataDir);
  return buildEffectiveAutoOrder(store.entries, store.autoOrder);
}

export function listCloudProviderConfigs(
  baseDataDir?: string
): MergedCloudProviderConfig[] {
  const store = readStore(baseDataDir);
  const byId = new Map(store.entries.map((s) => [s.id, s]));
  const effectiveOrder = buildEffectiveAutoOrder(store.entries, store.autoOrder);
  const orderIdxMap = new Map(effectiveOrder.map((id, idx) => [id, idx]));

  const builtins: MergedCloudProviderConfig[] = CLOUD_PROVIDER_CATALOG.map(
    (meta) => {
      const saved = byId.get(meta.id);
      const hasKey = Boolean(saved?.apiKey);
      const isConnected = Boolean(saved) && (!meta.requiresKey || hasKey);
      const resolvedUrl =
        saved?.baseUrl ||
        (meta.id === "cloudflare" && saved?.accountId
          ? `https://api.cloudflare.com/client/v4/accounts/${saved.accountId}/ai/v1`
          : meta.defaultBaseUrl);
      const defaultIncludeAuto =
        meta.category === "local" || meta.category === "free";
      const includeInAutoPool =
        meta.category === "paid"
          ? false
          : saved?.includeInAutoPool ?? defaultIncludeAuto;

      return {
        id: meta.id,
        name: meta.name,
        description: meta.description,
        category: meta.category,
        tag: meta.tag,
        requiresKey: meta.requiresKey,
        requiresAccountId: Boolean(meta.requiresAccountId),
        ...(meta.dataPolicyUrl ? { dataPolicyUrl: meta.dataPolicyUrl } : {}),
        ...(meta.docsUrl ? { docsUrl: meta.docsUrl } : {}),
        defaultBaseUrl: meta.defaultBaseUrl,
        baseUrl: resolvedUrl,
        ...(saved?.accountId ? { accountId: saved.accountId } : {}),
        enabled: isConnected ? (saved?.enabled ?? true) : false,
        connected: isConnected,
        apiKey: saved?.apiKey ?? "",
        curatedModels: meta.curatedModels,
        selectedModels: saved?.selectedModels ?? [],
        lastFetchedModels: saved?.lastFetchedModels ?? [],
        isCustom: false,
        protocol: saved?.protocol === "anthropic" ? "anthropic" : "openai",
        manualModels: [],
        includeInAutoPool,
        maxConcurrency: clampConcurrency(
          saved?.maxConcurrency,
          meta.defaultConcurrency
        ),
        autoOrderIndex: orderIdxMap.get(meta.id) ?? 999,
        ...(saved?.customHeaders ? { customHeaders: saved.customHeaders } : {}),
      };
    }
  );

  const customs: MergedCloudProviderConfig[] = store.entries
    .filter((entry) => isCustomProviderId(entry.id) && Boolean(entry.baseUrl))
    .map((entry) => {
      const protocol: CustomProviderProtocol =
        entry.protocol === "anthropic" ? "anthropic" : "openai";
      const baseUrl = entry.baseUrl!;
      const manualModels = entry.manualModels ?? [];
      const selectedModels = entry.selectedModels ?? [];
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
        selectedModels,
        lastFetchedModels: entry.lastFetchedModels ?? [],
        isCustom: true,
        protocol,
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
  const configs = listCloudProviderConfigs(baseDataDir);
  return configs.map((c) => c.apiKey).filter((k) => k.length >= 6);
}

export function listCloudProviderPublicStatus(
  baseDataDir?: string
): CloudProviderPublicStatus[] {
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
    const activeModelsCount =
      cfg.selectedModels.length > 0
        ? cfg.selectedModels.length
        : availableModels.length;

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
  if (!meta) {
    throw new Error(`Unsupported cloud provider: ${input.id}`);
  }

  const store = readStore(baseDataDir);
  const current = store.entries.find((e) => e.id === input.id);
  const nextKey = input.clearApiKey
    ? ""
    : input.apiKey !== undefined && input.apiKey.trim().length > 0
      ? input.apiKey.trim()
      : (current?.apiKey ?? "");

  if (meta.requiresKey && !nextKey) {
    throw new Error("API key is required.");
  }

  const protocol: CustomProviderProtocol =
    input.protocol === "anthropic"
      ? "anthropic"
      : input.protocol === "openai"
        ? "openai"
        : (current?.protocol ?? "openai");

  const nextAccountId =
    input.accountId !== undefined
      ? input.accountId.trim() || undefined
      : current?.accountId;

  let nextBaseUrl: string | undefined;
  if (typeof input.baseUrl === "string" && input.baseUrl.trim()) {
    nextBaseUrl = validateGatewayBaseUrl(input.baseUrl.trim(), protocol);
  } else if (meta.id === "cloudflare") {
    if (nextAccountId) {
      nextBaseUrl = buildCloudflareBaseUrl(nextAccountId);
    } else if (current?.baseUrl) {
      nextBaseUrl = validateGatewayBaseUrl(current.baseUrl, protocol);
    } else {
      throw new Error("Account ID is required.");
    }
  } else if (current?.baseUrl) {
    nextBaseUrl = current.baseUrl;
  }

  const nextSelected =
    input.selectedModels !== undefined
      ? sanitizeModelIdList(input.selectedModels, 120)
      : current?.selectedModels;

  const nextLastFetched =
    input.lastFetchedModels !== undefined
      ? sanitizeModelIdList(input.lastFetchedModels, 120)
      : current?.lastFetchedModels;

  const nextHeaders =
    input.customHeaders !== undefined
      ? sanitizeCustomHeaders(input.customHeaders)
      : current?.customHeaders;

  const defaultAuto = meta.category === "local" || meta.category === "free";
  const nextIncludeInAutoPool =
    meta.category === "paid"
      ? false
      : input.includeInAutoPool !== undefined
        ? input.includeInAutoPool
        : (current?.includeInAutoPool ?? defaultAuto);

  const nextConcurrency =
    input.maxConcurrency !== undefined
      ? clampConcurrency(input.maxConcurrency, meta.defaultConcurrency)
      : current?.maxConcurrency ?? meta.defaultConcurrency;

  const nextEntry: StoredCloudProviderEntry = {
    id: input.id,
    apiKey: nextKey,
    enabled: input.enabled ?? current?.enabled ?? true,
    protocol,
    includeInAutoPool: nextIncludeInAutoPool,
    maxConcurrency: nextConcurrency,
    ...(nextBaseUrl ? { baseUrl: nextBaseUrl } : {}),
    ...(nextAccountId ? { accountId: nextAccountId } : {}),
    ...(nextSelected && nextSelected.length > 0
      ? { selectedModels: nextSelected }
      : {}),
    ...(nextLastFetched && nextLastFetched.length > 0
      ? { lastFetchedModels: nextLastFetched }
      : {}),
    ...(nextHeaders ? { customHeaders: nextHeaders } : {}),
  };

  const nextEntries = store.entries.filter((e) => e.id !== input.id);
  nextEntries.push(nextEntry);
  writeStoreAtomic(
    {
      entries: nextEntries,
      autoOrder: buildEffectiveAutoOrder(nextEntries, store.autoOrder),
    },
    baseDataDir
  );

  const providers = listCloudProviderPublicStatus(baseDataDir);
  const saved = providers.find((p) => p.id === input.id);
  if (!saved) {
    throw new Error("Failed to save provider.");
  }
  return { provider: saved, providers };
}

export function saveCloudProviderConfig(
  input: {
    id: BuiltinCloudProviderId;
    apiKey?: string;
    enabled?: boolean;
    baseUrl?: string;
  },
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
  if (!cleanName) {
    throw new Error("Provider name is required.");
  }

  const protocol: CustomProviderProtocol =
    input.protocol === "anthropic" ? "anthropic" : "openai";
  const normalizedUrl = validateGatewayBaseUrl(input.baseUrl, protocol);

  const store = readStore(baseDataDir);
  const requestedId = (input.id || "").trim();
  const requestedIsCustom = Boolean(requestedId && isCustomProviderId(requestedId));
  const current = requestedIsCustom
    ? store.entries.find((e) => e.id === requestedId)
    : undefined;

  const targetId: CustomCloudProviderId = requestedIsCustom
    ? (requestedId as CustomCloudProviderId)
    : buildCustomProviderId(
        cleanName,
        store.entries.map((e) => e.id)
      );

  const nextApiKey = input.clearApiKey
    ? ""
    : input.apiKey !== undefined && input.apiKey.trim().length > 0
      ? input.apiKey.trim()
      : (current?.apiKey ?? "");

  const nextManualModels =
    input.manualModels !== undefined
      ? sanitizeModelIdList(input.manualModels, 40)
      : (current?.manualModels ?? []);

  const nextSelectedModels =
    input.selectedModels !== undefined
      ? sanitizeModelIdList(input.selectedModels, 120)
      : current?.selectedModels;

  const nextLastFetched =
    input.lastFetchedModels !== undefined
      ? sanitizeModelIdList(input.lastFetchedModels, 120)
      : current?.lastFetchedModels;

  const nextHeaders =
    input.customHeaders !== undefined
      ? sanitizeCustomHeaders(input.customHeaders)
      : current?.customHeaders;

  const nextEntry: StoredCloudProviderEntry = {
    id: targetId,
    name: cleanName,
    protocol,
    baseUrl: normalizedUrl,
    apiKey: nextApiKey,
    enabled: input.enabled ?? current?.enabled ?? true,
    includeInAutoPool:
      input.includeInAutoPool !== undefined
        ? input.includeInAutoPool
        : (current?.includeInAutoPool ?? false),
    maxConcurrency: clampConcurrency(
      input.maxConcurrency,
      current?.maxConcurrency ?? 2
    ),
    ...(nextManualModels.length > 0 ? { manualModels: nextManualModels } : {}),
    ...(nextSelectedModels && nextSelectedModels.length > 0
      ? { selectedModels: nextSelectedModels }
      : {}),
    ...(nextLastFetched && nextLastFetched.length > 0
      ? { lastFetchedModels: nextLastFetched }
      : {}),
    ...(nextHeaders ? { customHeaders: nextHeaders } : {}),
  };

  const nextEntries = store.entries.filter((e) => e.id !== targetId);
  nextEntries.push(nextEntry);
  writeStoreAtomic(
    {
      entries: nextEntries,
      autoOrder: buildEffectiveAutoOrder(nextEntries, store.autoOrder),
    },
    baseDataDir
  );

  const providers = listCloudProviderPublicStatus(baseDataDir);
  const saved = providers.find((p) => p.id === targetId);
  if (!saved) {
    throw new Error("Failed to read saved custom provider.");
  }
  return { provider: saved, providers };
}

export function updateProviderSettingsConfig(
  input: {
    id: CloudProviderId;
    enabled?: boolean;
    includeInAutoPool?: boolean;
    maxConcurrency?: number;
  },
  baseDataDir?: string
): CloudProviderPublicStatus[] {
  const store = readStore(baseDataDir);
  const idx = store.entries.findIndex((e) => e.id === input.id);
  if (idx === -1) {
    throw new Error("Provider not found.");
  }
  const current = store.entries[idx];
  const meta = CLOUD_PROVIDER_BY_ID.get(input.id);

  const nextEntry: StoredCloudProviderEntry = {
    ...current,
    ...(typeof input.enabled === "boolean" ? { enabled: input.enabled } : {}),
    ...(typeof input.includeInAutoPool === "boolean"
      ? {
          includeInAutoPool:
            meta?.category === "paid" ? false : input.includeInAutoPool,
        }
      : {}),
    ...(typeof input.maxConcurrency === "number"
      ? {
          maxConcurrency: clampConcurrency(
            input.maxConcurrency,
            meta?.defaultConcurrency ?? 2
          ),
        }
      : {}),
  };

  const nextEntries = [...store.entries];
  nextEntries[idx] = nextEntry;
  writeStoreAtomic(
    {
      entries: nextEntries,
      autoOrder: buildEffectiveAutoOrder(nextEntries, store.autoOrder),
    },
    baseDataDir
  );
  return listCloudProviderPublicStatus(baseDataDir);
}

export function saveAutoProviderOrder(
  order: string[],
  baseDataDir?: string
): CloudProviderPublicStatus[] {
  const store = readStore(baseDataDir);
  const cleanOrder = order
    .map((v) => v.trim())
    .filter((v) => CLOUD_PROVIDER_ID_SET.has(v) || isCustomProviderId(v));
  writeStoreAtomic(
    {
      entries: store.entries,
      autoOrder: buildEffectiveAutoOrder(store.entries, cleanOrder),
    },
    baseDataDir
  );
  return listCloudProviderPublicStatus(baseDataDir);
}

export function removeCloudProviderConfig(
  id: CloudProviderId,
  baseDataDir?: string
): CloudProviderPublicStatus[] {
  const store = readStore(baseDataDir);
  const nextEntries = store.entries.filter((e) => e.id !== id);
  const nextOrder = store.autoOrder.filter((item) => item !== id);
  writeStoreAtomic(
    {
      entries: nextEntries,
      autoOrder: nextOrder,
    },
    baseDataDir
  );
  return listCloudProviderPublicStatus(baseDataDir);
}

interface RawPoolModel {
  id?: string;
  name?: string;
  context_window?: number | null;
  context_length?: number | null;
  supported_parameters?: string[];
}

function buildProviderModelHeaders(cfg: {
  id?: string;
  protocol: CustomProviderProtocol;
  apiKey: string;
  customHeaders?: Record<string, string>;
}): Record<string, string> {
  const headers: Record<string, string> = {};
  if (cfg.protocol === "anthropic") {
    headers["anthropic-version"] = "2023-06-01";
    if (cfg.apiKey) {
      headers["x-api-key"] = cfg.apiKey;
    }
  } else if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  if (cfg.id === "openrouter") {
    headers["HTTP-Referer"] = "https://bitter.ai";
    headers["X-Title"] = "Bitter AI";
  }
  if (cfg.customHeaders) {
    for (const [k, v] of Object.entries(cfg.customHeaders)) {
      headers[k] = v;
    }
  }
  return headers;
}

function extractCleanModelEntries(rawList: RawPoolModel[]): RawPoolModel[] {
  return rawList.filter((m) => {
    const id = typeof m.id === "string" ? m.id.trim() : "";
    if (!id) return false;
    return !/(?:embed|embedding|whisper|tts|audio|moderation|rerank|guard|bge-|e5-|dall-e|imagen|flux)/i.test(
      id
    );
  });
}

function filterOpenRouterFreeIds(ids: string[]): string[] {
  const freeOnly = ids.filter((id) => id === "openrouter/free" || id.includes(":free"));
  const out = freeOnly.length > 0 ? freeOnly : ids;
  return ["openrouter/free", ...out.filter((id) => id !== "openrouter/free")];
}

/**
 * Single one-shot detection of local 9Router at http://localhost:20128/v1.
 * No other ports scanned, no background polling, never auto-connects.
 */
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
    if (res.status === 401 || res.status === 403) {
      return { reachable: true, requiresKey: true, models: [] };
    }
    if (!res.ok) {
      return { reachable: false, requiresKey: false, models: [] };
    }
    const json = (await res.json().catch(() => ({}))) as {
      data?: RawPoolModel[];
      models?: RawPoolModel[];
    };
    const rawList = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : [];
    const cleaned = extractCleanModelEntries(rawList);
    const ids = Array.from(new Set(cleaned.map((m) => m.id!.trim())));
    return { reachable: true, requiresKey: false, models: ids };
  } catch {
    return { reachable: false, requiresKey: false, models: [] };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPresetModels(input: {
  id?: string;
  protocol?: CustomProviderProtocol;
  baseUrl: string;
  apiKey?: string;
  accountId?: string;
  customHeaders?: Record<string, string>;
}): Promise<{
  ok: boolean;
  status?: number;
  models: string[];
  message: string;
  errorCode?: "invalid_key" | "not_reachable" | "rate_limited" | "invalid_url" | "unknown";
}> {
  const protocol: CustomProviderProtocol =
    input.protocol === "anthropic" ? "anthropic" : "openai";

  let normalizedUrl = input.baseUrl.trim();
  if (input.id === "cloudflare" && input.accountId?.trim()) {
    normalizedUrl = buildCloudflareBaseUrl(input.accountId);
  }

  try {
    normalizedUrl = validateGatewayBaseUrl(normalizedUrl, protocol);
  } catch (err) {
    return {
      ok: false,
      models: [],
      errorCode: "invalid_url",
      message: err instanceof Error ? err.message : "Invalid URL",
    };
  }

  const endpoint =
    protocol === "anthropic"
      ? resolveAnthropicApiUrl(normalizedUrl, "/models")
      : `${normalizedUrl}/models`;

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

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          models: [],
          errorCode: "invalid_key",
          message: "Invalid key",
        };
      }
      if (res.status === 429) {
        return {
          ok: false,
          status: res.status,
          models: [],
          errorCode: "rate_limited",
          message: "Rate limited",
        };
      }
      const meta = input.id ? CLOUD_PROVIDER_BY_ID.get(input.id) : undefined;
      if ((res.status === 404 || res.status === 405) && meta && meta.curatedModels.length > 0) {
        return {
          ok: true,
          status: res.status,
          models: [...meta.curatedModels],
          message: `Connected · ${meta.curatedModels.length} models`,
        };
      }
      return {
        ok: false,
        status: res.status,
        models: [],
        errorCode: "unknown",
        message:
          res.status === 404 || res.status === 405
            ? "Endpoint has no /models list"
            : `Gateway error (${res.status})`,
      };
    }

    const json = (await res.json()) as {
      data?: RawPoolModel[];
      models?: RawPoolModel[];
    };
    const rawList = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : [];
    const cleaned = extractCleanModelEntries(rawList);
    let ids = Array.from(new Set(cleaned.map((m) => m.id!.trim())));
    if (input.id === "openrouter") {
      ids = filterOpenRouterFreeIds(ids);
    }

    return {
      ok: true,
      status: res.status,
      models: ids,
      message: `Connected · ${ids.length} model${ids.length === 1 ? "" : "s"}`,
    };
  } catch {
    return {
      ok: false,
      models: [],
      errorCode: "not_reachable",
      message: "Not reachable",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testCustomProviderConnection(input: {
  protocol: CustomProviderProtocol;
  baseUrl: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}): Promise<{
  ok: boolean;
  status?: number;
  models: string[];
  message: string;
}> {
  const res = await fetchPresetModels(input);
  return {
    ok: res.ok,
    status: res.status,
    models: res.models,
    message: res.message,
  };
}

export async function refreshStoredProviderModels(
  id: CloudProviderId,
  baseDataDir?: string
): Promise<{
  ok: boolean;
  count: number;
  message: string;
  providers: CloudProviderPublicStatus[];
}> {
  const cfg = listCloudProviderConfigs(baseDataDir).find((c) => c.id === id);
  if (!cfg) {
    throw new Error("Provider not found.");
  }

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
      store.entries[idx] = {
        ...store.entries[idx],
        lastFetchedModels: sanitizeModelIdList(fetched.models, 120),
      };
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
      /(?:r1|reasoner|thinking|reasoning|2\.5-pro|qwen3|glm-5|mimo-v2\.[56]-pro|minimax-m3|deepseek-v4|claude-(?:opus|sonnet)-4)/i.test(
        rawId
      ),
    available: true,
    executionStatus: "ready",
    providerId: cfg.id,
    providerName: cfg.name,
    providerTier: cfg.category,
    autoOrderIndex: cfg.autoOrderIndex,
    ...(exclude ? { excludeFromAutoPool: true } : {}),
  }));
}

async function fetchSingleProviderModels(
  cfg: MergedCloudProviderConfig
): Promise<AvailableModel[]> {
  const exclude = cfg.category === "paid" || !cfg.includeInAutoPool;
  const selectedSet =
    cfg.selectedModels.length > 0 ? new Set(cfg.selectedModels) : null;

  const endpoint =
    cfg.protocol === "anthropic"
      ? resolveAnthropicApiUrl(cfg.baseUrl, "/models")
      : `${cfg.baseUrl.replace(/\/+$/, "")}/models`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const headers = buildProviderModelHeaders({
      id: cfg.id,
      protocol: cfg.protocol,
      apiKey: cfg.apiKey,
      customHeaders: cfg.customHeaders,
    });

    const res = await fetch(endpoint, {
      headers,
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);

    if (!res.ok) {
      return buildFallbackModels(cfg);
    }

    const json = (await res.json()) as {
      data?: RawPoolModel[];
      models?: RawPoolModel[];
    };
    let rawList = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : [];

    rawList = extractCleanModelEntries(rawList);

    if (cfg.id === "openrouter") {
      const freeOnly = rawList.filter(
        (m) => m.id === "openrouter/free" || (m.id || "").includes(":free")
      );
      rawList = [
        { id: "openrouter/free", name: "OpenRouter Free (Auto)" },
        ...freeOnly.filter((m) => m.id !== "openrouter/free"),
      ];
    }

    const metaById = new Map<string, RawPoolModel>();
    for (const item of rawList) {
      if (item.id?.trim()) metaById.set(item.id.trim(), item);
    }

    const results: AvailableModel[] = [];
    const seen = new Set<string>();

    // First include selected or manual seed models preserving user choice
    const seedIds = cfg.isCustom
      ? selectedSet
        ? cfg.selectedModels
        : cfg.manualModels
      : selectedSet
        ? cfg.selectedModels
        : [];

    for (const rawId of seedIds) {
      if (seen.has(rawId)) continue;
      seen.add(rawId);
      const liveMeta = metaById.get(rawId);
      const params = Array.isArray(liveMeta?.supported_parameters)
        ? liveMeta.supported_parameters
        : null;
      results.push({
        id: formatNamespacedModelId(cfg.id, rawId),
        name: liveMeta?.name?.trim() || rawId,
        contextWindow:
          liveMeta?.context_window ?? liveMeta?.context_length ?? null,
        supportsTools: params ? params.includes("tools") : true,
        supportsReasoning:
          (params ? params.includes("reasoning_effort") : false) ||
          /(?:r1|thinking|reasoning|2\.5-pro|qwen3|glm-5|claude-(?:opus|sonnet)-4)/i.test(
            rawId
          ),
        available: true,
        executionStatus: "ready",
        providerId: cfg.id,
        providerName: cfg.name,
        providerTier: cfg.category,
        autoOrderIndex: cfg.autoOrderIndex,
        ...(exclude ? { excludeFromAutoPool: true } : {}),
      });
    }

    // If user didn't pin specific subset, include all discovered models
    if (!selectedSet) {
      for (const item of rawList) {
        const rawId = item.id!.trim();
        if (seen.has(rawId)) continue;
        seen.add(rawId);
        const params = Array.isArray(item.supported_parameters)
          ? item.supported_parameters
          : null;
        results.push({
          id: formatNamespacedModelId(cfg.id, rawId),
          name: item.name?.trim() || rawId,
          contextWindow: item.context_window ?? item.context_length ?? null,
          supportsTools: params ? params.includes("tools") : true,
          supportsReasoning:
            (params ? params.includes("reasoning_effort") : false) ||
            /(?:r1|thinking|reasoning|2\.5-pro|claude-(?:opus|sonnet)-4)/i.test(
              rawId
            ),
          available: true,
          executionStatus: "ready",
          providerId: cfg.id,
          providerName: cfg.name,
          providerTier: cfg.category,
          autoOrderIndex: cfg.autoOrderIndex,
          ...(exclude ? { excludeFromAutoPool: true } : {}),
        });
      }
    }

    return results.length > 0 ? results : buildFallbackModels(cfg);
  } catch {
    return buildFallbackModels(cfg);
  }
}

/**
 * Fetches live models (falling back to curated/manual/selected lists on timeout) in parallel
 * across all enabled local, free, paid, and custom gateways.
 */
export async function fetchCloudPoolModels(
  baseDataDir?: string
): Promise<AvailableModel[]> {
  const activeProviders = listCloudProviderConfigs(baseDataDir).filter(
    (p) => p.enabled && p.connected
  );
  if (activeProviders.length === 0) return [];

  const batches = await Promise.all(
    activeProviders.map((cfg) => fetchSingleProviderModels(cfg))
  );
  return batches.flat();
}
