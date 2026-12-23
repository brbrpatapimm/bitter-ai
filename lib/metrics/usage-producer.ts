import "server-only";

import { randomUUID } from "node:crypto";
import type { ProviderUsageEvent, UsageLedgerSummary } from "@/lib/metrics/usage-ledger";
import { upsertUsageLedgerEvent } from "@/lib/metrics/usage-ledger-store";
import type { TeamBudgetSnapshot } from "@/lib/subagents/team-budget";

export interface RawProviderUsagePayload {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  input_tokens?: number | null;
  output_tokens?: number | null;
  cached_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  prompt_tokens_details?: {
    cached_tokens?: number | null;
  } | null;
}

export interface NormalizedProviderUsage {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  cacheHit: boolean;
  cachedInputInclusive: boolean;
}

/**
 * Normalizes heterogeneous provider usage shapes into a single unambiguous token contract:
 * - OpenAI/Gemini style (`prompt_tokens` + `prompt_tokens_details.cached_tokens`): cached tokens are INCLUSIVE of `inputTokens`.
 * - Anthropic style (`input_tokens` + `cache_read_input_tokens`): cached tokens are ADDITIVE and folded into total `inputTokens` once so they are never double-counted.
 * - Missing or incomplete usage stays `null` (reported as `partial_usage`), NEVER fabricated as `0`.
 */
export function normalizeProviderUsage(
  raw: RawProviderUsagePayload | null | undefined
): NormalizedProviderUsage {
  if (!raw || typeof raw !== "object") {
    return {
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      cacheHit: false,
      cachedInputInclusive: true,
    };
  }

  const hasOpenAiShape = typeof raw.prompt_tokens === "number" || typeof raw.completion_tokens === "number";
  if (hasOpenAiShape) {
    const inputTokens =
      typeof raw.prompt_tokens === "number" && Number.isFinite(raw.prompt_tokens)
        ? Math.max(0, Math.floor(raw.prompt_tokens))
        : null;
    const outputTokens =
      typeof raw.completion_tokens === "number" && Number.isFinite(raw.completion_tokens)
        ? Math.max(0, Math.floor(raw.completion_tokens))
        : null;
    const rawCached =
      typeof raw.prompt_tokens_details?.cached_tokens === "number"
        ? raw.prompt_tokens_details.cached_tokens
        : typeof raw.cached_tokens === "number"
          ? raw.cached_tokens
          : null;
    const cachedInputTokens =
      rawCached !== null && Number.isFinite(rawCached)
        ? Math.max(0, inputTokens !== null ? Math.min(inputTokens, Math.floor(rawCached)) : Math.floor(rawCached))
        : null;
    return {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      cacheHit: (cachedInputTokens ?? 0) > 0,
      cachedInputInclusive: true,
    };
  }

  const baseInput =
    typeof raw.input_tokens === "number" && Number.isFinite(raw.input_tokens)
      ? Math.max(0, Math.floor(raw.input_tokens))
      : null;
  const cacheRead =
    typeof raw.cache_read_input_tokens === "number" && Number.isFinite(raw.cache_read_input_tokens)
      ? Math.max(0, Math.floor(raw.cache_read_input_tokens))
      : null;
  const outputTokens =
    typeof raw.output_tokens === "number" && Number.isFinite(raw.output_tokens)
      ? Math.max(0, Math.floor(raw.output_tokens))
      : null;
  const totalInput =
    baseInput !== null ? baseInput + (cacheRead ?? 0) : cacheRead !== null ? cacheRead : null;

  return {
    inputTokens: totalInput,
    cachedInputTokens: cacheRead,
    outputTokens,
    cacheHit: (cacheRead ?? 0) > 0,
    cachedInputInclusive: true,
  };
}

export interface UsageProducerContext {
  ownerId: string;
  workspaceRoot: string;
  taskId: string;
  agentRole?: string;
  childId?: string | null;
  baseDataDir?: string;
}

export function createPhysicalRequestId(prefix: "parentreq" | "subreq" = "parentreq"): string {
  return `${prefix}_${randomUUID().slice(0, 12)}`;
}

