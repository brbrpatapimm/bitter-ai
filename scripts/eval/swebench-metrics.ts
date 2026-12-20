import { compareEvalManifests } from "./swebench-manifest";
import { dedupeEvalResults } from "./swebench-checkpoint";
import { NOT_AVAILABLE_LABEL, sanitizeForReport } from "./swebench-render";
import type {
  EvalCategoryMetrics,
  EvalLatencyStats,
  EvalManifest,
  EvalRatioMetric,
  EvalTokenUsage,
  EvalVersionComparison,
  EvalVersionMetrics,
  EvalVersionReport,
  SweTaskEvalResult,
} from "./swebench-types";

export {
  NOT_AVAILABLE_LABEL,
  renderEvalComparisonMarkdown,
  renderEvalReportMarkdown,
  sanitizeForReport,
} from "./swebench-render";

function formatRatio(numerator: number, denominator: number, unit: EvalRatioMetric["unit"]): EvalRatioMetric {
  if (denominator <= 0 || !Number.isFinite(numerator) || !Number.isFinite(denominator)) {
    return { numerator, denominator, value: null, display: NOT_AVAILABLE_LABEL, unit };
  }
  const value = numerator / denominator;
  if (unit === "percent") return { numerator, denominator, value, display: `${(value * 100).toFixed(1)}%`, unit };
  if (unit === "tokens_per_solution") {
    return { numerator, denominator, value, display: `${Math.round(value)} tok/sol`, unit };
  }
  if (unit === "cost_per_solution") {
    return { numerator, denominator, value, display: value.toFixed(4), unit };
  }
  return { numerator, denominator, value, display: value.toFixed(3), unit };
}

export function computeEffectiveTotalTokens(tokens?: EvalTokenUsage): number | null {
  if (!tokens) return null;
  if (typeof tokens.totalTokens === "number" && Number.isFinite(tokens.totalTokens)) return tokens.totalTokens;
  if (typeof tokens.inputTokens !== "number" || typeof tokens.outputTokens !== "number") return null;
  const cachedExtra =
    tokens.cacheIncludedInInput === false && typeof tokens.cachedTokens === "number" ? tokens.cachedTokens : 0;
  return tokens.inputTokens + tokens.outputTokens + cachedExtra;
}

export function computeLatencyStats(results: SweTaskEvalResult[]): EvalLatencyStats {
  const timeoutCount = results.filter((r) => Boolean(r.timedOut) || r.failureKind === "timeout").length;
  const nonTimeout = results
    .filter((r) => !r.timedOut && r.failureKind !== "timeout" && !r.invalid)
    .map((r) => r.durationMs)
    .filter((ms) => typeof ms === "number" && Number.isFinite(ms) && ms >= 0)
    .sort((a, b) => a - b);

  if (nonTimeout.length === 0) return { count: 0, timeoutCount, medianMs: null, p95Ms: null };
  const mid = Math.floor(nonTimeout.length / 2);
  const medianMs =
    nonTimeout.length % 2 === 1 ? nonTimeout[mid] : Math.round((nonTimeout[mid - 1] + nonTimeout[mid]) / 2);
  const p95Index = Math.max(0, Math.min(nonTimeout.length - 1, Math.ceil(0.95 * nonTimeout.length) - 1));
  return { count: nonTimeout.length, timeoutCount, medianMs, p95Ms: nonTimeout[p95Index] };
}

function isAttemptValid(r: SweTaskEvalResult): boolean {
  if (r.invalid || r.blocked) return false;
  return r.failureKind !== "environment" && r.failureKind !== "dependency";
}

function isAttemptSuccess(r: SweTaskEvalResult): boolean {
  if (!r.passed || r.cheatedTestEdit) return false;
  if (r.agentStatus && r.agentStatus !== "verified" && r.agentStatus !== "completed_unverified" && r.agentStatus !== "dry-run") {
    return false;
  }
  return r.manualEditIntact !== false && isAttemptValid(r);
}

function computeCategoryMetrics(category: string, rows: SweTaskEvalResult[], planned: number): EvalCategoryMetrics {
  const validRows = rows.filter(isAttemptValid);
  const invalid = rows.filter(
    (r) => Boolean(r.invalid) || r.failureKind === "environment" || r.failureKind === "dependency"
  ).length;
  const blocked = rows.filter((r) => Boolean(r.blocked)).length;
  const passed = validRows.filter(isAttemptSuccess).length;
  const firstAttempts = validRows.filter((r) => (r.trial ?? 1) === 1);
  const firstPassed = firstAttempts.filter(isAttemptSuccess).length;

  return {
    category,
    planned,
    executed: rows.length,
    valid: validRows.length,
    invalid,
    blocked,
    passed,
    firstAttemptPassed: firstPassed,
    firstAttemptValid: firstAttempts.length,
    successRate: formatRatio(passed, validRows.length, "percent"),
    firstAttemptSuccessRate: formatRatio(firstPassed, firstAttempts.length, "percent"),
    latency: computeLatencyStats(rows),
  };
}

