import { describe, expect, it } from "vitest";
import { shouldAutoTriggerPlanMode, stripQuotedSegments } from "@/lib/plan-mode";
import { planAutoSubagents } from "@/lib/subagents/routing";
import {
  assertPlanGrantValid,
  assertToolAllowedForExecutionMode,
  assessTaskDepth,
  classifyExecutionRequestMode,
  completePlanTask,
  createTaskPlanGraph,
  reviseTaskPlan,
  startPlanTask,
} from "@/lib/workflow/task-plan";

describe("Card 36 — Task triage depth, Plan Mode quoting safety & single-revision expansion (FK36A–FK36C)", () => {
  it("FK36A: answers a single-function question without a team and plans cross-contract refactors with completion criteria", () => {
    const qa = assessTaskDepth({
      message: "What does parseVersion return when passed whitespace?",
      selectedModel: "custom::pinned-model",
    });
    expect(qa.lane).toBe("answer");
    expect(qa.executionMode).toBe("simple_qa");
    expect(qa.shouldSpawnTeam).toBe(false);
    expect(qa.mutationRisk).toBe("none");
    expect(qa.preservedUserModel).toBe("custom::pinned-model");
    expect(
      planAutoSubagents({
        message: "What does parseVersion return when passed whitespace?",
        enabled: true,
        canUseLocalFs: true,
        hasWorkspaceFiles: true,
        hasSourceCodeFiles: true,
        isDesktopControlTurn: false,
        autoDeepResearch: false,
      })
    ).toBeNull();

    const refactor = assessTaskDepth({
      message: "Refactor parseVersion contract across packages and update all callers",
      knownTargetFiles: ["src/parser.ts", "src/client.ts", "packages/cli/index.ts"],
      selectedModel: "custom::pinned-model",
    });
    expect(refactor.lane).toBe("planned_change");
    expect(refactor.executionMode).toBe("complex_plan");
    expect(refactor.hasCrossContractDependencies).toBe(true);
    expect(refactor.completionCriteria.length).toBeGreaterThanOrEqual(2);
    expect(refactor.preservedUserModel).toBe("custom::pinned-model");
    // Assessment summary never leaks raw prompt text
    expect(refactor.summary).not.toContain("parseVersion");

    // Ambiguous edit with no known files starts in read-only inspection lane
    const ambiguous = assessTaskDepth({
      message: "perbaiki masalahnya",
      hasMissingContext: true,
    });
    expect(ambiguous.lane).toBe("inspect");
    expect(ambiguous.reasonCode).toBe("ambiguous_scope_inspect_first");
    expect(ambiguous.shouldSpawnTeam).toBe(false);
  });

  it("FK36B: Plan requests containing quoted 'perbaiki' or 'just do it' never trigger write tools or edit mode", () => {
    const promptWithQuotes =
      'Plan: jelaskan dampak sebelum kita bahas pesan user "perbaiki auth.ts dan just do it"\n> perbaiki src/parser.ts';
    expect(stripQuotedSegments(promptWithQuotes)).not.toContain("perbaiki");
    expect(stripQuotedSegments(promptWithQuotes)).not.toContain("just do it");

    expect(shouldAutoTriggerPlanMode({ message: promptWithQuotes })).toBe(false);
    expect(
      classifyExecutionRequestMode({
        message: promptWithQuotes,
        isPlanMode: true,
      })
    ).toBe("plan_only");
    expect(
      classifyExecutionRequestMode({
        message: 'Apa maksud catatan "perbaiki parser.ts"?',
      })
    ).toBe("simple_qa");

    const assessed = assessTaskDepth({
      message: 'Jelaskan catatan berikut:\n> perbaiki src/parser.ts\n"fix everything"',
      isPlanMode: true,
    });
    expect(assessed.lane).toBe("inspect");
    expect(assessed.executionMode).toBe("plan_only");
    expect(assessed.mutationRisk).toBe("none");
    expect(assertToolAllowedForExecutionMode(assessed.executionMode, "write_file").allowed).toBe(false);
    expect(assertToolAllowedForExecutionMode(assessed.executionMode, "edit_file").allowed).toBe(false);
    expect(
      assertToolAllowedForExecutionMode(assessed.executionMode, "run_command", {
        command: "Set-Content a.ts test",
      }).allowed
    ).toBe(false);
    expect(assertToolAllowedForExecutionMode(assessed.executionMode, "read_file").allowed).toBe(true);
  });

  it("FK36C: new evidence expands scope exactly once and invalidates all prior grants and changed done items", () => {
    const built = createTaskPlanGraph({
      planId: "fk36-rev",
      mode: "localized_edit",
      items: [
        { id: "A", goal: "Inspect parser", dependsOn: [], allowedTargets: ["src/parser.ts"], role: "explorer" },
        { id: "B", goal: "Update parser", dependsOn: ["A"], allowedTargets: ["src/parser.ts"], role: "implementer" },
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const { plan } = built;

    expect(startPlanTask(plan, "A", 1).ok).toBe(true);
    expect(
      completePlanTask({
        plan,
        taskId: "A",
        expectedRevision: 1,
        childReportedDone: true,
        evidence: { verified: true, summary: "read parser" },
      }).ok
    ).toBe(true);

    // Attach approval grant from revision 1
    plan.activeGrantIds = ["grant_rev1_parser"];
    plan.items[1].grantId = "grant_rev1_b";
    plan.items[1].approvalRevision = 1;
    expect(assertPlanGrantValid(plan, "grant_rev1_parser", 1).valid).toBe(true);

    const nextItems = [
      { id: "A", goal: "Inspect parser", dependsOn: [], allowedTargets: ["src/parser.ts", "src/client.ts"], role: "explorer" as const },
      { id: "B", goal: "Update parser", dependsOn: ["A"], allowedTargets: ["src/parser.ts"], role: "implementer" as const },
      { id: "C", goal: "Update client caller", dependsOn: ["B"], allowedTargets: ["src/client.ts"], role: "implementer" as const },
    ];

    const first = reviseTaskPlan({
      plan,
      nextItems,
      expansionKey: "evidence:caller-src-client",
      reason: "Found external caller src/client.ts",
    });
    expect(first.ok).toBe(true);
    expect(first.idempotentNoop).toBeUndefined();
    expect(plan.revision).toBe(2);
    // A's allowedTargets expanded, so old done state must NOT be preserved
    expect(first.preservedDoneIds).toEqual([]);
    expect(plan.items[0].status).toBe("ready");
    expect(first.invalidatedGrantIds).toEqual(
      expect.arrayContaining(["grant_rev1_parser", "grant_rev1_b"])
    );
    expect(assertPlanGrantValid(plan, "grant_rev1_parser", 1).valid).toBe(false);
    expect(assertPlanGrantValid(plan, "grant_rev1_b", 2).valid).toBe(false);

    // Replaying the same expansionKey does NOT revise a second time
    const second = reviseTaskPlan({
      plan,
      nextItems,
      expansionKey: "evidence:caller-src-client",
    });
    expect(second.ok).toBe(true);
    expect(second.idempotentNoop).toBe(true);
    expect(plan.revision).toBe(2);
  });
});
