import "server-only";

import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import type { AvailableModel } from "@/lib/models";

const execFileAsync = promisify(execFile);

export type LocalEngineKind = "ollama" | "lmstudio" | "llamacpp" | "atomic" | "custom";

export interface LocalEngineProbe {
  kind: LocalEngineKind;
  name: string;
  baseUrl: string;
  online: boolean;
  latencyMs: number;
  models: AvailableModel[];
  error?: string;
}

export interface LocalModelRecommendation {
  modelTag: string;
  label: string;
  minRamGb: number;
  purpose: string;
  pullCommand: string;
  fitsHardware: boolean;
}

export interface LocalLlmHubSnapshot {
  checkedAt: number;
  totalRamGb: number;
  cpuCores: number;
  engines: LocalEngineProbe[];
  models: AvailableModel[];
  recommendations: LocalModelRecommendation[];
}

export const LOCAL_ENGINE_ENDPOINTS: ReadonlyArray<{
  kind: LocalEngineKind;
  name: string;
  baseUrl: string;
  prefix: string;
}> = [
  { kind: "ollama", name: "Ollama (Local)", baseUrl: "http://127.0.0.1:11434/v1", prefix: "local-ollama" },
  { kind: "lmstudio", name: "LM Studio (Local)", baseUrl: "http://127.0.0.1:1234/v1", prefix: "local-lmstudio" },
  { kind: "llamacpp", name: "llama.cpp Server (Local)", baseUrl: "http://127.0.0.1:8080/v1", prefix: "local-llamacpp" },
  { kind: "atomic", name: "Atomic Chat API (Local)", baseUrl: "http://127.0.0.1:1337/v1", prefix: "local-atomic" },
];

export const LOCAL_MODEL_ID_RE = /^local-(ollama|lmstudio|llamacpp|atomic|custom)::(.+)$/i;

export function isLocalOfflineModelId(modelId: string): boolean {
  return LOCAL_MODEL_ID_RE.test((modelId || "").trim());
}

export function resolveLocalEngineEndpoint(
  modelId: string,
  customBaseUrl?: string
): { kind: LocalEngineKind; name: string; baseUrl: string; upstreamModel: string } | null {
  const m = LOCAL_MODEL_ID_RE.exec((modelId || "").trim());
  if (!m) return null;
  const kind = m[1].toLowerCase() as LocalEngineKind;
  const upstreamModel = m[2].trim();
  if (!upstreamModel) return null;
  if (kind === "custom") {
    const rawBase = (customBaseUrl || process.env.BITTER_LOCAL_LLM_URL || "http://127.0.0.1:11434/v1").replace(/\/+$/, "");
    const base = rawBase.endsWith("/v1") ? rawBase : `${rawBase}/v1`;
    return { kind: "custom", name: "Custom Local LLM", baseUrl: base, upstreamModel };
  }
  const found = LOCAL_ENGINE_ENDPOINTS.find((e) => e.kind === kind);
  if (!found) return null;
  return {
    kind: found.kind,
    name: found.name,
    baseUrl: found.baseUrl,
    upstreamModel,
  };
}

/**
 * Hardware-aware local open-weight coding model recommendations based on actual host RAM.
 */
export function getHardwareLocalModelRecommendations(totalRamGb?: number): LocalModelRecommendation[] {
  const ramGb =
    typeof totalRamGb === "number" && Number.isFinite(totalRamGb) && totalRamGb > 0
      ? totalRamGb
      : Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;

  const catalog: Array<Omit<LocalModelRecommendation, "fitsHardware">> = [
    {
      modelTag: "qwen2.5-coder:7b",
      label: "Qwen 2.5 Coder 7B (Q4)",
      minRamGb: 8,
      purpose: "Ultra-fast local autocomplete, quick edits & low-RAM laptops",
      pullCommand: "ollama pull qwen2.5-coder:7b",
    },
    {
      modelTag: "qwen2.5-coder:14b",
      label: "Qwen 2.5 Coder 14B (Q4)",
      minRamGb: 16,
      purpose: "Best coding accuracy-to-speed sweet spot for 16-24GB laptops",
      pullCommand: "ollama pull qwen2.5-coder:14b",
    },
    {
      modelTag: "deepseek-r1:14b",
      label: "DeepSeek R1 14B (Reasoning)",
      minRamGb: 16,
      purpose: "Offline step-by-step debugging & architectural reasoning",
      pullCommand: "ollama pull deepseek-r1:14b",
    },
    {
      modelTag: "qwen2.5-coder:32b",
      label: "Qwen 2.5 Coder 32B (Q4)",
      minRamGb: 32,
      purpose: "Near-frontier offline coding for 32GB+ workstations",
      pullCommand: "ollama pull qwen2.5-coder:32b",
    },
  ];

  return catalog.map((item) => ({
    ...item,
    fitsHardware: ramGb >= item.minRamGb - 1,
  }));
}

let cachedHubSnapshot: LocalLlmHubSnapshot | null = null;
const LOCAL_DISCOVERY_CACHE_MS = 30_000;

