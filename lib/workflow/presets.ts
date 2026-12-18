import type { WorkflowPreset } from "@/lib/types";
import type { WorkflowStageTemplate } from "@/lib/workflow/types";

export const MAX_CONCURRENT_WORKFLOWS = 2;
export const MAX_PENDING_WORKFLOWS = 20;
export const MAX_WORKFLOW_AUTOFIX_ROUNDS = 2;

export function getPresetStageDefinitions(preset: WorkflowPreset): WorkflowStageTemplate[] {
  switch (preset) {
    case "plan_build_review":
      return [
        { stageKey: "plan", role: "Architect" },
        { stageKey: "implement", role: "Implement" },
        { stageKey: "review", role: "Independent Review" },
        { stageKey: "autofix", role: "Auto-Fix" },
        { stageKey: "verify", role: "Verify Gate" },
        { stageKey: "merge_gate", role: "Approve & Merge" },
      ];
    case "parallel_slices":
      return [
        { stageKey: "architect", role: "Slice Planner" },
        { stageKey: "implement_slices", role: "Parallel Coders" },
        { stageKey: "review", role: "Independent Review" },
        { stageKey: "autofix", role: "Auto-Fix" },
        { stageKey: "verify", role: "Verify Gate" },
        { stageKey: "merge_gate", role: "Approve & Merge" },
      ];
    case "deep_audit":
      return [
        { stageKey: "audit_domains", role: "Domain Auditors" },
        { stageKey: "aggregate", role: "Severity Aggregator" },
        { stageKey: "report", role: "Audit Report" },
      ];
    case "build_review_verify":
    default:
      return [
        { stageKey: "implement", role: "Implement" },
        { stageKey: "review", role: "Independent Review" },
        { stageKey: "autofix", role: "Auto-Fix" },
        { stageKey: "verify", role: "Verify Gate" },
        { stageKey: "merge_gate", role: "Approve & Merge" },
      ];
  }
}
