import "server-only";
import type OpenAI from "openai";
import type { CheckpointOwner } from "@/lib/checkpoints";
import type { SubagentRunResult } from "@/lib/types";

export type SubagentPreset =
  | "planner"
  | "verifier"
  | "reviewer"
  | "coder"
  | "researcher"
  | "custom";

export type SubagentRoutingTier = "fast" | "smart";
export type SubagentRoutingMode = "inherit_parent" | "auto" | "custom";
export type SubagentRoleKey = "planner" | "explorer" | "coder" | "reviewer" | "verifier";

export interface SubagentRoutingPreferences {
  mode: SubagentRoutingMode;
  allowCrossProviderFallback: boolean;
  roleModels: Partial<Record<SubagentRoleKey, string>>;
  allowedFallbackModels?: string[];
  pinnedRoles?: Partial<Record<SubagentRoleKey, boolean>>;
}

export interface SubagentTaskSpec {
  role: string;
  prompt: string;
  allowWrite?: boolean;
  preset?: SubagentPreset;
  /** Optional workspace isolation mode: "worktree" isolates parallel writer sub-agents in a detached Git worktree and merges clean diffs back. */
  workspace?: "inherit" | "worktree";
  /** Optional explicit model chain override (used by Tiered Routing & Multi-Model Tournament). */
  modelChainOverride?: string[];
  /** Optional explicit routing mode / pin / fallback policy for this child task (R01-R05). */
  routingMode?: SubagentRoutingMode;
  pinnedModel?: string | null;
  allowCrossProviderFallback?: boolean;
  allowedFallbackModels?: string[];
  /** Optional least-privilege allowed relative file/folder targets for write isolation. */
  allowedTargets?: string[];
  /** Optional forbidden relative file/folder targets that must never be modified. */
  forbiddenTargets?: string[];
  /** Optional persistent agent profile ID (Card 22); omitted for ephemeral one-off sub-agents. */
  agentProfileId?: string;
  /** Optional authenticated owner ID paired with `agentProfileId`. */
  ownerId?: string;
  /** Optional base data dir override for isolated persistent profile tests. */
  workforceDataDir?: string;
}

export interface AutoSubagentPlanInput {
  message: string;
  enabled: boolean;
  canUseLocalFs: boolean;
  hasWorkspaceFiles: boolean;
  hasImageAttachment?: boolean;
  hasSourceCodeFiles?: boolean;
  isDesktopControlTurn: boolean;
  autoDeepResearch: boolean;
  isPlanMode?: boolean;
  /** Optional tracked Git file count enabling automatic Fast-Scout on giant repos (>=500 files). */
  repoFileCount?: number;
  /** Whether the conversation already has prior turns (helps distinguish casual follow-up questions from fresh codebase audits). */
  hasPriorConversationTurns?: boolean;
}

export interface AutoSubagentPlan {
  reason: "audit_investigate" | "multi_module_build" | "explicit_parallel" | "giant_repo_fast_scout";
  tasks: SubagentTaskSpec[];
}

export interface PersistedSubagentSession {
  id: string;
  role: string;
  preset: SubagentPreset;
  allowWrite: boolean;
  canUseLocalFs: boolean;
  localCwd: string;
  allowMutations: boolean;
  modelChain: string[];
  pinnedModel?: string | null;
  routingMode?: SubagentRoutingMode;
  allowCrossProviderFallback?: boolean;
  allowedFallbackModels?: string[];
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  lastUsedAt: number;
  agentProfileId?: string;
  ownerId?: string;
  workforceDataDir?: string;
}

export interface RunSubagentOptions {
  spec: SubagentTaskSpec;
  modelChain: string[];
  canUseLocalFs: boolean;
  localCwd: string;
  persistLocalCwd?: string;
  allowMutations: boolean;
  isPlanMode?: boolean;
  routingMode?: SubagentRoutingMode;
  parentGroupId?: string;
  queueWaitMs?: number;
  liveModels?: import("@/lib/models").AvailableModel[];
  pinnedModel?: string | null;
  allowCrossProviderFallback?: boolean;
  allowedFallbackModels?: string[];
  contextWindowByModel?: ReadonlyMap<string, number>;
  teamBudget?: import("./team-budget").TeamBudgetLedger;
  reservationId?: string;
  fileMap: Map<string, string>;
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxSteps?: number;
  perStepTimeoutMs?: number;
  maxTokens?: number;
  disableTools?: boolean;
  reuseId?: string;
  existingMessages?: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  onProgress?: (update: SubagentRunResult) => void;
  onStepLabel?: (label: string) => void;
}

export const MAX_PARALLEL_SUBAGENTS = 8;
export const SUBAGENT_CONCURRENCY_LIMIT = 4;
