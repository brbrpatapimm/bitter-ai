import crypto from "node:crypto";

export interface PrefixCacheCheckResult {
  hash: string;
  hit: boolean;
  stabilityRatio: number;
  totalChecks: number;
}

export interface PrefixCacheStats {
  totalChecks: number;
  hits: number;
  misses: number;
  stabilityRatio: number;
  trackedSessions: number;
}

const MAX_TRACKED_SESSIONS = 200;
const lastHashBySession = new Map<string, string>();
let totalChecks = 0;
let totalHits = 0;
let totalMisses = 0;

export function computePrefixHash(staticPrefix: string): string {
  return crypto.createHash("sha256").update(staticPrefix).digest("hex").slice(0, 16);
}

/**
 * Records Zone-A static prefix stability across turns for prompt-prefix cache telemetry.
 * First turn for a session initializes its baseline hash (neither penalized as drift nor counted as a cache hit).
 */
export function recordPrefixCacheCheck(
  sessionKey: string,
  staticPrefix: string
): PrefixCacheCheckResult {
  const key = (sessionKey || "default").trim() || "default";
  const hash = computePrefixHash(staticPrefix);
  const prev = lastHashBySession.get(key);
  let hit = false;

  if (prev !== undefined) {
    totalChecks += 1;
    if (prev === hash) {
      hit = true;
      totalHits += 1;
    } else {
      totalMisses += 1;
    }
  }

  lastHashBySession.set(key, hash);
  if (lastHashBySession.size > MAX_TRACKED_SESSIONS) {
    const oldestKey = lastHashBySession.keys().next().value;
    if (oldestKey !== undefined) lastHashBySession.delete(oldestKey);
  }

  const stabilityRatio = totalChecks > 0 ? Number((totalHits / totalChecks).toFixed(4)) : 1;
  return { hash, hit, stabilityRatio, totalChecks };
}

export function getPrefixCacheStats(): PrefixCacheStats {
  return {
    totalChecks,
    hits: totalHits,
    misses: totalMisses,
    stabilityRatio: totalChecks > 0 ? Number((totalHits / totalChecks).toFixed(4)) : 1,
    trackedSessions: lastHashBySession.size,
  };
}

export function resetPrefixCacheStats(): void {
  lastHashBySession.clear();
  totalChecks = 0;
  totalHits = 0;
  totalMisses = 0;
}
