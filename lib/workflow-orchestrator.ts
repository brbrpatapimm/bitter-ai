import "server-only";

/**
 * Compatibility facade preserving the original `@/lib/workflow-orchestrator` public API.
 * Core responsibilities live in cohesive modules under `lib/workflow/`.
 */
export type { WorkflowStageTemplate } from "@/lib/workflow/types";
export {
  getPresetStageDefinitions,
  MAX_CONCURRENT_WORKFLOWS,
  MAX_PENDING_WORKFLOWS,
  MAX_WORKFLOW_AUTOFIX_ROUNDS,
} from "@/lib/workflow/presets";
export {
  hasBlockingReviewFindings,
  parseReviewerFindingsFromText,
} from "@/lib/workflow/parsers/findings-parser";
export { parseParallelSliceSpecs } from "@/lib/workflow/parsers/slice-parser";
export { pruneStaleWorkflowWorktrees } from "@/lib/workflow/git/worktree";
export {
  approveAndMergeWorkflowRun,
  discardWorkflowRun,
} from "@/lib/workflow/git/merge";
export { convertAuditRunToTasks } from "@/lib/workflow/audit-tasks";
export {
  enqueueWorkflowRun,
  requestChangesOnWorkflowRun,
  stopWorkflowRun,
} from "@/lib/workflow/orchestrator";
