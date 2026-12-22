import crypto from "node:crypto";
import { reviseTaskPlan, type TaskPlanGraph, type TaskPlanItem, type TaskPlanItemLimits } from "@/lib/workflow/task-plan";

export interface LineEndingDiagnosis {
  hasCrlf: boolean;
  hasLf: boolean;
  mixed: boolean;
  crlfCount: number;
  lfOnlyCount: number;
  recommendedFix: string | null;
}

/**
 * Cheap deterministic probe distinguishing CRLF vs LF line-ending mismatches
 * before triggering a strategy replan.
 */
export function diagnoseLineEndingMismatch(text: string): LineEndingDiagnosis {
  const crlfMatches = text.match(/\r\n/g) ?? [];
  const stripped = text.replace(/\r\n/g, "");
  const lfMatches = stripped.match(/\n/g) ?? [];
  const hasCrlf = crlfMatches.length > 0;
  const hasLf = lfMatches.length > 0;
  const mixed = hasCrlf && hasLf;
  return {
    hasCrlf,
    hasLf,
    mixed,
    crlfCount: crlfMatches.length,
    lfOnlyCount: lfMatches.length,
    recommendedFix: hasCrlf
      ? "Normalize CRLF (\\r\\n) to LF (\\n) or split on /\\r?\\n/ while preserving LF outputs."
      : null,
  };
}

/**
 * Strips diff metadata headers, whitespace-only churn, and single-line comments
 * so cosmetic edits hash identically and cannot bypass oscillation guards.
 */
