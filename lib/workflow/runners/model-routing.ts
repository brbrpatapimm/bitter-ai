import "server-only";

import { selectCrossFamilyCriticModel } from "@/lib/adversarial-critic";
import {
  parseModelSelection,
  resolveModelChain,
  type AvailableModel,
} from "@/lib/models";
import { resolveSubagentModelChain } from "@/lib/subagents";
import type {
  ResolvedWorkflowModels,
  WorkflowRoutingDecision,
} from "@/lib/workflow/types";

export interface WorkflowRoutingOptions {
  requireToolsForSmart?: boolean;
  minContextTokens?: number;
  allowedProviderIds?: ReadonlyArray<string>;
  allowPaidFallback?: boolean;
  allowProviderFallbackWhenPinned?: boolean;
  isModelHealthy?: (modelId: string) => boolean;
}

export interface TeamBudgetReservation {
  totalTokens: number;
  parentSynthesisReserveTokens: number;
  parentVerificationReserveTokens: number;
  parentReservedTokens: number;
  childBudgetTotalTokens: number;
  perChildBudgetTokens: number;
  canDispatchChildren: boolean;
  exhaustedReason: string | null;
  remainingCostUsd: number | null;
}

export interface StuckPlannerHandoff {
  goal: string;
  stateSummary: string;
  evidenceRefs: string[];
  remainingTokens: number;
  remainingCostUsd: number | null;
}

const PAID_MODEL_HINT_RE = /\b(?:opus|gpt-5|claude-sonnet|pro-paid|paid)\b/i;

function isModelEligible(
  model: AvailableModel,
  opts: {
    requireTools: boolean;
    minContextTokens: number;
    allowedProviders: Set<string> | null;
    allowPaidFallback: boolean;
    isModelHealthy?: (modelId: string) => boolean;
  }
): { ok: boolean; reason?: string } {
  if (model.available === false) {
    return { ok: false, reason: "model_unavailable" };
  }
  if (model.executionStatus === "exhausted" || model.executionStatus === "unavailable") {
    return { ok: false, reason: `status_${model.executionStatus}` };
  }
  if (opts.requireTools && model.supportsTools === false) {
    return { ok: false, reason: "tools_unsupported" };
  }
  if (
    opts.minContextTokens > 0 &&
    typeof model.contextWindow === "number" &&
    model.contextWindow > 0 &&
    model.contextWindow < opts.minContextTokens
  ) {
    return { ok: false, reason: `context_too_small_${model.contextWindow}` };
  }
  if (opts.allowedProviders && model.providerId) {
    if (!opts.allowedProviders.has(model.providerId.toLowerCase())) {
      return { ok: false, reason: "provider_not_allowed" };
    }
  }
  if (!opts.allowPaidFallback && model.providerTier === "paid") {
    return { ok: false, reason: "paid_fallback_disabled" };
  }
  if (!opts.allowPaidFallback && model.providerTier === undefined && PAID_MODEL_HINT_RE.test(model.id)) {
    // Allow explicit paid-looking Antigravity/CLI IDs only when marked ready & free, otherwise guard only unknown external paid tiers
    if (model.providerId && model.providerId !== "antigravity" && model.providerId !== "freellmapi") {
      return { ok: false, reason: "paid_fallback_disabled" };
    }
  }
  if (opts.isModelHealthy && !opts.isModelHealthy(model.id)) {
    return { ok: false, reason: "unhealthy_cooldown" };
  }
  return { ok: true };
}

function filterChainByCatalog(
  chain: string[],
  liveById: Map<string, AvailableModel>,
  opts: {
    requireTools: boolean;
    minContextTokens: number;
    allowedProviders: Set<string> | null;
    allowPaidFallback: boolean;
    isModelHealthy?: (modelId: string) => boolean;
  },
  rejectedModels: Array<{ id: string; reason: string }>
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of chain) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const meta = liveById.get(id);
    if (!meta) {
      out.push(id);
      continue;
    }
    const check = isModelEligible(meta, opts);
    if (check.ok) {
      out.push(id);
    } else {
      rejectedModels.push({ id, reason: check.reason ?? "ineligible" });
    }
  }
  return out;
}

/**
 * Resolves planner (smart), search/scout (fast), and adversarial reviewer model chains
 * using catalog capabilities, provider policy, health, and explicit user pinning.
 * Unavailable pinned models NEVER silently switch to another provider unless permitted.
 */
