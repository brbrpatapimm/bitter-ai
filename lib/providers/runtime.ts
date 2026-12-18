import "server-only";

import crypto from "node:crypto";
import type {
  AgyLoginRuntimeState,
  AgyModelEntry,
  PendingPkceSession,
} from "./types";

export const BITTER_AGY_APP_DATA_DIR = "bitter-ai-agy";
export const AGY_MODELS_CACHE_TTL_MS = 5 * 60_000;
export const VERSION_CACHE_TTL_MS = 120_000;

export const FALLBACK_AGY_MODELS: AgyModelEntry[] = [
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" },
  { id: "gemini-4-carbon-high", label: "Gemini 4 Carbon (High)" },
  { id: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" },
  { id: "gemini-pro-orchestrator-neon", label: "Gemini Pro Orchestrator (Neon)" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
];

const globalForOAuth = globalThis as unknown as {
  __bitterProviderOAuthPending?: Map<string, PendingPkceSession>;
  __bitterAgyLoginState?: AgyLoginRuntimeState;
};

const versionCache = new Map<string, { version: string | null; checkedAt: number }>();
let agyModelsCache: { models: AgyModelEntry[]; fetchedAt: number } | null = null;
let agyModelsInFlight: Promise<AgyModelEntry[]> | null = null;

export function getAgyLoginRuntime(): AgyLoginRuntimeState {
  if (!globalForOAuth.__bitterAgyLoginState) {
    globalForOAuth.__bitterAgyLoginState = { active: false, status: "idle", child: null };
  }
  return globalForOAuth.__bitterAgyLoginState;
}

export function getPendingOAuthMap(): Map<string, PendingPkceSession> {
  if (!globalForOAuth.__bitterProviderOAuthPending) {
    globalForOAuth.__bitterProviderOAuthPending = new Map();
  }
  const map = globalForOAuth.__bitterProviderOAuthPending;
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (now - v.createdAt > 10 * 60_000) {
      map.delete(k);
    }
  }
  return map;
}

export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
  state: string;
} {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto
    .createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  const state = crypto.randomBytes(18).toString("base64url");
  return { codeVerifier, codeChallenge, state };
}

export function getCachedCliVersion(providerId: string): string | null {
  const hit = versionCache.get(providerId);
  if (!hit) return null;
  if (Date.now() - hit.checkedAt > VERSION_CACHE_TTL_MS) return null;
  return hit.version;
}

export function setCachedCliVersion(providerId: string, version: string | null): void {
  versionCache.set(providerId, { version, checkedAt: Date.now() });
}

export function clearCachedCliVersion(providerId: string): void {
  versionCache.delete(providerId);
}

export function getAgyModelsCache(): { models: AgyModelEntry[]; fetchedAt: number } | null {
  return agyModelsCache;
}

export function setAgyModelsCache(models: AgyModelEntry[]): void {
  agyModelsCache = { models, fetchedAt: Date.now() };
}

export function clearAgyModelsCache(): void {
  agyModelsCache = null;
}

export function getAgyModelsInFlight(): Promise<AgyModelEntry[]> | null {
  return agyModelsInFlight;
}

export function setAgyModelsInFlight(task: Promise<AgyModelEntry[]> | null): void {
  agyModelsInFlight = task;
}
