import { describe, expect, it } from "vitest";
import {
  assertToolAllowedForExecutionMode,
  classifyExecutionRequestMode,
  completePlanTask,
  createTaskPlanGraph,
  getDispatchableTasks,
  mapTaskPlanToBitterSteps,
  reviseTaskPlan,
  startPlanTask,
  stopTaskPlan,
  validateTaskPlanItems,
} from "@/lib/workflow/task-plan";
import { parseValidatedSliceSpecs } from "@/lib/workflow/parsers/slice-parser";

describe("Card 16 — Inspectable, stoppable task-plan DAG and read-only plan policy", () => {
  it("classifies simple Q&A lightly without workflow and enforces read-only policy in plan-only mode", () => {
    expect(classifyExecutionRequestMode({ message: "What is SQLite WAL mode?" })).toBe("simple_qa");
    expect(classifyExecutionRequestMode({ message: "Apa itu OAuth PKCE?" })).toBe("simple_qa");
    expect(classifyExecutionRequestMode({ message: "/plan refactor auth module" })).toBe("plan_only");
    expect(classifyExecutionRequestMode({ message: "Fix typo in README.md", isPlanMode: true })).toBe("plan_only");
    expect(classifyExecutionRequestMode({ message: "Fix typo in README.md" })).toBe("localized_edit");
    expect(
      classifyExecutionRequestMode({
        message: "Refactor multi-module architecture across services with parallel slices",
      })
    ).toBe("complex_plan");

    // Plan-only blocks write/edit/mutating shell consistently across parent, subagent, and jobs
    expect(assertToolAllowedForExecutionMode("plan_only", "write_file").allowed).toBe(false);
    expect(assertToolAllowedForExecutionMode("plan_only", "edit_file").allowed).toBe(false);
    expect(
      assertToolAllowedForExecutionMode("plan_only", "run_command", { command: "git commit -m test" }).allowed
    ).toBe(false);
    expect(
      assertToolAllowedForExecutionMode("plan_only", "run_command", { command: "echo hi > out.txt" }).allowed
    ).toBe(false);
    // Read-only tools stay allowed in plan-only
    expect(assertToolAllowedForExecutionMode("plan_only", "read_file").allowed).toBe(true);
    expect(
      assertToolAllowedForExecutionMode("plan_only", "run_command", { command: "git status" }).allowed
    ).toBe(true);
  });

  it("enforces DAG dependencies (A->B, A->C, B+C->D), rejects cycles/dangling refs, and blocks unverified child claims", () => {
    // Reject cyclic graph and dangling dependency
    const cyclic = validateTaskPlanItems([
      { id: "A", goal: "Step A", dependsOn: ["B"] },
      { id: "B", goal: "Step B", dependsOn: ["A"] },
    ]);
    expect(cyclic.valid).toBe(false);
    expect(cyclic.errors[0]).toMatch(/cycle/i);

    const dangling = validateTaskPlanItems([
      { id: "A", goal: "Step A", dependsOn: ["MISSING"] },
    ]);
    expect(dangling.valid).toBe(false);
    expect(dangling.errors[0]).toMatch(/missing dependency/i);

    const parsedCycle = parseValidatedSliceSpecs(
      '```json\n{"slices":[{"id":"s1","dependsOn":["s2"],"prompt":"first"},{"id":"s2","dependsOn":["s1"],"prompt":"second"}]}\n```',
      "fallback"
    );
    expect(parsedCycle.ok).toBe(false);

    // Valid diamond DAG: A -> B, A -> C, (B, C) -> D
    const built = createTaskPlanGraph({
      planId: "plan-diamond",
      mode: "complex_plan",
      limits: { maxConcurrency: 2, maxSteps: 10 },
      items: [
        { id: "A", goal: "Audit schema", dependsOn: [], allowedTargets: ["lib/schema.ts"], role: "explorer" },
        { id: "B", goal: "Update API handler", dependsOn: ["A"], allowedTargets: ["app/api/x.ts"], role: "implementer" },
        { id: "C", goal: "Update UI view", dependsOn: ["A"], allowedTargets: ["components/x.tsx"], role: "implementer" },
        { id: "D", goal: "Run integration tests", dependsOn: ["B", "C"], allowedTargets: ["tests/x.test.ts"], role: "verifier" },
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const { plan } = built;

    // Initially only A is dispatchable
    expect(getDispatchableTasks(plan).map((t) => t.id)).toEqual(["A"]);
    expect(startPlanTask(plan, "A", 1).ok).toBe(true);

    // Child claiming done WITHOUT verified evidence CANNOT mark A done!
    const unverifiedClaim = completePlanTask({
      plan,
      taskId: "A",
      expectedRevision: 1,
      childReportedDone: true,
      evidence: { verified: false, summary: "child says done" },
    });
    expect(unverifiedClaim.ok).toBe(false);
    expect(unverifiedClaim.status).toBe("verifying");
    expect(getDispatchableTasks(plan)).toEqual([]);

    // Verified evidence completes A -> BOTH B and C become ready in parallel, D still pending!
    const verifiedA = completePlanTask({
      plan,
      taskId: "A",
      expectedRevision: 1,
      childReportedDone: true,
      evidence: { verified: true, command: "npm run test:unit", summary: "schema audited" },
    });
    expect(verifiedA.ok).toBe(true);
    expect(getDispatchableTasks(plan).map((t) => t.id)).toEqual(["B", "C"]);

    // Start both B and C, finish only B -> D must STILL wait for C!
    expect(startPlanTask(plan, "B", 1).ok).toBe(true);
    expect(startPlanTask(plan, "C", 1).ok).toBe(true);
    expect(
      completePlanTask({
        plan,
        taskId: "B",
        expectedRevision: 1,
        childReportedDone: true,
        evidence: { verified: true, summary: "API tests green" },
      }).ok
    ).toBe(true);
    expect(getDispatchableTasks(plan)).toEqual([]);

    // Finish C -> now D unlocks!
    expect(
      completePlanTask({
        plan,
        taskId: "C",
        expectedRevision: 1,
        childReportedDone: true,
        evidence: { verified: true, summary: "UI tests green" },
      }).ok
    ).toBe(true);
    expect(getDispatchableTasks(plan).map((t) => t.id)).toEqual(["D"]);

    // Projects cleanly onto Bitter's UI PlanStep[]
    const uiSteps = mapTaskPlanToBitterSteps(plan);
    expect(uiSteps.map((s) => s.status)).toEqual(["done", "done", "done", "pending"]);
  });

  it("revises plan mid-flight without running stale revision tasks, enforces limits, and blocks all new tasks after Stop", () => {
    const built = createTaskPlanGraph({
      planId: "plan-rev",
      mode: "complex_plan",
      limits: { maxSteps: 5, maxProviderCalls: 5, maxTotalDurationMs: 60_000, maxConcurrency: 2 },
      nowMs: 1_000,
      items: [
        { id: "A", goal: "Read baseline", dependsOn: [], allowedTargets: ["a.ts"], role: "explorer" },
        { id: "B", goal: "Old path edit", dependsOn: ["A"], allowedTargets: ["old.ts"], role: "implementer" },
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const { plan } = built;

    startPlanTask(plan, "A", 1, 1_100);
    completePlanTask({
      plan,
      taskId: "A",
      expectedRevision: 1,
      childReportedDone: true,
      evidence: { verified: true, summary: "baseline ok" },
    });

    // Mid-flight user direction change -> revision 2 cancels obsolete B, keeps done A, adds new C
    const revised = reviseTaskPlan({
      plan,
      nextItems: [
        { id: "A", goal: "Read baseline", dependsOn: [], allowedTargets: ["a.ts"], role: "explorer" },
        { id: "C", goal: "New path edit", dependsOn: ["A"], allowedTargets: ["new.ts"], role: "implementer" },
      ],
    });
    expect(revised.ok).toBe(true);
    expect(plan.revision).toBe(2);
    expect(revised.preservedDoneIds).toEqual(["A"]);
    expect(revised.cancelledIds).toEqual(["B"]);

    // Stale revision-1 dispatch or completion MUST be rejected!
    expect(startPlanTask(plan, "C", 1, 1_200).ok).toBe(false);
    expect(
      completePlanTask({
        plan,
        taskId: "C",
        expectedRevision: 1,
        childReportedDone: true,
        evidence: { verified: true },
      }).ok
    ).toBe(false);

    // Exhausting step budget saves nextRequirement and blocks further dispatch
    plan.usage.stepsUsed = 5;
    expect(getDispatchableTasks(plan, 1_300)).toEqual([]);
    expect(plan.savedNextRequirement).toMatch(/Step limit reached/i);

    // Reset steps then trigger Stop -> cancels C and blocks ANY new task!
    plan.usage.stepsUsed = 1;
    const cancelled = stopTaskPlan(plan, "User pressed Stop");
    expect(cancelled).toEqual(["C"]);
    expect(getDispatchableTasks(plan, 1_400)).toEqual([]);
    expect(startPlanTask(plan, "C", 2, 1_400).ok).toBe(false);
  });
});