export function resolveWorkflowModelChains(
  requestedModelRaw: string | null | undefined,
  liveModels: AvailableModel[],
  options: WorkflowRoutingOptions = {}
): ResolvedWorkflowModels {
  const requestedModel = requestedModelRaw?.trim() || "smartest";
  const parsedSelection = parseModelSelection(requestedModel);
  const isExplicitCustomModel =
    parsedSelection.preset === "custom" && Boolean(parsedSelection.customModel);
  const liveById = new Map(liveModels.map((m) => [m.id, m]));
  const rejectedModels: Array<{ id: string; reason: string }> = [];
  const allowedProviders =
    options.allowedProviderIds && options.allowedProviderIds.length > 0
      ? new Set(options.allowedProviderIds.map((p) => p.trim().toLowerCase()).filter(Boolean))
      : null;
  const allowPaidFallback = Boolean(options.allowPaidFallback);
  const requireToolsForSmart = options.requireToolsForSmart !== false;
  const minContextTokens = Math.max(0, Math.floor(options.minContextTokens ?? 0));

  if (isExplicitCustomModel && parsedSelection.customModel) {
    const pinnedId = parsedSelection.customModel;
    const pinnedMeta = liveById.get(pinnedId);
    const eligibility = pinnedMeta
      ? isModelEligible(pinnedMeta, {
          requireTools: requireToolsForSmart,
          minContextTokens,
          allowedProviders,
          allowPaidFallback: true, // Explicit user pin honors their own chosen model
          isModelHealthy: options.isModelHealthy,
        })
      : liveModels.length > 0
        ? { ok: false, reason: "pinned_model_not_in_catalog" }
        : { ok: true };

    if (!eligibility.ok && !options.allowProviderFallbackWhenPinned) {
      rejectedModels.push({ id: pinnedId, reason: eligibility.reason ?? "pinned_unavailable" });
      const decision: WorkflowRoutingDecision = {
        requestedModel: pinnedId,
        actualSmartModel: null,
        actualFastModel: null,
        actualReviewerModel: null,
        fallbackReason: `Pinned model "${pinnedId}" unavailable (${eligibility.reason ?? "unknown"}); silent provider fallback blocked.`,
        pinnedUnavailable: true,
        sameModelReviewerSession: false,
        paidFallbackAllowed: allowPaidFallback,
        rejectedModels,
      };
      return {
        isExplicitCustomModel: true,
        effectiveSmart: [],
        effectiveFast: [],
        reviewerChain: [],
        liveModels,
        routingDecision: decision,
      };
    }

    if (eligibility.ok) {
      const pinnedOnly = [pinnedId];
      const decision: WorkflowRoutingDecision = {
        requestedModel: pinnedId,
        actualSmartModel: pinnedId,
        actualFastModel: pinnedId,
        actualReviewerModel: pinnedId,
        fallbackReason: null,
        pinnedUnavailable: false,
        sameModelReviewerSession: true,
        paidFallbackAllowed: allowPaidFallback,
        rejectedModels,
      };
      return {
        isExplicitCustomModel: true,
        effectiveSmart: pinnedOnly,
        effectiveFast: pinnedOnly,
        reviewerChain: pinnedOnly,
        liveModels,
        routingDecision: decision,
      };
    }
  }

  const smartRaw = isExplicitCustomModel
    ? resolveModelChain("smartest", liveModels)
    : resolveModelChain(requestedModel, liveModels);
  const smartFallbackRaw = resolveModelChain("smartest", liveModels);
  const balancedChain = resolveModelChain("balanced", liveModels);
  const fastRaw = resolveSubagentModelChain(liveModels, balancedChain);

  const filterOpts = {
    requireTools: requireToolsForSmart,
    minContextTokens,
    allowedProviders,
    allowPaidFallback,
    isModelHealthy: options.isModelHealthy,
  };

  for (const model of liveModels) {
    const check = isModelEligible(model, filterOpts);
    if (!check.ok && !rejectedModels.some((r) => r.id === model.id)) {
      rejectedModels.push({ id: model.id, reason: check.reason ?? "ineligible" });
    }
  }

  const effectiveSmart = filterChainByCatalog(
    smartRaw.length > 0 ? smartRaw : smartFallbackRaw,
    liveById,
    filterOpts,
    rejectedModels
  );
  const effectiveFast = filterChainByCatalog(
    fastRaw.length > 0 ? fastRaw : effectiveSmart,
    liveById,
    { ...filterOpts, requireTools: false },
    rejectedModels
  );

  const primaryCoderModel = effectiveSmart[0] || "";
  const crossCritic = primaryCoderModel
    ? selectCrossFamilyCriticModel(primaryCoderModel, liveModels, effectiveFast)
    : null;
  const criticAllowed =
    crossCritic && (!liveById.has(crossCritic.modelId) || isModelEligible(liveById.get(crossCritic.modelId)!, filterOpts).ok)
      ? crossCritic.modelId
      : null;

  const reviewerChain = criticAllowed
    ? [criticAllowed, ...effectiveFast.filter((id) => id !== criticAllowed)]
    : effectiveFast.length > 0
      ? effectiveFast
      : effectiveSmart;

  const actualSmart = effectiveSmart[0] ?? null;
  const actualFast = effectiveFast[0] ?? null;
  const actualReviewer = reviewerChain[0] ?? null;

  const decision: WorkflowRoutingDecision = {
    requestedModel: parsedSelection.customModel || requestedModel,
    actualSmartModel: actualSmart,
    actualFastModel: actualFast,
    actualReviewerModel: actualReviewer,
    fallbackReason:
      isExplicitCustomModel && options.allowProviderFallbackWhenPinned
        ? `Pinned model unavailable; explicit fallback routed to "${actualSmart ?? "none"}".`
        : rejectedModels.length > 0 && actualSmart !== requestedModel
          ? `Filtered ${rejectedModels.length} ineligible candidate(s).`
          : null,
    pinnedUnavailable: false,
    sameModelReviewerSession: Boolean(actualSmart && actualReviewer && actualSmart === actualReviewer),
    paidFallbackAllowed: allowPaidFallback,
    rejectedModels,
  };

  return {
    isExplicitCustomModel,
    effectiveSmart,
    effectiveFast,
    reviewerChain,
    liveModels,
    routingDecision: decision,
  };
}

