import { describe, expect, it } from "vitest";
import {
  completePlanTask,
  createTaskPlanGraph,
  startPlanTask,
} from "@/lib/workflow/task-plan";
import {
  decideBoundedReplan,
  diagnoseLineEndingMismatch,
  reviseAffectedPlanSubgraph,
  runGenerationFencedBackoff,
  SharedReplanBudget,
} from "@/lib/workflow/replan";

describe("Card 38 — Stuck detection, bounded replan & generation-fenced backoff (FK38A–FK38C)", () => {
  it("FK38A: diagnoses CRLF line-ending mismatch, replans only affected task, preserves done LF work, and normalizes cleanly", () => {
    const crlfSample = "export const a = 1;\r\nexport const b = 2;\r\n";
    const diag = diagnoseLineEndingMismatch(crlfSample);
    expect(diag.hasCrlf).toBe(true);
    expect(diag.crlfCount).toBe(2);
    expect(diag.recommendedFix).toMatch(/CRLF/i);

    const lfSample = "export const a = 1;\nexport const b = 2;\n";
    expect(diagnoseLineEndingMismatch(lfSample).hasCrlf).toBe(false);

    const budget = new SharedReplanBudget({ ownerId: "agent-a", maxStrategyRevisions: 2, maxInfraRetries: 1 });
    const decision = decideBoundedReplan({
      budget,
      errorKind: "code",
      hasNewEvidence: true,
      patchFingerprint: "fp-crlf-1",
      diffPreview: "- return s.split('\\n');\n+ return s.split(/\\r?\\n/);",
      allowedScopeFiles: ["src/parser.ts"],
      proposedScopeFiles: ["src/parser.ts"],
    });
    expect(decision.action).toBe("replan");
    expect(decision.strategyRevisionsUsed).toBe(1);

    const built = createTaskPlanGraph({
      planId: "fk38-dag",
      mode: "complex_plan",
      items: [
        { id: "lf-check", goal: "Keep LF fixtures passing", dependsOn: [], allowedTargets: ["src/lf.ts"], role: "verifier" },
        { id: "parser-fix", goal: "Initial split fix", dependsOn: [], allowedTargets: ["src/parser.ts"], role: "implementer" },
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    startPlanTask(built.plan, "lf-check", 1);
    completePlanTask({
      plan: built.plan,
      taskId: "lf-check",
      expectedRevision: 1,
      childReportedDone: true,
      evidence: { verified: true, summary: "LF tests green" },
    });

    const rev = reviseAffectedPlanSubgraph({
      plan: built.plan,
      budget,
      expansionKey: "replan:crlf-probe",
      reason: diag.recommendedFix ?? "CRLF mismatch",
      nextItems: [
        { id: "lf-check", goal: "Keep LF fixtures passing", dependsOn: [], allowedTargets: ["src/lf.ts"], role: "verifier" },
        { id: "parser-fix", goal: "Split on /\\r?\\n/ preserving LF", dependsOn: [], allowedTargets: ["src/parser.ts"], role: "implementer" },
      ],
    });
    expect(rev.ok).toBe(true);
    expect(rev.preservedDoneIds).toEqual(["lf-check"]);

    const normalized = crlfSample.replace(/\r\n/g, "\n");
    expect(normalized).toBe(lfSample);
  });

  it("FK38B: stops A -> B -> A oscillation before round 3, blocks scope expansion, cosmetic diffs, and shares budget across handoff", () => {
    const budget = new SharedReplanBudget({ ownerId: "agent-a", maxStrategyRevisions: 2, maxInfraRetries: 1 });

    // Round 1: patch A
    const r1 = decideBoundedReplan({
      budget,
      errorKind: "code",
      hasNewEvidence: true,
      patchFingerprint: "fp-A",
      diffPreview: "- const x = 1;\n+ const x = 2;",
      allowedScopeFiles: ["src/parser.ts"],
      proposedScopeFiles: ["src/parser.ts"],
    });
    expect(r1.action).toBe("replan");

    // Ownership transfers to agent-b: consumed budget MUST persist!
    const transferred = budget.transferOwnership("agent-b");
    expect(transferred.generation).toBe(2);
    expect(budget.snapshot().strategyRevisionsUsed).toBe(1);

    // Cosmetic-only tweak to patch A is rejected
    const cosmetic = decideBoundedReplan({
      budget,
      errorKind: "code",
      hasNewEvidence: true,
      patchFingerprint: "fp-A-comment",
      diffPreview: "- const x = 1;\n+ // comment\n+ const x =   2;",
      allowedScopeFiles: ["src/parser.ts"],
      proposedScopeFiles: ["src/parser.ts"],
    });
    expect(cosmetic.action).toBe("blocked");
    expect(cosmetic.reasonCode).toBe("cosmetic_patch");

    // Scope expansion beyond allowed files is denied
    const expanded = decideBoundedReplan({
      budget,
      errorKind: "code",
      hasNewEvidence: true,
      patchFingerprint: "fp-outside",
      diffPreview: "+ touch outside",
      allowedScopeFiles: ["src/parser.ts"],
      proposedScopeFiles: ["src/parser.ts", "src/secret.ts"],
    });
    expect(expanded.action).toBe("blocked");
    expect(expanded.reasonCode).toBe("scope_expansion_denied");

    // Round 2: patch B
    const r2 = decideBoundedReplan({
      budget,
      errorKind: "code",
      hasNewEvidence: true,
      patchFingerprint: "fp-B",
      diffPreview: "- const x = 1;\n+ const x = 3;",
      allowedScopeFiles: ["src/parser.ts"],
      proposedScopeFiles: ["src/parser.ts"],
    });
    expect(r2.action).toBe("replan");
    expect(r2.strategyRevisionsUsed).toBe(2);

    // Round 3: returning to patch A stops immediately as oscillation
    const r3 = decideBoundedReplan({
      budget,
      errorKind: "code",
      hasNewEvidence: true,
      patchFingerprint: "fp-A",
      diffPreview: "- const x = 1;\n+ const x = 2;",
      allowedScopeFiles: ["src/parser.ts"],
      proposedScopeFiles: ["src/parser.ts"],
    });
    expect(r3.action).toBe("blocked");
    expect(r3.reasonCode).toBe("oscillation_ab_loop");

    // Unknown side effect refuses blind retry
    const unknownEffect = decideBoundedReplan({
      budget,
      errorKind: "environment",
      hasNewEvidence: true,
      patchFingerprint: "fp-Z",
      diffPreview: "+ x",
      effectUnknown: true,
    });
    expect(unknownEffect.action).toBe("blocked");
    expect(unknownEffect.reasonCode).toBe("unknown_side_effect");

    // Infra retry allowed once, second blocked
    expect(
      decideBoundedReplan({
        budget,
        errorKind: "environment",
        hasNewEvidence: false,
        patchFingerprint: "fp-env",
        diffPreview: "",
      }).action
    ).toBe("retry_infra");
    expect(
      decideBoundedReplan({
        budget,
        errorKind: "environment",
        hasNewEvidence: false,
        patchFingerprint: "fp-env",
        diffPreview: "",
      }).action
    ).toBe("blocked");
  });

  it("FK38C: Stop cancels backoff timer immediately and stale-generation callbacks cannot run or write", async () => {
    const budget = new SharedReplanBudget({ ownerId: "agent-a" });
    const ac = new AbortController();
    let writes = 0;

    // Case 1: Stop aborts an active backoff timer
    const startedAt = Date.now();
    const pendingAbort = runGenerationFencedBackoff({
      delayMs: 5_000,
      expectedGeneration: budget.getGeneration(),
      getCurrentGeneration: () => budget.getGeneration(),
      signal: ac.signal,
      onReady: () => {
        writes += 1;
      },
    });
    setTimeout(() => {
      budget.stop();
      ac.abort();
    }, 25);
    const abortedResult = await pendingAbort;
    expect(abortedResult.executed).toBe(false);
    expect(abortedResult.cancelledReason).toBe("aborted");
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(writes).toBe(0);

    // Case 2: Ownership transfer bumps generation -> old callback refused before writing
    const freshBudget = new SharedReplanBudget({ ownerId: "agent-a" });
    const freshAc = new AbortController();
    const oldGen = freshBudget.getGeneration();
    const pendingStale = runGenerationFencedBackoff({
      delayMs: 40,
      expectedGeneration: oldGen,
      getCurrentGeneration: () => freshBudget.getGeneration(),
      signal: freshAc.signal,
      onReady: () => {
        writes += 1;
      },
    });
    freshBudget.transferOwnership("agent-b");
    const staleResult = await pendingStale;
    expect(staleResult.executed).toBe(false);
    expect(staleResult.cancelledReason).toBe("stale_generation");
    expect(writes).toBe(0);
  });
});
