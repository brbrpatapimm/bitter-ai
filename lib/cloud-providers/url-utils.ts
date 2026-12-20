import "server-only";
import { CLOUD_PROVIDER_ID_SET } from "./catalog";
import type { CloudProviderId, CustomCloudProviderId, CustomProviderProtocol } from "./types";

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

export function resolveAnthropicApiUrl(baseUrl: string, suffix: "/messages" | "/models"): string {
  const clean = normalizeCustomBaseUrl(baseUrl, "anthropic");
  return /\/v1$/i.test(clean) ? `${clean}${suffix}` : `${clean}/v1${suffix}`;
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
  if (parsed.protocol === "https:") return normalized;
  if (parsed.protocol === "http:" && isLocalhostUrl(normalized)) return normalized;
  throw new Error("Use https:// for remote URLs");
}

export function buildCloudflareBaseUrl(accountId: string): string {
  const cleanId = (accountId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  if (!cleanId) throw new Error("Account ID is required.");
  return `https://api.cloudflare.com/client/v4/accounts/${cleanId}/ai/v1`;
}

export function sanitizeModelIdList(raw: unknown, maxItems = 120): string[] {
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

export function sanitizeCustomHeaders(raw: unknown): Record<string, string> | undefined {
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

export function clampConcurrency(val: unknown, fallback: number): number {
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.max(1, Math.min(16, Math.floor(num)));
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
      return { providerId: candidate as CloudProviderId, rawModelId: modelId.slice(idx + 2) };
    }
  }
  return { providerId: "freellmapi", rawModelId: modelId };
}