/**
 * Reserves parent synthesis and verification budget BEFORE slicing remaining
 * tokens/cost to child subagents. Team budgets are strictly clamped non-negative.
 */
export function reserveParentTeamBudget(params: {
  totalTokens: number;
  synthesisReserveTokens: number;
  verificationReserveTokens: number;
  childCount: number;
  totalCostUsd?: number | null;
  parentCostReserveUsd?: number | null;
}): TeamBudgetReservation {
  const totalTokens = Math.max(0, Math.floor(params.totalTokens));
  const parentSynthesisReserveTokens = Math.max(0, Math.floor(params.synthesisReserveTokens));
  const parentVerificationReserveTokens = Math.max(0, Math.floor(params.verificationReserveTokens));
  const parentReservedTokens = parentSynthesisReserveTokens + parentVerificationReserveTokens;
  const childBudgetTotalTokens = Math.max(0, totalTokens - parentReservedTokens);
  const count = Math.max(0, Math.floor(params.childCount));
  const perChildBudgetTokens = count > 0 ? Math.floor(childBudgetTotalTokens / count) : 0;

  let remainingCostUsd: number | null = null;
  if (typeof params.totalCostUsd === "number" && Number.isFinite(params.totalCostUsd)) {
    const reserve = Math.max(0, params.parentCostReserveUsd ?? 0);
    remainingCostUsd = Math.max(0, Number((params.totalCostUsd - reserve).toFixed(6)));
  }

  const canDispatchChildren =
    count > 0 &&
    perChildBudgetTokens > 0 &&
    (remainingCostUsd === null || remainingCostUsd > 0);

  return {
    totalTokens,
    parentSynthesisReserveTokens,
    parentVerificationReserveTokens,
    parentReservedTokens,
    childBudgetTotalTokens,
    perChildBudgetTokens,
    canDispatchChildren,
    exhaustedReason: canDispatchChildren
      ? null
      : remainingCostUsd === 0
        ? "Remaining cost budget exhausted after parent reservation."
        : "Insufficient token budget remaining after reserving parent synthesis and verification.",
    remainingCostUsd,
  };
}

/**
 * Builds a minimal stuck-task handoff for the planner containing only goal,
 * concise state, evidence references, and remaining budget.
 */
export function buildStuckPlannerHandoff(params: {
  goal: string;
  stateSummary: string;
  evidenceRefs: ReadonlyArray<string>;
  remainingTokens: number;
  remainingCostUsd?: number | null;
}): StuckPlannerHandoff {
  return {
    goal: params.goal.trim().slice(0, 500),
    stateSummary: params.stateSummary.trim().slice(0, 1200),
    evidenceRefs: Array.from(new Set(params.evidenceRefs.map((r) => r.trim()).filter(Boolean))),
    remainingTokens: Math.max(0, Math.floor(params.remainingTokens)),
    remainingCostUsd:
      typeof params.remainingCostUsd === "number" && Number.isFinite(params.remainingCostUsd)
        ? Math.max(0, params.remainingCostUsd)
        : null,
  };
}
