import type { EvalCostRecord, EvalFailureKind, EvalTokenUsage } from "./swebench-types";

export const EMPTY_TOKENS: EvalTokenUsage = {
  inputTokens: null,
  outputTokens: null,
  cachedTokens: null,
  cacheIncludedInInput: null,
  totalTokens: null,
};

export const EMPTY_COST: EvalCostRecord = {
  amount: null,
  currency: null,
  pricingDate: null,
  pricingVersion: null,
};

export interface LivePreflightConfig {
  allowLive: boolean;
  token: string;
  modelPreset: string;
  baseUrl: string;
  costBudgetUsd: number | null;
  tokenBudget: number | null;
  allowFallback: boolean;
}

export interface LivePreflightResult {
  allowed: boolean;
  reason?: string;
  failureKind?: EvalFailureKind;
}

export function checkLivePreflight(config: LivePreflightConfig): LivePreflightResult {
  if (!config.allowLive) {
    return {
      allowed: false,
      failureKind: "budget",
      reason: "Live evaluation blocked: explicit --allow-live owner authorization is required.",
    };
  }
  if (!config.token || !config.token.trim()) {
    return {
      allowed: false,
      failureKind: "auth",
      reason: "Live evaluation blocked: missing authentication token.",
    };
  }
  if (!config.modelPreset || !config.modelPreset.trim()) {
    return {
      allowed: false,
      failureKind: "model_drift",
      reason: "Live evaluation blocked: model preset must be explicitly specified.",
    };
  }
  if (config.costBudgetUsd !== null && (!Number.isFinite(config.costBudgetUsd) || config.costBudgetUsd <= 0)) {
    return {
      allowed: false,
      failureKind: "budget",
      reason: "Live evaluation blocked: invalid cost budget.",
    };
  }
  if (config.tokenBudget !== null && (!Number.isFinite(config.tokenBudget) || config.tokenBudget <= 0)) {
    return {
      allowed: false,
      failureKind: "budget",
      reason: "Live evaluation blocked: invalid token budget.",
    };
  }
  return { allowed: true };
}

export interface LiveStopEvaluationInput {
  httpStatus?: number;
  modelRequested: string;
  modelUsed: string;
  allowFallback: boolean;
  spentCostUsd: number;
  costBudgetUsd: number | null;
  spentTokens: number;
  tokenBudget: number | null;
  pilotOnly?: boolean;
  costReadable?: boolean;
  tokensReadable?: boolean;
}

const COST_EPSILON = 1e-12;

export function evaluateLiveStopCondition(input: LiveStopEvaluationInput): {
  shouldStop: boolean;
  reason?: string;
  failureKind?: EvalFailureKind;
} {
  if (input.httpStatus === 401 || input.httpStatus === 403) {
    return {
      shouldStop: true,
      failureKind: "auth",
      reason: `Received HTTP ${input.httpStatus} — aborting run immediately to protect credentials.`,
    };
  }
  if (!input.allowFallback && input.modelUsed && input.modelRequested && input.modelUsed !== input.modelRequested) {
    return {
      shouldStop: true,
      failureKind: "model_drift",
      reason: `Unapproved model change: requested ${input.modelRequested}, got ${input.modelUsed}.`,
    };
  }
  if (input.costBudgetUsd !== null && input.costReadable === false) {
    return {
      shouldStop: true,
      failureKind: "budget",
      reason: "Budget stop: cost telemetry is unavailable while a cost budget is enforced.",
    };
  }
  if (input.costBudgetUsd !== null && input.spentCostUsd + COST_EPSILON >= input.costBudgetUsd) {
    return {
      shouldStop: true,
      failureKind: "budget",
      reason: `Cost budget reached: ${input.spentCostUsd.toFixed(4)} >= ${input.costBudgetUsd.toFixed(4)} USD.`,
    };
  }
  if (input.tokenBudget !== null && input.tokensReadable === false) {
    return {
      shouldStop: true,
      failureKind: "budget",
      reason: "Budget stop: token telemetry is unavailable while a token budget is enforced.",
    };
  }
  if (input.tokenBudget !== null && input.spentTokens >= input.tokenBudget) {
    return {
      shouldStop: true,
      failureKind: "budget",
      reason: `Token budget reached: ${input.spentTokens} >= ${input.tokenBudget}.`,
    };
  }
  return { shouldStop: false };
}

function asNullableNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

export function parseTokenUsage(payload: Record<string, unknown>): EvalTokenUsage | null {
  const raw = (payload.usage ?? payload.tokens) as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object") return null;
  const inputTokens = asNullableNumber(raw.inputTokens ?? raw.prompt_tokens ?? raw.input_tokens);
  const outputTokens = asNullableNumber(raw.outputTokens ?? raw.completion_tokens ?? raw.output_tokens);
  const cachedTokens = asNullableNumber(raw.cachedTokens ?? raw.cached_tokens ?? raw.cache_read_input_tokens);
  const totalTokens = asNullableNumber(raw.totalTokens ?? raw.total_tokens);
  const cacheIncludedInInput =
    typeof raw.cacheIncludedInInput === "boolean"
      ? raw.cacheIncludedInInput
      : raw.prompt_tokens !== undefined
        ? true
        : null;
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
  return { inputTokens, outputTokens, cachedTokens, cacheIncludedInInput, totalTokens };
}

export function parseCostRecord(payload: Record<string, unknown>): EvalCostRecord | null {
  const raw = payload.cost as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object") {
    const direct = asNullableNumber(payload.costUsd);
    if (direct === null) return null;
    return { amount: direct, currency: "USD", pricingDate: null, pricingVersion: null };
  }
  const amount = asNullableNumber(raw.amount ?? raw.usd);
  if (amount === null) return null;
  return {
    amount,
    currency: typeof raw.currency === "string" ? raw.currency : "USD",
    pricingDate: typeof raw.pricingDate === "string" ? raw.pricingDate : null,
    pricingVersion: typeof raw.pricingVersion === "string" ? raw.pricingVersion : null,
  };
}
