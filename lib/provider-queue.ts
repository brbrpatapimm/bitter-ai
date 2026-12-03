import "server-only";

import { fingerprintSecret } from "@/lib/secret-crypto";

interface RateLimitBucket {
  providerId: string;
  keyFingerprint: string;
  retryAt: number;
  consecutiveHits: number;
  lastHitAt: number;
}

interface QueueWaiter {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  aborted: boolean;
  onAbortCleanup?: () => void;
}

interface ProviderQueueBucket {
  active: number;
  waiters: QueueWaiter[];
}

interface ProviderQueueGlobalState {
  rateLimits: Map<string, RateLimitBucket>;
  queues: Map<string, ProviderQueueBucket>;
}

const gQueue = globalThis as unknown as {
  __bitterProviderQueueState?: ProviderQueueGlobalState;
};

if (!gQueue.__bitterProviderQueueState) {
  gQueue.__bitterProviderQueueState = {
    rateLimits: new Map<string, RateLimitBucket>(),
    queues: new Map<string, ProviderQueueBucket>(),
  };
}

const queueState = gQueue.__bitterProviderQueueState;

function makeRateLimitKey(providerId: string, apiKey: string): string {
  return `${providerId}:${fingerprintSecret(apiKey)}`;
}

/**
 * Extracts `Retry-After` duration in milliseconds from OpenAI SDK or fetch errors.
 * Supports integer seconds and HTTP-date values, clamped to 1s..300s.
 */
export function parseRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const rec = err as {
    headers?: { get?: (k: string) => string | null } | Record<string, string | undefined>;
    response?: { headers?: { get?: (k: string) => string | null } | Record<string, string | undefined> };
  };

  const headersObj = rec.headers ?? rec.response?.headers;
  if (!headersObj) return null;

  let rawVal: string | null | undefined = null;
  if (typeof (headersObj as { get?: unknown }).get === "function") {
    const getter = (headersObj as { get: (k: string) => string | null }).get.bind(headersObj);
    rawVal = getter("retry-after") ?? getter("Retry-After");
  } else {
    const map = headersObj as Record<string, string | undefined>;
    rawVal = map["retry-after"] ?? map["Retry-After"];
  }

  if (!rawVal || typeof rawVal !== "string") return null;
  const clean = rawVal.trim();
  if (!clean) return null;

  const asSeconds = Number(clean);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.max(1_000, Math.min(300_000, Math.round(asSeconds * 1_000)));
  }

  const parsedDate = Date.parse(clean);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) {
      return Math.max(1_000, Math.min(300_000, delta));
    }
  }

  return null;
}

/**
 * Records a 429/rate-limit event scoped strictly to `(providerId, apiKey)`.
 * Uses `Retry-After` when present, otherwise exponential backoff with jitter.
 */
export function recordProviderRateLimit(
  providerId: string,
  apiKey: string,
  retryAfterMs?: number | null
): { retryAt: number; waitMs: number; consecutiveHits: number } {
  const key = makeRateLimitKey(providerId, apiKey);
  const now = Date.now();
  const prev = queueState.rateLimits.get(key);
  const withinWindow = prev && now - prev.lastHitAt < 180_000;
  const consecutiveHits = withinWindow ? prev.consecutiveHits + 1 : 1;

  let waitMs: number;
  if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    const jitter = Math.min(1_500, Math.round(retryAfterMs * 0.15 * Math.random()));
    waitMs = Math.max(1_000, Math.min(300_000, retryAfterMs + jitter));
  } else {
    const baseMs = Math.min(120_000, 15_000 * Math.pow(2, Math.min(4, consecutiveHits - 1)));
    const jitterFactor = 0.8 + Math.random() * 0.4;
    waitMs = Math.max(2_000, Math.min(180_000, Math.round(baseMs * jitterFactor)));
  }

  const retryAt = now + waitMs;
  queueState.rateLimits.set(key, {
    providerId,
    keyFingerprint: fingerprintSecret(apiKey),
    retryAt,
    consecutiveHits,
    lastHitAt: now,
  });

  return { retryAt, waitMs, consecutiveHits };
}