export function recordProviderUsageFromCall(params: {
  ctx: UsageProducerContext;
  requestId: string;
  providerRequestId?: string | null;
  attempt: number;
  modelRequested: string;
  modelActual: string;
  fallbackReason?: string | null;
  rawUsage?: RawProviderUsagePayload | null;
  waitMs: number;
  activeMs: number;
  taskSucceeded?: boolean;
  currency?: string | null;
  pricingVersion?: string | null;
  pricingSource?: string | null;
  revision?: number;
  isCorrection?: boolean;
  recordedAt?: number;
}): { ok: boolean; action?: "inserted" | "corrected" | "duplicate_ignored"; event?: ProviderUsageEvent } {
  if (!params.ctx.workspaceRoot?.trim() || !params.ctx.ownerId?.trim()) {
    return { ok: false };
  }
  const normalized = normalizeProviderUsage(params.rawUsage);
  const event: ProviderUsageEvent = {
    requestId: params.requestId.trim(),
    providerRequestId: params.providerRequestId ?? null,
    taskId: params.ctx.taskId.trim(),
    attempt: Math.max(1, Math.floor(params.attempt || 1)),
    childId: params.ctx.childId ?? null,
    agentRole: params.ctx.agentRole ?? (params.ctx.childId ? "subagent" : "parent"),
    taskSucceeded: Boolean(params.taskSucceeded),
    modelRequested: params.modelRequested,
    modelActual: params.modelActual,
    fallbackReason: params.fallbackReason ?? null,
    cacheHit: normalized.cacheHit,
    inputTokens: normalized.inputTokens,
    cachedInputTokens: normalized.cachedInputTokens,
    cachedInputInclusive: normalized.cachedInputInclusive,
    outputTokens: normalized.outputTokens,
    waitMs: Math.max(0, Math.floor(params.waitMs || 0)),
    activeMs: Math.max(0, Math.floor(params.activeMs || 0)),
    currency: params.currency ?? null,
    pricingVersion: params.pricingVersion ?? null,
    pricingSource: params.pricingSource ?? null,
    source: "server_producer",
    revision: Math.max(1, Math.floor(params.revision ?? 1)),
    isCorrection: Boolean(params.isCorrection),
    recordedAt: params.recordedAt ?? Date.now(),
  };

  try {
    const res = upsertUsageLedgerEvent({
      ownerId: params.ctx.ownerId,
      workspaceRoot: params.ctx.workspaceRoot,
      event,
      baseDataDir: params.ctx.baseDataDir,
    });
    return { ok: true, action: res.action, event };
  } catch {
    return { ok: false };
  }
}

export interface BudgetReconciliationReport {
  matchedRequestIds: string[];
  missingInLedger: string[];
  extraInLedger: string[];
  ledgerChildTokens: number;
  budgetChildTokens: number;
  reconciled: boolean;
}

export function reconcileLedgerWithTeamBudget(
  ledger: UsageLedgerSummary,
  budget: TeamBudgetSnapshot
): BudgetReconciliationReport {
  const ledgerByReq = new Map(ledger.rows.map((r) => [r.requestId, r]));
  const budgetReqIds = new Set(budget.usageRecords.map((e) => e.publicRequestId));
  const matchedRequestIds: string[] = [];
  const missingInLedger: string[] = [];
  const extraInLedger: string[] = [];

  for (const id of budgetReqIds) {
    if (ledgerByReq.has(id)) matchedRequestIds.push(id);
    else missingInLedger.push(id);
  }
  for (const r of ledger.rows) {
    if (r.childId && !budgetReqIds.has(r.requestId)) {
      extraInLedger.push(r.requestId);
    }
  }

  let ledgerChildTokens = 0;
  for (const r of ledger.rows) {
    if (r.childId && r.inputTokens !== null && r.outputTokens !== null) {
      ledgerChildTokens += r.inputTokens + r.outputTokens;
    }
  }
  const budgetChildTokens = budget.usageRecords
    .filter((e) => e.phase === "child" && e.source === "measured")
    .reduce((sum, e) => sum + e.inputTokens + e.outputTokens, 0);

  return {
    matchedRequestIds: matchedRequestIds.sort(),
    missingInLedger: missingInLedger.sort(),
    extraInLedger: extraInLedger.sort(),
    ledgerChildTokens,
    budgetChildTokens,
    reconciled: missingInLedger.length === 0 && ledgerChildTokens === budgetChildTokens,
  };
}
