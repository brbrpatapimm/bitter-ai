import "server-only";
import {
  classifyWorkflowFailureKind,
  decideBoundedReplan,
  reviseAffectedPlanSubgraph,
  runGenerationFencedBackoff,
  type ReplanDecision,
  type SharedReplanBudget,
} from "@/lib/workflow/replan";
import { buildStuckPlannerHandoff, type StuckPlannerHandoff } from "@/lib/workflow/runners/model-routing";
import type { TaskPlanGraph, TaskPlanItem, TaskPlanItemLimits } from "@/lib/workflow/task-plan";

export interface BoundedReplanGateResult {
  allowed: boolean;
  decision: ReplanDecision;
  backoffCancelledReason: "aborted" | "stale_generation" | null;
  preservedDoneIds: string[];
  cancelledPlanIds: string[];
  stuckHandoff: StuckPlannerHandoff | null;
}

export async function executeBoundedReplanGate(params: {
  budget: SharedReplanBudget;
  goal: string;
  patchFingerprint: string;
  diffPreview: string;
  verifyOutput?: string | null;
  errorText?: string | null;
  errorKindOverride?: "code" | "environment";
  hasNewEvidence: boolean;
  allowedScopeFiles?: ReadonlyArray<string>;
  proposedScopeFiles?: ReadonlyArray<string>;
  effectUnknown?: boolean;
  evidenceRefs?: ReadonlyArray<string>;
  remainingTokens?: number;
  remainingCostUsd?: number | null;
  backoffDelayMs?: number;
  signal: AbortSignal;
  plan?: TaskPlanGraph;
  nextPlanItems?: Array<
    Omit<TaskPlanItem, "status" | "attempts" | "evidence" | "limits"> & {
      limits?: TaskPlanItemLimits;
      requireEvidence?: boolean;
    }
  >;
  expansionKey?: string;
}): Promise<BoundedReplanGateResult> {
  if (params.signal.aborted && !params.budget.isStopped()) {
    params.budget.stop();
  }
  const classified = classifyWorkflowFailureKind({
    verifyOutput: params.verifyOutput,
    diffPreview: params.diffPreview,
    errorText: params.errorText,
    effectUnknown: params.effectUnknown,
  });

  const decision = decideBoundedReplan({
    budget: params.budget,
    errorKind: params.errorKindOverride ?? classified.errorKind,
    hasNewEvidence: params.hasNewEvidence,
    patchFingerprint: params.patchFingerprint,
    diffPreview: params.diffPreview,
    allowedScopeFiles: params.allowedScopeFiles,
    proposedScopeFiles: params.proposedScopeFiles,
    effectUnknown: classified.effectUnknown,
  });

  if (decision.action !== "replan" && decision.action !== "retry_infra") {
    const snap = params.budget.snapshot();
    const handoff = buildStuckPlannerHandoff({
      goal: params.goal,
      stateSummary: `${decision.reasonCode}: ${decision.message} (strategy=${snap.strategyRevisionsUsed}/${snap.maxStrategyRevisions}, infra=${snap.infraRetriesUsed}/${snap.maxInfraRetries})`,
      evidenceRefs: params.evidenceRefs ?? [params.patchFingerprint],
      remainingTokens: params.remainingTokens ?? 0,
      remainingCostUsd: params.remainingCostUsd ?? null,
    });
    return {
      allowed: false,
      decision,
      backoffCancelledReason: null,
      preservedDoneIds: [],
      cancelledPlanIds: [],
      stuckHandoff: handoff,
    };
  }

  let preservedDoneIds: string[] = [];
  let cancelledPlanIds: string[] = [];
  if (decision.action === "replan" && params.plan && params.nextPlanItems && params.nextPlanItems.length > 0) {
    const rev = reviseAffectedPlanSubgraph({
      plan: params.plan,
      budget: params.budget,
      nextItems: params.nextPlanItems,
      expansionKey: params.expansionKey || `replan:gen${decision.generation}:r${decision.strategyRevisionsUsed}`,
      reason: classified.lineEndingMismatch.recommendedFix || decision.message,
    });
    if (!rev.ok) {
      const errText = (rev.errors ?? []).join("; ") || "Plan revision rejected.";
      const handoff = buildStuckPlannerHandoff({
        goal: params.goal,
        stateSummary: `plan_revision_rejected: ${errText}`,
        evidenceRefs: params.evidenceRefs ?? [params.patchFingerprint],
        remainingTokens: params.remainingTokens ?? 0,
        remainingCostUsd: params.remainingCostUsd ?? null,
      });
      return {
        allowed: false,
        decision: { ...decision, action: "blocked", reasonCode: "plan_revision_rejected", message: errText },
        backoffCancelledReason: null,
        preservedDoneIds: [],
        cancelledPlanIds: [],
        stuckHandoff: handoff,
      };
    }
    preservedDoneIds = rev.preservedDoneIds;
    cancelledPlanIds = rev.cancelledIds;
  }

  const delayMs = Math.max(0, params.backoffDelayMs ?? 0);
  if (delayMs > 0) {
    let ready = false;
    const expectedGen = params.budget.getGeneration();
    const waitRes = await runGenerationFencedBackoff({
      delayMs,
      expectedGeneration: expectedGen,
      getCurrentGeneration: () => params.budget.getGeneration(),
      signal: params.signal,
      onReady: () => {
        ready = true;
      },
    });
    if (!waitRes.executed || !ready) {
      return {
        allowed: false,
        decision: {
          ...decision,
          action: waitRes.cancelledReason === "aborted" ? "stopped" : "blocked",
          reasonCode: waitRes.cancelledReason || "backoff_cancelled",
          message: `Backoff fenced (${waitRes.cancelledReason}); dispatch suppressed.`,
        },
        backoffCancelledReason: waitRes.cancelledReason,
        preservedDoneIds,
        cancelledPlanIds,
        stuckHandoff: null,
      };
    }
  }

  return {
    allowed: true,
    decision,
    backoffCancelledReason: null,
    preservedDoneIds,
    cancelledPlanIds,
    stuckHandoff: null,
  };
}