export function getProviderRateLimitState(
  providerId: string,
  apiKey: string
): { limited: boolean; remainingMs: number; retryAt: number } {
  const key = makeRateLimitKey(providerId, apiKey);
  const bucket = queueState.rateLimits.get(key);
  if (!bucket) return { limited: false, remainingMs: 0, retryAt: 0 };

  const now = Date.now();
  if (now >= bucket.retryAt) {
    queueState.rateLimits.delete(key);
    return { limited: false, remainingMs: 0, retryAt: 0 };
  }

  return {
    limited: true,
    remainingMs: bucket.retryAt - now,
    retryAt: bucket.retryAt,
  };
}

export function clearProviderRateLimit(providerId: string, apiKey: string): void {
  queueState.rateLimits.delete(makeRateLimitKey(providerId, apiKey));
}

export function isProviderCurrentlyRateLimited(providerId: string): boolean {
  const now = Date.now();
  let limited = false;
  for (const [key, bucket] of queueState.rateLimits.entries()) {
    if (now >= bucket.retryAt) {
      queueState.rateLimits.delete(key);
      continue;
    }
    if (bucket.providerId === providerId) {
      limited = true;
    }
  }
  return limited;
}

export function listRateLimitedProviderIds(): Set<string> {
  const now = Date.now();
  const out = new Set<string>();
  for (const [key, bucket] of queueState.rateLimits.entries()) {
    if (now >= bucket.retryAt) {
      queueState.rateLimits.delete(key);
      continue;
    }
    out.add(bucket.providerId);
  }
  return out;
}

function getOrCreateQueueBucket(providerId: string): ProviderQueueBucket {
  let bucket = queueState.queues.get(providerId);
  if (!bucket) {
    bucket = { active: 0, waiters: [] };
    queueState.queues.set(providerId, bucket);
  }
  return bucket;
}

function makeAbortError(): Error {
  const err = new Error("Request aborted while waiting for provider slot");
  err.name = "AbortError";
  return err;
}

function createSlotRelease(providerId: string, bucket: ProviderQueueBucket): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    bucket.active = Math.max(0, bucket.active - 1);

    // FIFO hand-off to next non-aborted waiter without starving queued conversations
    while (bucket.waiters.length > 0) {
      const next = bucket.waiters.shift()!;
      next.onAbortCleanup?.();
      if (next.aborted) continue;
      bucket.active += 1;
      next.resolve(createSlotRelease(providerId, bucket));
      return;
    }
  };
}

/**
 * Acquires a shared per-provider concurrency slot using a fair FIFO queue.
 * Multiple parallel conversations share the cap safely without starving or leaking slots on abort.
 */
export function acquireProviderSlot(
  providerId: string,
  options?: {
    maxConcurrency?: number;
    signal?: AbortSignal;
    onWait?: (position: number) => void;
  }
): Promise<() => void> {
  const cap = Math.max(1, Math.min(16, Math.floor(options?.maxConcurrency ?? 2)));
  const signal = options?.signal;

  if (signal?.aborted) {
    return Promise.reject(makeAbortError());
  }

  const bucket = getOrCreateQueueBucket(providerId);
  if (bucket.active < cap) {
    bucket.active += 1;
    return Promise.resolve(createSlotRelease(providerId, bucket));
  }

  const queuePos = bucket.waiters.filter((w) => !w.aborted).length + 1;
  options?.onWait?.(queuePos);

  return new Promise<() => void>((resolve, reject) => {
    const waiter: QueueWaiter = {
      resolve,
      reject,
      aborted: false,
    };

    if (signal) {
      const onAbort = () => {
        if (waiter.aborted) return;
        waiter.aborted = true;
        const idx = bucket.waiters.indexOf(waiter);
        if (idx >= 0) {
          bucket.waiters.splice(idx, 1);
        }
        reject(makeAbortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      waiter.onAbortCleanup = () => signal.removeEventListener("abort", onAbort);
    }

    bucket.waiters.push(waiter);
  });
}

export function getProviderQueueSnapshot(providerId: string): {
  active: number;
  queued: number;
} {
  const bucket = queueState.queues.get(providerId);
  if (!bucket) return { active: 0, queued: 0 };
  return {
    active: bucket.active,
    queued: bucket.waiters.filter((w) => !w.aborted).length,
  };
}