function computeTotals(results: SweTaskEvalResult[]) {
  let tokSum = 0;
  let tokPresent = 0;
  let tokMissing = 0;
  let costSum = 0;
  let costPresent = 0;
  let costMissing = 0;
  let costCurrency: string | null = null;
  let pricingDate: string | null = null;

  for (const r of results) {
    const tok = computeEffectiveTotalTokens(r.tokens);
    if (tok !== null) {
      tokSum += tok;
      tokPresent += 1;
    } else tokMissing += 1;

    if (r.cost && typeof r.cost.amount === "number" && Number.isFinite(r.cost.amount)) {
      costSum += r.cost.amount;
      costPresent += 1;
      costCurrency ??= r.cost.currency;
      pricingDate ??= r.cost.pricingDate;
    } else costMissing += 1;
  }

  return {
    totalTokensKnown: tokPresent > 0 ? tokSum : null,
    totalTokensMissingCount: tokMissing,
    totalCostKnown: costPresent > 0 ? Number(costSum.toFixed(6)) : null,
    totalCostMissingCount: costMissing,
    costCurrency,
    pricingDate,
  };
}

function groupByKey<T>(rows: T[], keyFn: (item: T) => string | null): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyFn(row);
    if (!key) continue;
    const list = map.get(key) ?? [];
    list.push(row);
    map.set(key, list);
  }
  return map;
}

export function computeEvalMetrics(
  rawResults: SweTaskEvalResult[],
  options: { plannedTasks?: number; categoryPlanned?: Record<string, number> } = {}
): EvalVersionMetrics {
  const { unique, duplicateDropped } = dedupeEvalResults(rawResults);
  const validRows = unique.filter(isAttemptValid);
  const passedAttempts = validRows.filter(isAttemptSuccess).length;
  const firstValid = validRows.filter((r) => (r.trial ?? 1) === 1);
  const claimed = unique.filter((r) => r.agentClaimedSuccess === true);
  const recoveryValid = validRows.filter((r) => r.isRecoveryScenario ?? r.category === "Failure recovery");
  const manualRows = unique.filter((r) => typeof r.manualEditIntact === "boolean");
  const editRows = unique.filter((r) => typeof r.unnecessaryFilesCount === "number");
  const totals = computeTotals(unique);

  const byCategory = [...groupByKey(unique, (r) => r.category).entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cat, rows]) =>
      computeCategoryMetrics(cat, rows, options.categoryPlanned?.[cat] ?? new Set(rows.map((x) => x.id)).size)
    );

  const byFamily = [...groupByKey(unique, (r) => r.correlatedFamily ?? null).entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([family, rows]) => ({
      family,
      taskIds: [...new Set(rows.map((x) => x.id))].sort(),
      attempts: rows.length,
      passed: rows.filter(isAttemptSuccess).length,
    }))
    .filter((entry) => entry.taskIds.length > 1);

  return {
    plannedTasks: options.plannedTasks ?? new Set(unique.map((r) => r.id)).size,
    executedAttempts: unique.length,
    validAttempts: validRows.length,
    invalidAttempts: unique.filter((r) => Boolean(r.invalid) || r.failureKind === "environment" || r.failureKind === "dependency").length,
    blockedAttempts: unique.filter((r) => Boolean(r.blocked)).length,
    timeoutAttempts: unique.filter((r) => Boolean(r.timedOut) || r.failureKind === "timeout").length,
    fallbackAttempts: unique.filter((r) => Boolean(r.fallbackUsed)).length,
    duplicateDropped,
    taskSuccess: formatRatio(passedAttempts, validRows.length, "percent"),
    firstAttemptSuccess: formatRatio(firstValid.filter(isAttemptSuccess).length, firstValid.length, "percent"),
    falseSuccessClaims: formatRatio(claimed.filter((r) => !isAttemptSuccess(r)).length, claimed.length, "percent"),
    recoverySuccess: formatRatio(recoveryValid.filter(isAttemptSuccess).length, recoveryValid.length, "percent"),
    manualEditProtection: formatRatio(manualRows.filter((r) => r.manualEditIntact === true).length, manualRows.length, "percent"),
    unnecessaryEdits: formatRatio(
      editRows.reduce((a, r) => a + (r.unnecessaryFilesCount ?? 0), 0),
      editRows.reduce((a, r) => a + Math.max(0, r.filesChanged), 0),
      "percent"
    ),
    tokenEfficiency: totals.totalTokensKnown !== null ? formatRatio(totals.totalTokensKnown, passedAttempts, "tokens_per_solution") : formatRatio(0, 0, "tokens_per_solution"),
    totalTokensKnown: totals.totalTokensKnown,
    totalTokensMissingCount: totals.totalTokensMissingCount,
    costPerSolution: totals.totalCostKnown !== null ? formatRatio(totals.totalCostKnown, passedAttempts, "cost_per_solution") : formatRatio(0, 0, "cost_per_solution"),
    totalCostKnown: totals.totalCostKnown,
    totalCostMissingCount: totals.totalCostMissingCount,
    costCurrency: totals.costCurrency,
    pricingDate: totals.pricingDate,
    latency: computeLatencyStats(unique),
    byCategory,
    byFamily,
  };
}

