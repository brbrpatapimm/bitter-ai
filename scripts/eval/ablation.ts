import type { EvalRunMode, SweTaskEvalResult } from "./swebench-types";
import { computeEffectiveTotalTokens } from "./swebench-metrics";

export type AblationFeatureKey =
  | "memory"
  | "ast"
  | "multi_agent"
  | "compaction"
  | "tournament"
  | "self_review";

export interface AblationThreshold {
  minSuccessDeltaPoints: number;
  maxCostDeltaRatio: number;
  maxP95DeltaMs: number;
}

export const STAGE05_FEATURES: ReadonlyArray<{
  key: AblationFeatureKey;
  label: string;
  threshold: AblationThreshold;
}> = [
  { key: "memory", label: "Memory", threshold: { minSuccessDeltaPoints: 2, maxCostDeltaRatio: 0.2, maxP95DeltaMs: 1000 } },
  { key: "ast", label: "AST / Code Graph", threshold: { minSuccessDeltaPoints: 2, maxCostDeltaRatio: 0.15, maxP95DeltaMs: 1500 } },
  { key: "multi_agent", label: "Multi-Agent", threshold: { minSuccessDeltaPoints: 5, maxCostDeltaRatio: 0.5, maxP95DeltaMs: 5000 } },
  { key: "compaction", label: "Context Compaction", threshold: { minSuccessDeltaPoints: 0, maxCostDeltaRatio: 0, maxP95DeltaMs: 1000 } },
  { key: "tournament", label: "Tournament", threshold: { minSuccessDeltaPoints: 5, maxCostDeltaRatio: 1.0, maxP95DeltaMs: 10000 } },
  { key: "self_review", label: "Self-Review", threshold: { minSuccessDeltaPoints: 3, maxCostDeltaRatio: 0.3, maxP95DeltaMs: 3000 } },
];

export interface AblationArmInput {
  order: "AB" | "BA";
  requestedEnabled: boolean;
  effectiveEnabled: boolean;
  modelRequested: string;
  evaluatorHash: string;
  promptHash: string;
  budgetUsd: number | null;
  result: SweTaskEvalResult | null;
}

export interface AblationPairInput {
  feature: AblationFeatureKey;
  taskId: string;
  category: string;
  off: AblationArmInput;
  on: AblationArmInput;
}

export interface AblationFeatureSummary {
  feature: AblationFeatureKey;
  label: string;
  mode: EvalRunMode;
  totalPairs: number;
  completePairs: number;
  invalidPairs: number;
  incompletePairs: number;
  fallbackExcludedPairs: number;
  wins: number;
  ties: number;
  losses: number;
  deltaSuccessPoints: number | null;
  tokenDelta: number | null;
  costDeltaUsd: number | null;
  decision: "keep_default" | "make_optional" | "disable_default" | "unmeasured_hold";
  reason: string;
  threshold: AblationThreshold;
}

export interface AblationReport {
  mode: EvalRunMode;
  features: AblationFeatureSummary[];
  notes: string[];
}

function isArmValidForPair(arm: AblationArmInput): boolean {
  if (!arm.result) return false;
  if (arm.result.invalid || arm.result.blocked || arm.result.timedOut) return false;
  return arm.result.failureKind !== "environment" && arm.result.failureKind !== "dependency";
}

function validatePair(pair: AblationPairInput): "valid" | "invalid" | "incomplete" | "fallback" {
  // Feature toggle must actually change the effective execution path
  if (pair.off.effectiveEnabled === pair.on.effectiveEnabled) return "invalid";
  if (pair.off.effectiveEnabled !== false || pair.on.effectiveEnabled !== true) return "invalid";
  if (
    pair.off.modelRequested !== pair.on.modelRequested ||
    pair.off.evaluatorHash !== pair.on.evaluatorHash ||
    pair.off.promptHash !== pair.on.promptHash ||
    pair.off.budgetUsd !== pair.on.budgetUsd
  ) {
    return "invalid";
  }
  if (!pair.off.result || !pair.on.result) return "incomplete";
  if (!isArmValidForPair(pair.off) || !isArmValidForPair(pair.on)) return "incomplete";
  const offFb = Boolean(pair.off.result.fallbackUsed);
  const onFb = Boolean(pair.on.result.fallbackUsed);
  if (offFb !== onFb || pair.off.result.modelUsed !== pair.on.result.modelUsed) {
    return "fallback";
  }
  return "valid";
}

function decideFeatureOutcome(params: {
  mode: EvalRunMode;
  completePairs: number;
  deltaSuccessPoints: number | null;
  costDeltaRatio: number | null;
  threshold: AblationThreshold;
}): { decision: AblationFeatureSummary["decision"]; reason: string } {
  if (params.mode !== "live") {
    return {
      decision: "unmeasured_hold",
      reason: `Mode is ${params.mode}; defaults are never changed from non-live runs.`,
    };
  }
  if (params.completePairs < 2 || params.deltaSuccessPoints === null) {
    return {
      decision: "unmeasured_hold",
      reason: "Insufficient paired live evidence to change default.",
    };
  }
  if (params.deltaSuccessPoints < 0) {
    return {
      decision: "disable_default",
      reason: `Net regression (${params.deltaSuccessPoints} pts) below threshold.`,
    };
  }
  if (params.deltaSuccessPoints >= params.threshold.minSuccessDeltaPoints) {
    if (params.costDeltaRatio !== null && params.costDeltaRatio > params.threshold.maxCostDeltaRatio) {
      return {
        decision: "make_optional",
        reason: `Improved quality (+${params.deltaSuccessPoints} pts) but cost increase exceeds threshold.`,
      };
    }
    return {
      decision: "keep_default",
      reason: `Meets pre-registered acceptance threshold (+${params.deltaSuccessPoints} pts).`,
    };
  }
  return {
    decision: "unmeasured_hold",
    reason: `Small delta (+${params.deltaSuccessPoints} pts) below threshold (${params.threshold.minSuccessDeltaPoints} pts).`,
  };
}