export function normalizeSemanticDiff(diff: string): string {
  const meaningful: string[] = [];
  for (const rawLine of (diff || "").split(/\r?\n/)) {
    if (!rawLine.startsWith("+") && !rawLine.startsWith("-")) continue;
    if (rawLine.startsWith("+++") || rawLine.startsWith("---")) continue;
    const prefix = rawLine[0];
    const body = rawLine.slice(1).trim();
    if (!body) continue;
    if (/^(\/\/|\/\*|\*\/|\*|#)/.test(body)) continue;
    meaningful.push(`${prefix}${body.replace(/\s+/g, " ")}`);
  }
  return meaningful.join("\n");
}

export function computeSemanticPatchKey(diff: string): string {
  const normalized = normalizeSemanticDiff(diff);
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export interface ReplanBudgetSnapshot {
  ownerId: string;
  generation: number;
  stopped: boolean;
  strategyRevisionsUsed: number;
  maxStrategyRevisions: number;
  infraRetriesUsed: number;
  maxInfraRetries: number;
  seenSemanticKeys: string[];
  seenPatchFingerprints: string[];
}

/**
 * Tracks bounded replan and transient infra retries across ownership handoffs.
 * Transferring ownership bumps generation while strictly preserving consumed budget.
 */
export class SharedReplanBudget {
  private ownerId: string;
  private generation: number;
  private stopped: boolean;
  private strategyRevisionsUsed = 0;
  private infraRetriesUsed = 0;
  private readonly maxStrategyRevisions: number;
  private readonly maxInfraRetries: number;
  private readonly seenSemanticKeys = new Set<string>();
  private readonly seenPatchFingerprints = new Set<string>();

  constructor(params: {
    ownerId: string;
    maxStrategyRevisions?: number;
    maxInfraRetries?: number;
    initialGeneration?: number;
  }) {
    this.ownerId = params.ownerId;
    this.generation = Math.max(1, Math.floor(params.initialGeneration ?? 1));
    this.stopped = false;
    this.maxStrategyRevisions = Math.max(0, Math.floor(params.maxStrategyRevisions ?? 2));
    this.maxInfraRetries = Math.max(0, Math.floor(params.maxInfraRetries ?? 1));
  }

  getGeneration(): number {
    return this.generation;
  }

  getOwnerId(): string {
    return this.ownerId;
  }

  isStopped(): boolean {
    return this.stopped;
  }

  transferOwnership(newOwnerId: string): { ownerId: string; generation: number } {
    this.ownerId = newOwnerId.trim() || this.ownerId;
    this.generation += 1;
    return { ownerId: this.ownerId, generation: this.generation };
  }

  stop(): number {
    this.stopped = true;
    this.generation += 1;
    return this.generation;
  }

  snapshot(): ReplanBudgetSnapshot {
    return {
      ownerId: this.ownerId,
      generation: this.generation,
      stopped: this.stopped,
      strategyRevisionsUsed: this.strategyRevisionsUsed,
      maxStrategyRevisions: this.maxStrategyRevisions,
      infraRetriesUsed: this.infraRetriesUsed,
      maxInfraRetries: this.maxInfraRetries,
      seenSemanticKeys: Array.from(this.seenSemanticKeys),
      seenPatchFingerprints: Array.from(this.seenPatchFingerprints),
    };
  }

  recordInfraAttempt(): boolean {
    if (this.stopped) return false;
    if (this.infraRetriesUsed >= this.maxInfraRetries) return false;
    this.infraRetriesUsed += 1;
    return true;
  }

  recordPatchAttempt(patchFingerprint: string, diffPreview: string): {
    repeatedExact: boolean;
    cosmeticOnly: boolean;
    oscillating: boolean;
  } {
    const semanticKey = computeSemanticPatchKey(diffPreview);
    const seenExact = this.seenPatchFingerprints.has(patchFingerprint);
    const seenSemantic = this.seenSemanticKeys.has(semanticKey);
    const lastExact = Array.from(this.seenPatchFingerprints).at(-1);

    this.seenPatchFingerprints.add(patchFingerprint);
    this.seenSemanticKeys.add(semanticKey);

    return {
      repeatedExact: Boolean(seenExact && lastExact === patchFingerprint),
      cosmeticOnly: Boolean(!seenExact && seenSemantic && normalizeSemanticDiff(diffPreview).length > 0),
      oscillating: Boolean(seenExact && lastExact !== patchFingerprint),
    };
  }

  consumeStrategyRevision(): boolean {
    if (this.stopped) return false;
    if (this.strategyRevisionsUsed >= this.maxStrategyRevisions) return false;
    this.strategyRevisionsUsed += 1;
    return true;
  }
}

export interface ReplanDecision {
  action: "retry_infra" | "replan" | "blocked" | "stopped";
  reasonCode: string;
  message: string;
  generation: number;
  strategyRevisionsUsed: number;
  infraRetriesUsed: number;
}

/**
 * Decides whether a failed attempt may retry a transient infrastructure issue,
 * trigger a bounded evidence-backed strategy replan, or stop immediately.
 */
export function decideBoundedReplan(params: {
  budget: SharedReplanBudget;
  errorKind: "code" | "environment";
  hasNewEvidence: boolean;
  patchFingerprint: string;
  diffPreview: string;
  allowedScopeFiles?: ReadonlyArray<string>;
  proposedScopeFiles?: ReadonlyArray<string>;
  effectUnknown?: boolean;
}): ReplanDecision {
  const { budget } = params;
  const make = (action: ReplanDecision["action"], reasonCode: string, message: string): ReplanDecision => ({
    action,
    reasonCode,
    message,
    generation: budget.getGeneration(),
    strategyRevisionsUsed: budget.snapshot().strategyRevisionsUsed,
    infraRetriesUsed: budget.snapshot().infraRetriesUsed,
  });

  if (budget.isStopped()) {
    return make("stopped", "stopped_by_user", "Execution stopped; no further retries or replans allowed.");
  }
  if (params.effectUnknown) {
    return make("blocked", "unknown_side_effect", "Prior write/effect status is unknown; refusing blind replay.");
  }

  if (params.allowedScopeFiles && params.proposedScopeFiles) {
    const allowed = new Set(params.allowedScopeFiles.map((f) => f.trim().replace(/\\/g, "/").toLowerCase()));
    const outside = params.proposedScopeFiles.filter(
      (f) => !allowed.has(f.trim().replace(/\\/g, "/").toLowerCase())
    );
    if (outside.length > 0) {
      return make("blocked", "scope_expansion_denied", `Proposed replan exceeds allowed scope: ${outside.join(", ")}.`);
    }
  }

  if (params.errorKind === "environment") {
    if (budget.recordInfraAttempt()) {
      return make("retry_infra", "transient_infra_retry", "Retrying once for transient infrastructure failure.");
    }
    return make("blocked", "infra_retry_exhausted", "Transient infrastructure retry budget exhausted.");
  }

  const patchCheck = budget.recordPatchAttempt(params.patchFingerprint, params.diffPreview);
  if (patchCheck.repeatedExact) {
    return make("blocked", "identical_patch", "Identical patch repeated; stopping before wasting another round.");
  }
  if (patchCheck.oscillating) {
    return make("blocked", "oscillation_ab_loop", "Patch oscillated back to an earlier state (A -> B -> A); stopping cleanly.");
  }
  if (patchCheck.cosmeticOnly) {
    return make("blocked", "cosmetic_patch", "Only comments or whitespace changed; refusing no-op replan.");
  }
  if (!params.hasNewEvidence) {
    return make("blocked", "missing_new_evidence", "No new diagnostic evidence to justify a different strategy.");
  }
  if (!budget.consumeStrategyRevision()) {
    return make("blocked", "strategy_cap_reached", "Strategy revision cap reached without resolving failure.");
  }
  return make("replan", "evidence_backed_replan", "Adopting revised strategy based on new diagnostic evidence.");
}

/**
 * Revises only affected tasks in a TaskPlanGraph via reviseTaskPlan, keeping
 * genuinely valid completed tasks intact.
 */
export function reviseAffectedPlanSubgraph(params: {
  plan: TaskPlanGraph;
  budget: SharedReplanBudget;
  nextItems: Array<
    Omit<TaskPlanItem, "status" | "attempts" | "evidence" | "limits"> & {
      limits?: TaskPlanItemLimits;
      requireEvidence?: boolean;
    }
  >;
  expansionKey: string;
  reason: string;
}) {
  if (params.budget.isStopped()) {
    return { ok: false, cancelledIds: [], preservedDoneIds: [], invalidatedGrantIds: [], errors: ["Budget stopped."] };
  }
  return reviseTaskPlan({
    plan: params.plan,
    nextItems: params.nextItems,
    expansionKey: params.expansionKey,
    reason: params.reason,
  });
}

/**
 * Runs a backoff delay fenced by both AbortSignal and generation counter.
 * Cancels the timer immediately on abort and refuses stale callbacks after
 * Stop or ownership handoff.
 */
export function runGenerationFencedBackoff(params: {
  delayMs: number;
  expectedGeneration: number;
  getCurrentGeneration: () => number;
  signal: AbortSignal;
  onReady: () => void;
}): Promise<{ executed: boolean; cancelledReason: "aborted" | "stale_generation" | null }> {
  if (params.signal.aborted) {
    return Promise.resolve({ executed: false, cancelledReason: "aborted" });
  }
  if (params.getCurrentGeneration() !== params.expectedGeneration) {
    return Promise.resolve({ executed: false, cancelledReason: "stale_generation" });
  }

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      params.signal.removeEventListener("abort", onAbort);
    };

    const finish = (executed: boolean, cancelledReason: "aborted" | "stale_generation" | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ executed, cancelledReason });
    };

    const onAbort = () => finish(false, "aborted");
    params.signal.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      if (params.signal.aborted) {
        finish(false, "aborted");
        return;
      }
      if (params.getCurrentGeneration() !== params.expectedGeneration) {
        finish(false, "stale_generation");
        return;
      }
      cleanup();
      settled = true;
      params.onReady();
      resolve({ executed: true, cancelledReason: null });
    }, Math.max(0, params.delayMs));
  });
}
