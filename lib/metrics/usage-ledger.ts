/** Integer minor unit: 1_000_000 micro-units = 1.00 major currency unit (e.g. $1.00 USD). */
export const MICRO_UNITS_PER_MAJOR = 1_000_000;

export interface PricingRateEntry {
  modelId: string;
  currency: string;
  pricingVersion: string;
  effectiveFrom: string;
  source: string;
  inputPer1MMicro: number;
  cachedInputPer1MMicro: number;
  outputPer1MMicro: number;
}

export interface ProviderUsageEvent {
  requestId: string;
  providerRequestId?: string | null;
  taskId: string;
  attempt: number;
  childId?: string | null;
  agentRole?: string;
  taskSucceeded?: boolean;
  modelRequested: string;
  modelActual: string;
  fallbackReason?: string | null;
  cacheHit: boolean;
  inputTokens?: number | null;
  cachedInputTokens?: number | null;
  /** When false, cachedInputTokens is additive (Anthropic style) and is folded into total inputTokens without double counting. Default true (OpenAI inclusive style). */
  cachedInputInclusive?: boolean;
  outputTokens?: number | null;
  waitMs: number;
  activeMs: number;
  currency?: string | null;
  pricingVersion?: string | null;
  pricingSource?: string | null;
  source?: "server_producer" | "api_ingestion";
  revision: number;
  isCorrection?: boolean;
  compactionBeforeChars?: number | null;
  compactionAfterChars?: number | null;
  retainedConstraintsCount?: number | null;
  budgetRemainingChars?: number | null;
  recordedAt: number;
}

export interface ReconciledUsageRow {
  requestId: string;
  taskId: string;
  attempt: number;
  childId: string | null;
  agentRole: string;
  modelRequested: string;
  modelActual: string;
  fallbackReason: string | null;
  cacheHit: boolean;
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  currency: string | null;
  costMicro: number | null;
  costStatus: "exact" | "unknown_rate" | "partial_usage";
  revision: number;
  isCorrection: boolean;
  waitMs: number;
  activeMs: number;
}

export interface UsageLedgerSummary {
  totalLogicalRequests: number;
  duplicateEventsIgnored: number;
  correctionsApplied: number;
  retryCount: number;
  cacheHits: number;
  fallbackCount: number;
  unknownCostCount: number;
  partialUsageCount: number;
  /** Strictly separated per ISO currency — NEVER sums across different currencies. */
  totalsByCurrencyMicro: Record<string, number>;
  costPerSuccessfulTaskByCurrencyMicro: Record<string, number | null>;
  medianCostByCurrencyMicro: Record<string, number | null>;
  p95CostByCurrencyMicro: Record<string, number | null>;
  fallbacks: Array<{
    requestId: string;
    modelRequested: string;
    modelActual: string;
    reason: string;
  }>;
  compactionEvents: Array<{
    requestId: string;
    beforeChars: number;
    afterChars: number;
    retainedConstraintsCount: number;
    budgetRemainingChars: number | null;
  }>;
  byAgent: Record<string, { requests: number; totalsByCurrencyMicro: Record<string, number>; unknownCostCount: number }>;
  rows: ReconciledUsageRow[];
}

export const DEFAULT_FIXTURE_PRICING_TABLE: ReadonlyArray<PricingRateEntry> = [
  {
    modelId: "fixture/planner-v1",
    currency: "USD",
    pricingVersion: "2026-12-01",
    effectiveFrom: "2026-12-01T00:00:00Z",
    source: "fixture-ledger",
    inputPer1MMicro: 2_000_000,
    cachedInputPer1MMicro: 500_000,
    outputPer1MMicro: 8_000_000,
  },
  {
    modelId: "fixture/executor-v1",
    currency: "USD",
    pricingVersion: "2026-12-01",
    effectiveFrom: "2026-12-01T00:00:00Z",
    source: "fixture-ledger",
    inputPer1MMicro: 1_000_000,
    cachedInputPer1MMicro: 250_000,
    outputPer1MMicro: 4_000_000,
  },
  {
    modelId: "fixture/eu-model-v1",
    currency: "EUR",
    pricingVersion: "2026-12-01",
    effectiveFrom: "2026-12-01T00:00:00Z",
    source: "fixture-ledger-eu",
    inputPer1MMicro: 1_500_000,
    cachedInputPer1MMicro: 300_000,
    outputPer1MMicro: 5_000_000,
  },
  {
    modelId: "gemini-fixture",
    currency: "USD",
    pricingVersion: "2026-12-01",
    effectiveFrom: "2026-12-01T00:00:00Z",
    source: "fixture-ledger",
    inputPer1MMicro: 1_000_000,
    cachedInputPer1MMicro: 250_000,
    outputPer1MMicro: 4_000_000,
  },
];