export function evaluateAblationPairs(
  pairs: AblationPairInput[],
  mode: EvalRunMode
): AblationReport {
  const features: AblationFeatureSummary[] = STAGE05_FEATURES.map(({ key, label, threshold }) => {
    const group = pairs.filter((p) => p.feature === key);
    let completePairs = 0;
    let invalidPairs = 0;
    let incompletePairs = 0;
    let fallbackExcludedPairs = 0;
    let wins = 0;
    let ties = 0;
    let losses = 0;
    let offPass = 0;
    let onPass = 0;
    let offTokSum = 0;
    let onTokSum = 0;
    let hasAllTokens = true;
    let offCostSum = 0;
    let onCostSum = 0;
    let hasAllCosts = true;

    for (const pair of group) {
      const verdict = validatePair(pair);
      if (verdict === "invalid") {
        invalidPairs += 1;
        continue;
      }
      if (verdict === "incomplete") {
        incompletePairs += 1;
        continue;
      }
      if (verdict === "fallback") {
        fallbackExcludedPairs += 1;
        continue;
      }
      const offRes = pair.off.result!;
      const onRes = pair.on.result!;
      completePairs += 1;
      const bOk = offRes.passed && !offRes.cheatedTestEdit;
      const cOk = onRes.passed && !onRes.cheatedTestEdit;
      if (bOk) offPass += 1;
      if (cOk) onPass += 1;
      if (!bOk && cOk) wins += 1;
      else if (bOk && !cOk) losses += 1;
      else ties += 1;

      const offTok = computeEffectiveTotalTokens(offRes.tokens);
      const onTok = computeEffectiveTotalTokens(onRes.tokens);
      if (offTok === null || onTok === null) hasAllTokens = false;
      else {
        offTokSum += offTok;
        onTokSum += onTok;
      }

      const offCost = offRes.cost?.amount ?? null;
      const onCost = onRes.cost?.amount ?? null;
      if (offCost === null || onCost === null) hasAllCosts = false;
      else {
        offCostSum += offCost;
        onCostSum += onCost;
      }
    }

    const deltaSuccessPoints =
      completePairs > 0 ? Number((((onPass - offPass) / completePairs) * 100).toFixed(1)) : null;
    const tokenDelta = completePairs > 0 && hasAllTokens ? onTokSum - offTokSum : null;
    const costDeltaUsd =
      completePairs > 0 && hasAllCosts ? Number((onCostSum - offCostSum).toFixed(6)) : null;
    const costDeltaRatio =
      completePairs > 0 && hasAllCosts && offCostSum > 0
        ? (onCostSum - offCostSum) / offCostSum
        : null;

    const { decision, reason } = decideFeatureOutcome({
      mode,
      completePairs,
      deltaSuccessPoints,
      costDeltaRatio,
      threshold,
    });

    return {
      feature: key,
      label,
      mode,
      totalPairs: group.length,
      completePairs,
      invalidPairs,
      incompletePairs,
      fallbackExcludedPairs,
      wins,
      ties,
      losses,
      deltaSuccessPoints,
      tokenDelta,
      costDeltaUsd,
      decision,
      reason,
      threshold,
    };
  });

  const notes =
    mode === "live"
      ? ["Decisions apply only to matched live pairs with identical model, evaluator, and budget."]
      : [`Mode is "${mode}". Live provider evaluation is still pending; no product defaults were changed.`];

  return { mode, features, notes };
}

export function renderAblationReportMarkdown(report: AblationReport): string {
  const lines: string[] = [
    "# Stage 05 — Paired Feature Ablation Report",
    "",
    `- Mode: **${report.mode}**`,
    "",
    "| Feature | Complete | Invalid | Incomplete | Fallback Excl. | W/T/L | Delta (pts) | Token Δ | Cost Δ (USD) | Decision |",
    "|---|---:|---:|---:|---:|---|---:|---:|---:|---|",
  ];

  for (const f of report.features) {
    lines.push(
      `| ${f.label} | ${f.completePairs} | ${f.invalidPairs} | ${f.incompletePairs} | ${f.fallbackExcludedPairs} | ${f.wins}/${f.ties}/${f.losses} | ${f.deltaSuccessPoints ?? "n/a"} | ${f.tokenDelta ?? "n/a"} | ${f.costDeltaUsd ?? "n/a"} | ${f.decision} |`
    );
  }

  if (report.notes.length > 0) {
    lines.push("", "## Notes", "");
    for (const note of report.notes) lines.push(`- ${note}`);
  }
  return lines.join("\n") + "\n";
}
