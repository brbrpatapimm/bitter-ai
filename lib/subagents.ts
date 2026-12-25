import "server-only";

export {
  MAX_PARALLEL_SUBAGENTS,
  SUBAGENT_CONCURRENCY_LIMIT,
  type SubagentPreset,
  type SubagentRoleKey,
  type SubagentRoutingMode,
  type SubagentRoutingPreferences,
  type SubagentTaskSpec,
  type AutoSubagentPlanInput,
  type AutoSubagentPlan,
  type PersistedSubagentSession,
  type SubagentRoutingTier,
} from "./subagents/types";

export {
  countTrackedRepoFiles,
  compressSubagentOutput,
  saveSubagentSession,
  getSubagentSession,
  listSubagentSessions,
} from "./subagents/sessions";

export {
  isCliModelId,
  getProviderIdFromModel,
  getProviderConcurrencyLimit,
  mapUiRoleToPreset,
  presetToUiRole,
  resolveSubagentModelChain,
  resolveTieredSubagentModelChain,
  resolveSessionSubagentModelChain,
  planAutoSubagents,
  resolveScoutStepBudget,
  resolveSubagentPreset,
  getSubagentCapabilities,
} from "./subagents/routing";

export { runSingleSubagent } from "./subagents/runner";

export {
  resumeSubagentSession,
  runWorktreeIsolatedSubagent,
  runParallelSubagents,
} from "./subagents/parallel";

export {
  TeamBudgetLedger,
  createTeamBudgetLedger,
  type BudgetReservationStatus,
  type DispatchBudgetPlan,
  type TeamBudgetConfig,
  type TeamBudgetDecisionEntry,
  type TeamBudgetReservationRecord,
  type TeamBudgetSnapshot,
  type TeamBudgetUsageRecord,
} from "./subagents/team-budget";

export {
  buildIsolatedDelegationPacket,
  DelegationBudgetPool,
  DelegationStopTree,
  evaluateDelegationReports,
  isTargetPermittedByScope,
  resolveChildPermissions,
  scheduleDelegationWaves,
  selectDelegationModels,
  type DelegationBatchPlan,
  type DelegationChildReport,
  type DelegationContextPacket,
  type DelegationRole,
  type EffectiveChildPermissions,
  type ParentDelegationPolicy,
  type ScheduledDelegationTask,
} from "./subagents/delegation";