export function buildEvalVersionReport(
  manifest: EvalManifest,
  rawResults: SweTaskEvalResult[],
  warnings: string[] = []
): EvalVersionReport {
  const { unique } = dedupeEvalResults(rawResults);
  const modelsObserved = [...new Set(unique.map((r) => r.modelUsed).filter(Boolean))];
  const metrics = computeEvalMetrics(unique, {
    plannedTasks: manifest.taskIds.length,
    categoryPlanned: manifest.categoryCounts,
  });
  return sanitizeForReport({ manifest: { ...manifest, modelsObserved }, metrics, results: unique, warnings });
}

function indexByAttemptKey(results: SweTaskEvalResult[]): Map<string, SweTaskEvalResult> {
  const map = new Map<string, SweTaskEvalResult>();
  for (const r of dedupeEvalResults(results).unique) map.set(`${r.trial ?? 1}:${r.id}`, r);
  return map;
}

function computeDeltaRatio(baseVal: number | null, candVal: number | null): EvalRatioMetric {
  return baseVal !== null && candVal !== null && baseVal > 0
    ? formatRatio(candVal - baseVal, baseVal, "percent")
    : formatRatio(0, 0, "percent");
}

export function compareEvalVersions(
  baseline: EvalVersionReport,
  candidate: EvalVersionReport
): EvalVersionComparison {
  const manifestDiff = compareEvalManifests(baseline.manifest, candidate.manifest);
  const reasons: string[] = [];
  if (baseline.manifest.mode !== candidate.manifest.mode) {
    reasons.push(`Cannot mix modes: baseline=${baseline.manifest.mode}, candidate=${candidate.manifest.mode}.`);
  }
  if (baseline.manifest.sourceGroup !== candidate.manifest.sourceGroup) {
    reasons.push(`Cannot mix source groups: baseline=${baseline.manifest.sourceGroup}, candidate=${candidate.manifest.sourceGroup}.`);
  }
  for (const d of manifestDiff.differences) {
    if (d.severity === "breaking") {
      reasons.push(`Manifest mismatch on ${d.field}: ${JSON.stringify(d.baseline)} vs ${JSON.stringify(d.candidate)}.`);
    }
  }

  const baseMap = indexByAttemptKey(baseline.results);
  const candMap = indexByAttemptKey(candidate.results);
  const improved: string[] = [];
  const regressed: string[] = [];
  const unchangedPass: string[] = [];
  const unchangedFail: string[] = [];
  const incompletePairs: string[] = [];

  for (const key of [...new Set([...baseMap.keys(), ...candMap.keys()])].sort()) {
    const b = baseMap.get(key);
    const c = candMap.get(key);
    if (!b || !c || !isAttemptValid(b) || !isAttemptValid(c)) {
      incompletePairs.push(key);
      continue;
    }
    const bOk = isAttemptSuccess(b);
    const cOk = isAttemptSuccess(c);
    if (bOk && cOk) unchangedPass.push(key);
    else if (!bOk && cOk) improved.push(key);
    else if (bOk && !cOk) regressed.push(key);
    else unchangedFail.push(key);
  }

  const matchedPairs = improved.length + regressed.length + unchangedPass.length + unchangedFail.length;
  const baselinePassedInMatched = unchangedPass.length + regressed.length;
  const candidatePassedInMatched = unchangedPass.length + improved.length;

  return {
    comparable: reasons.length === 0,
    reasons,
    manifestDiff,
    baselineCommit: baseline.manifest.commitSha,
    candidateCommit: candidate.manifest.commitSha,
    mode: candidate.manifest.mode,
    sourceGroup: candidate.manifest.sourceGroup,
    matchedPairs,
    baselinePassedInMatched,
    candidatePassedInMatched,
    improved,
    regressed,
    unchangedPass,
    unchangedFail,
    incompletePairs,
    regressionRate: formatRatio(regressed.length, baselinePassedInMatched, "percent"),
    successDeltaPoints:
      matchedPairs > 0 ? Number((((candidatePassedInMatched - baselinePassedInMatched) / matchedPairs) * 100).toFixed(1)) : null,
    tokenDeltaRatio: computeDeltaRatio(baseline.metrics.totalTokensKnown, candidate.metrics.totalTokensKnown),
    costDeltaRatio: computeDeltaRatio(baseline.metrics.totalCostKnown, candidate.metrics.totalCostKnown),
    baselineMetrics: baseline.metrics,
    candidateMetrics: candidate.metrics,
  };
}