export function formatMicroCurrency(micro: number | null, currency: string | null): string {
  if (micro === null || !currency) return "unknown";
  const amount = micro / MICRO_UNITS_PER_MAJOR;
  return `${currency} ${amount.toFixed(4)}`;
}

function computeIntegerCostMicro(
  ev: ProviderUsageEvent,
  rate: PricingRateEntry | undefined
): { costMicro: number | null; currency: string | null; status: ReconciledUsageRow["costStatus"] } {
  const hasInput = typeof ev.inputTokens === "number" && Number.isFinite(ev.inputTokens);
  const hasOutput = typeof ev.outputTokens === "number" && Number.isFinite(ev.outputTokens);
  if (!hasInput || !hasOutput) {
    return { costMicro: null, currency: ev.currency ?? rate?.currency ?? null, status: "partial_usage" };
  }
  if (!rate) {
    return { costMicro: null, currency: ev.currency ?? null, status: "unknown_rate" };
  }
  const rawInput = Math.max(0, Math.floor(ev.inputTokens!));
  const rawCached = Math.max(0, Math.floor(ev.cachedInputTokens ?? 0));
  const inclusive = ev.cachedInputInclusive !== false;
  const cachedTokens = inclusive ? Math.min(rawInput, rawCached) : rawCached;
  const uncachedTokens = inclusive ? Math.max(0, rawInput - cachedTokens) : rawInput;
  const outputTokens = Math.max(0, Math.floor(ev.outputTokens!));

  const rawMicro =
    (uncachedTokens * rate.inputPer1MMicro +
      cachedTokens * rate.cachedInputPer1MMicro +
      outputTokens * rate.outputPer1MMicro) /
    1_000_000;
  return { costMicro: Math.round(rawMicro), currency: rate.currency, status: "exact" };
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

export function reconcileUsageLedger(
  events: ReadonlyArray<ProviderUsageEvent>,
  pricingTable: ReadonlyArray<PricingRateEntry> = DEFAULT_FIXTURE_PRICING_TABLE
): UsageLedgerSummary {
  const rateMap = new Map<string, PricingRateEntry>();
  for (const r of pricingTable) {
    rateMap.set(`${r.modelId}|${r.currency}|${r.pricingVersion}`, r);
    if (!rateMap.has(r.modelId)) rateMap.set(r.modelId, r);
  }

  const byRequestId = new Map<string, ProviderUsageEvent>();
  let duplicateEventsIgnored = 0;
  let correctionsApplied = 0;

  for (const ev of events) {
    const existing = byRequestId.get(ev.requestId);
    if (!existing) {
      byRequestId.set(ev.requestId, ev);
      continue;
    }
    if (
      ev.revision > existing.revision ||
      (ev.isCorrection && ev.revision === existing.revision && !existing.isCorrection)
    ) {
      byRequestId.set(ev.requestId, ev);
      correctionsApplied += 1;
    } else {
      duplicateEventsIgnored += 1;
    }
  }

  const totalsByCurrencyMicro: Record<string, number> = {};
  const valuesByCurrency = new Map<string, number[]>();
  const successfulTasks = new Set<string>();
  const byAgent: UsageLedgerSummary["byAgent"] = {};
  const fallbacks: UsageLedgerSummary["fallbacks"] = [];
  const compactionEvents: UsageLedgerSummary["compactionEvents"] = [];
  const rows: ReconciledUsageRow[] = [];

  let retryCount = 0;
  let cacheHits = 0;
  let fallbackCount = 0;
  let unknownCostCount = 0;
  let partialUsageCount = 0;

  for (const ev of byRequestId.values()) {
    if (ev.taskSucceeded) successfulTasks.add(ev.taskId);
    if (ev.attempt > 1) retryCount += 1;
    if (ev.cacheHit || (ev.cachedInputTokens ?? 0) > 0) cacheHits += 1;
    if (ev.modelActual !== ev.modelRequested || ev.fallbackReason) {
      fallbackCount += 1;
      fallbacks.push({
        requestId: ev.requestId,
        modelRequested: ev.modelRequested,
        modelActual: ev.modelActual,
        reason: ev.fallbackReason || "provider_fallback",
      });
    }
    if (
      typeof ev.compactionBeforeChars === "number" &&
      typeof ev.compactionAfterChars === "number"
    ) {
      compactionEvents.push({
        requestId: ev.requestId,
        beforeChars: ev.compactionBeforeChars,
        afterChars: ev.compactionAfterChars,
        retainedConstraintsCount: ev.retainedConstraintsCount ?? 0,
        budgetRemainingChars: ev.budgetRemainingChars ?? null,
      });
    }

    const keyedRate = ev.currency && ev.pricingVersion
      ? rateMap.get(`${ev.modelActual}|${ev.currency}|${ev.pricingVersion}`)
      : undefined;
    const rate = keyedRate ?? (ev.currency ? undefined : rateMap.get(ev.modelActual));
    const cost = computeIntegerCostMicro(ev, rate);
    if (cost.status === "unknown_rate") unknownCostCount += 1;
    if (cost.status === "partial_usage") partialUsageCount += 1;

    const agentRole = ev.agentRole || (ev.childId ? `child:${ev.childId}` : "primary");
    const agentBucket = (byAgent[agentRole] ??= { requests: 0, totalsByCurrencyMicro: {}, unknownCostCount: 0 });
    agentBucket.requests += 1;

    if (cost.costMicro !== null && cost.currency) {
      totalsByCurrencyMicro[cost.currency] = (totalsByCurrencyMicro[cost.currency] ?? 0) + cost.costMicro;
      agentBucket.totalsByCurrencyMicro[cost.currency] =
        (agentBucket.totalsByCurrencyMicro[cost.currency] ?? 0) + cost.costMicro;
      const arr = valuesByCurrency.get(cost.currency) ?? [];
      arr.push(cost.costMicro);
      valuesByCurrency.set(cost.currency, arr);
    } else {
      agentBucket.unknownCostCount += 1;
    }

    rows.push({
      requestId: ev.requestId,
      taskId: ev.taskId,
      attempt: ev.attempt,
      childId: ev.childId ?? null,
      agentRole,
      modelRequested: ev.modelRequested,
      modelActual: ev.modelActual,
      fallbackReason: ev.fallbackReason ?? null,
      cacheHit: ev.cacheHit,
      inputTokens: ev.inputTokens ?? null,
      cachedInputTokens: ev.cachedInputTokens ?? null,
      outputTokens: ev.outputTokens ?? null,
      currency: cost.currency,
      costMicro: cost.costMicro,
      costStatus: cost.status,
      revision: ev.revision,
      isCorrection: Boolean(ev.isCorrection),
      waitMs: ev.waitMs,
      activeMs: ev.activeMs,
    });
  }

  const costPerSuccessfulTaskByCurrencyMicro: Record<string, number | null> = {};
  const medianCostByCurrencyMicro: Record<string, number | null> = {};
  const p95CostByCurrencyMicro: Record<string, number | null> = {};
  for (const [currency, totalMicro] of Object.entries(totalsByCurrencyMicro)) {
    const sorted = (valuesByCurrency.get(currency) ?? []).sort((a, b) => a - b);
    costPerSuccessfulTaskByCurrencyMicro[currency] =
      successfulTasks.size > 0 ? Math.round(totalMicro / successfulTasks.size) : null;
    medianCostByCurrencyMicro[currency] = percentile(sorted, 0.5);
    p95CostByCurrencyMicro[currency] = percentile(sorted, 0.95);
  }

  return {
    totalLogicalRequests: byRequestId.size,
    duplicateEventsIgnored,
    correctionsApplied,
    retryCount,
    cacheHits,
    fallbackCount,
    unknownCostCount,
    partialUsageCount,
    totalsByCurrencyMicro,
    costPerSuccessfulTaskByCurrencyMicro,
    medianCostByCurrencyMicro,
    p95CostByCurrencyMicro,
    fallbacks,
    compactionEvents,
    byAgent,
    rows,
  };
}
