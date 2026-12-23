import type { AvailableModel } from "@/lib/models";
import type {
  WorkflowAutonomy,
  WorkflowPreset,
  WorkflowRunData,
} from "@/lib/types";

export interface WorkflowStageTemplate {
  stageKey: string;
  role: string;
}

export interface OrchestratorRuntimeState {
  controllers: Map<string, AbortController>;
  runningIds: Set<string>;
  runningPromises: Map<string, Promise<void>>;
  pendingQueue: Array<{ runId: string; feedback?: string }>;
  mergeLocks: Map<string, Promise<void>>;
}

export interface EnqueueWorkflowInput {
  taskId?: string | null;
  workspaceId: string;
  workspaceName?: string;
  workspaceCwd?: string | null;
  title?: string;
  prompt: string;
  preset?: WorkflowPreset;
  autonomy?: WorkflowAutonomy;
  model?: string | null;
}

export interface WorkflowActionResult {
  ok: boolean;
  message: string;
  run?: WorkflowRunData | null;
  decisionId?: string | null;
  patchFingerprint?: string | null;
  decisionStatus?: "untested" | "cancelled" | "failed" | "stale" | "blocked" | "verified" | null;
  reasons?: string[];
}

export interface PatchManifestEntry {
  path: string;
  operation: "added" | "modified" | "deleted" | "renamed" | "copied" | "untracked";
  staged: boolean;
  unstaged: boolean;
  renameFrom?: string | null;
  mode: string;
  isBinary: boolean;
  bytesSha256: string | null;
  stagedSha256?: string | null;
}

export interface WorktreeDiffSnapshot {
  changedFiles: string[];
  diffPreview: string;
  insertions: number;
  deletions: number;
  baseSha?: string;
  fullChangedFiles?: string[];
  fingerprintVersion?: number;
  patchManifest?: PatchManifestEntry[];
  manifestComplete?: boolean;
  patchFingerprint?: string;
}

export interface WorkflowRoutingDecision {
  requestedModel: string;
  actualSmartModel: string | null;
  actualFastModel: string | null;
  actualReviewerModel: string | null;
  fallbackReason: string | null;
  pinnedUnavailable: boolean;
  sameModelReviewerSession: boolean;
  paidFallbackAllowed: boolean;
  rejectedModels: Array<{ id: string; reason: string }>;
}

export interface ResolvedWorkflowModels {
  isExplicitCustomModel: boolean;
  effectiveSmart: string[];
  effectiveFast: string[];
  reviewerChain: string[];
  liveModels: AvailableModel[];
  routingDecision?: WorkflowRoutingDecision;
}

export interface MutatingExecutionContext {
  run: WorkflowRunData;
  runId: string;
  gitRoot: string;
  workCwd: string;
  models: ResolvedWorkflowModels;
  emptyFileMap: Map<string, string>;
  signal: AbortSignal;
  stageIdxOf: (key: string) => number;
  teamBudget?: import("@/lib/subagents/team-budget").TeamBudgetLedger;
  replanBudget?: import("@/lib/workflow/replan").SharedReplanBudget;
  allowedScopeFiles?: ReadonlyArray<string>;
  replanBackoffDelayMs?: number;
  taskPlan?: import("@/lib/workflow/task-plan").TaskPlanGraph;
  effectUnknown?: boolean;
  oracleHash?: string | null;
  reviewedOracleHash?: string | null;
  mandatoryClaims?: ReadonlyArray<import("@/lib/workflow/review-loop-guard").ReviewClaim>;
  previousFileHashes?: Record<string, string>;
  currentFileHashes?: Record<string, string>;
  timelineOwnerId?: string;
  timelineBaseDataDir?: string;
}
