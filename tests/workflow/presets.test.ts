import { describe, expect, it } from "vitest";
import {
  getPresetStageDefinitions,
  MAX_CONCURRENT_WORKFLOWS,
  MAX_PENDING_WORKFLOWS,
  MAX_WORKFLOW_AUTOFIX_ROUNDS,
} from "@/lib/workflow-orchestrator";

describe("workflow presets & limits", () => {
  it("preserves public concurrency and autofix bounds", () => {
    expect(MAX_CONCURRENT_WORKFLOWS).toBe(2);
    expect(MAX_PENDING_WORKFLOWS).toBe(20);
    expect(MAX_WORKFLOW_AUTOFIX_ROUNDS).toBe(2);
  });

  it("returns 5 stages for build_review_verify", () => {
    const stages = getPresetStageDefinitions("build_review_verify");
    expect(stages.map((s) => s.stageKey)).toEqual([
      "implement",
      "review",
      "autofix",
      "verify",
      "merge_gate",
    ]);
  });

  it("returns 6 stages for plan_build_review", () => {
    const stages = getPresetStageDefinitions("plan_build_review");
    expect(stages.map((s) => s.stageKey)).toEqual([
      "plan",
      "implement",
      "review",
      "autofix",
      "verify",
      "merge_gate",
    ]);
  });

  it("returns 6 stages for parallel_slices", () => {
    const stages = getPresetStageDefinitions("parallel_slices");
    expect(stages.map((s) => s.stageKey)).toEqual([
      "architect",
      "implement_slices",
      "review",
      "autofix",
      "verify",
      "merge_gate",
    ]);
  });

  it("returns 3 read-only stages for deep_audit", () => {
    const stages = getPresetStageDefinitions("deep_audit");
    expect(stages.map((s) => s.stageKey)).toEqual([
      "audit_domains",
      "aggregate",
      "report",
    ]);
  });
});