async function probeSingleLocalEngine(
  entry: { kind: LocalEngineKind; name: string; baseUrl: string; prefix: string },
  timeoutMs = 650
): Promise<LocalEngineProbe> {
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${entry.baseUrl}/models`, {
      signal: ac.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        kind: entry.kind,
        name: entry.name,
        baseUrl: entry.baseUrl,
        online: false,
        latencyMs: Date.now() - t0,
        models: [],
        error: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as {
      data?: Array<{ id?: string; name?: string; context_length?: number }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const raw = Array.isArray(json.data)
      ? json.data
      : Array.isArray(json.models)
        ? json.models
        : [];
    const models: AvailableModel[] = raw
      .map((m) => String(m?.id || m?.name || "").trim())
      .filter(Boolean)
      .slice(0, 40)
      .map((rawId) => ({
        id: `${entry.prefix}::${rawId}`,
        name: `${rawId} (${entry.name.replace(" (Local)", "")})`,
        contextWindow: 32_768,
        supportsTools: true,
        supportsReasoning: /r1|qwq|thinking|reason/i.test(rawId),
        available: true,
        executionStatus: "ready",
        providerId: entry.prefix,
        providerName: entry.name,
      }));
    return {
      kind: entry.kind,
      name: entry.name,
      baseUrl: entry.baseUrl,
      online: true,
      latencyMs: Date.now() - t0,
      models,
    };
  } catch (err) {
    return {
      kind: entry.kind,
      name: entry.name,
      baseUrl: entry.baseUrl,
      online: false,
      latencyMs: Date.now() - t0,
      models: [],
      error: err instanceof Error ? err.message : "Unreachable",
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Discovers all running local offline LLM engines on 127.0.0.1 in parallel (<650ms total),
 * cached for 30s so normal requests pay 0ms overhead.
 */
export async function discoverLocalOfflineLlms(options?: {
  forceRefresh?: boolean;
  customBaseUrl?: string;
  timeoutMs?: number;
}): Promise<LocalLlmHubSnapshot> {
  if (
    !options?.forceRefresh &&
    cachedHubSnapshot &&
    Date.now() - cachedHubSnapshot.checkedAt < LOCAL_DISCOVERY_CACHE_MS
  ) {
    return cachedHubSnapshot;
  }

  const targets: Array<{ kind: LocalEngineKind; name: string; baseUrl: string; prefix: string }> = [
    ...LOCAL_ENGINE_ENDPOINTS,
  ];
  const customUrl = (options?.customBaseUrl || process.env.BITTER_LOCAL_LLM_URL || "").trim().replace(/\/+$/, "");
  if (customUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(customUrl)) {
    const normalized = customUrl.endsWith("/v1") ? customUrl : `${customUrl}/v1`;
    if (!targets.some((t) => t.baseUrl === normalized)) {
      targets.push({
        kind: "custom",
        name: "Custom Local LLM",
        baseUrl: normalized,
        prefix: "local-custom",
      });
    }
  }

  const probes = await Promise.all(
    targets.map((t) => probeSingleLocalEngine(t, options?.timeoutMs ?? 650))
  );
  const models = probes.flatMap((p) => p.models);
  const totalRamGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const snapshot: LocalLlmHubSnapshot = {
    checkedAt: Date.now(),
    totalRamGb,
    cpuCores: os.cpus().length,
    engines: probes,
    models,
    recommendations: getHardwareLocalModelRecommendations(totalRamGb),
  };
  cachedHubSnapshot = snapshot;
  return snapshot;
}

export function clearLocalLlmDiscoveryCache(): void {
  cachedHubSnapshot = null;
}

/**
 * Enforces Strict Air-Gapped / Local-Only Privacy Mode:
 * Filters any model chain strictly to verified loopback local offline models (`local-*::`).
 */
export function filterModelChainForLocalPrivacy(
  chain: string[],
  discoveredLocalModels: AvailableModel[]
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of chain) {
    if (isLocalOfflineModelId(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const m of discoveredLocalModels) {
    if (isLocalOfflineModelId(m.id) && !seen.has(m.id)) {
      seen.add(m.id);
      out.push(m.id);
    }
  }
  return out;
}

/**
 * Optional 1-click Ollama model pull with strict tag validation (prevents command injection).
 */
export async function pullOllamaModelSafe(modelTag: string): Promise<{ ok: boolean; output: string }> {
  const clean = (modelTag || "").trim();
  if (!/^[a-zA-Z0-9._:/-]{2,80}$/.test(clean)) {
    return { ok: false, output: "Invalid Ollama model tag format." };
  }
  try {
    const { stdout, stderr } = await execFileAsync("ollama", ["pull", clean], {
      encoding: "utf8",
      timeout: 300_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    clearLocalLlmDiscoveryCache();
    return { ok: true, output: `${stdout || ""}\n${stderr || ""}`.trim().slice(-1000) || `Pulled ${clean}` };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      output: `${e.stderr || e.message || "Failed running ollama pull"}`.trim().slice(0, 400),
    };
  }
}
