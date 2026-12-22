import type { PlanStep } from "@/lib/types";
import {
  isMutatingToolBlockedInPlanMode,
  shouldAutoTriggerPlanMode,
  stripQuotedSegments,
} from "@/lib/plan-mode";

export type RequestExecutionMode =
  | "simple_qa"
  | "plan_only"
  | "localized_edit"
  | "complex_plan";

export type TaskDepthLane =
  | "answer"
  | "inspect"
  | "focused_change"
  | "planned_change";

export interface TaskAssessment {
  lane: TaskDepthLane;
  executionMode: RequestExecutionMode;
  explicitIntent: "question" | "plan" | "inspect" | "edit" | "refactor" | "unknown";
  mutationRisk: "none" | "low" | "medium" | "high";
  estimatedScope: "none" | "single_file" | "multi_module" | "unknown";
  uncertainty: "low" | "medium" | "high";
  hasCrossContractDependencies: boolean;
  needsClarification: boolean;
  shouldSpawnTeam: boolean;
  preservedUserModel: string | null;
  missingData: string[];
  reasonCode: string;
  completionCriteria: string[];
  summary: string;
}

export type TaskPlanRole =
  | "explorer"
  | "planner"
  | "implementer"
  | "reviewer"
  | "verifier";

export type TaskPlanItemStatus =
  | "pending"
  | "ready"
  | "running"
  | "verifying"
  | "awaiting_approval"
  | "blocked"
  | "done"
  | "failed"
  | "cancelled";

export interface TaskPlanCompletionEvidence {
  required: boolean;
  verified: boolean;
  command?: string;
  summary?: string;
  verifiedAt?: string;
}

export interface TaskPlanItemLimits {
  maxSteps?: number;
  maxDurationMs?: number;
  maxRetries?: number;
  maxCalls?: number;
}

export interface TaskPlanItem {
  id: string;
  goal: string;
  dependsOn: string[];
  allowedTargets: string[];
  role: TaskPlanRole;
  limits: TaskPlanItemLimits;
  evidence: TaskPlanCompletionEvidence;
  status: TaskPlanItemStatus;
  attempts: number;
  lastError?: string;
  grantId?: string;
  approvalRevision?: number;
}

export interface TaskPlanGlobalLimits {
  maxSteps: number;
  maxTotalDurationMs: number;
  maxConcurrency: number;
  maxRetriesPerTask: number;
  maxProviderCalls: number;
  maxCostUsd?: number | null;
}

export interface TaskPlanUsage {
  stepsUsed: number;
  providerCallsUsed: number;
  spentCostUsd: number;
  startedAtMs: number;
}

export interface TaskPlanGraph {
  planId: string;
  revision: number;
  mode: RequestExecutionMode;
  stopped: boolean;
  stopReason: string | null;
  limits: TaskPlanGlobalLimits;
  usage: TaskPlanUsage;
  items: TaskPlanItem[];
  savedNextRequirement: string | null;
  activeGrantIds?: string[];
  invalidatedGrantIds?: string[];
  appliedRevisionKeys?: string[];
}

export interface TaskPlanValidationResult {
  valid: boolean;
  errors: string[];
  topologicalOrder: string[];
}

const SIMPLE_QA_RE =
  /^(?:what\s+(?:is|does)|explain|apa\s+(?:itu|fungsi)|jelaskan|how\s+does|bagaimana\s+cara\s+kerja|define|compare|bandingkan|berapa|calculate|hitung|hi\b|hello\b|halo\b)/i;
const INSPECT_ONLY_RE =
  /\b(?:inspect|investigate|trace|check|cek|periksa|telusuri|audit|review|diagnos[ae]|read)\b/i;
const EDIT_INTENT_RE =
  /\b(?:edit|fix|ubah|perbaiki|patch|refactor|rename|implement|tambah(?:kan)?|hapus|delete|migrate|migrasi|update|create|buat(?:kan)?)\b/i;
const REFACTOR_CONTRACT_RE =
  /\b(?:refactor|contract|kontrak|migra(?:te|si|tion)|breaking\s+change|cross[- ]?module|lintas\s+(?:modul|kontrak|paket)|public\s+api)\b/i;
const MULTI_MODULE_RE =
  /\b(?:multi[- ]?module|across\s+(?:services|modules|packages|files)|lintas\s+(?:modul|kontrak|paket|service)|end[- ]?to[- ]?end|architecture|arsitektur|roadmap|workflow|pipeline|migration\s+plan|dan\s+verifikasi\s+seluruh|several\s+packages|parallel\s+slices)\b/i;
const AMBIGUOUS_SCOPE_RE =
  /\b(?:something\s+is\s+broken|fix\s+the\s+issue|perbaiki\s+masalah(?:nya)?|not\s+working|tidak\s+jalan|it\s+fails|semuanya\s+rusak|somewhere)\b/i;

function normalizeStringList(values: ReadonlyArray<string>): string[] {
  return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean))).sort();
}

function sameStringList(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  const left = normalizeStringList(a);
  const right = normalizeStringList(b);
  if (left.length !== right.length) return false;
  return left.every((val, idx) => val === right[idx]);
}

/**
 * Classifies an incoming user prompt into one of four execution modes so direct
 * questions stay lightweight while plan-only and complex multi-step plans enforce
 * strict read-only / DAG governance. Quoted terms never trigger edit intent.
 */
export function classifyExecutionRequestMode(params: {
  message: string;
  isPlanMode?: boolean;
  hasExplicitDependencies?: boolean;
}): RequestExecutionMode {
  if (params.isPlanMode) return "plan_only";
  const raw = (params.message || "").trim();
  if (!raw) return "simple_qa";
  if (/^\/plan\b/i.test(raw)) return "plan_only";
  if (params.hasExplicitDependencies) return "complex_plan";

  const msg = stripQuotedSegments(raw);
  if (!msg) return "simple_qa";

  if (SIMPLE_QA_RE.test(msg) && !EDIT_INTENT_RE.test(msg) && !MULTI_MODULE_RE.test(msg)) {
    return "simple_qa";
  }
  if (
    MULTI_MODULE_RE.test(msg) ||
    REFACTOR_CONTRACT_RE.test(msg) ||
    shouldAutoTriggerPlanMode({ message: raw })
  ) {
    return "complex_plan";
  }
  if (EDIT_INTENT_RE.test(msg)) {
    return "localized_edit";
  }
  return "simple_qa";
}

/**
 * Evaluates explicit intent, mutation risk, known scope, uncertainty, and
 * dependencies without relying on prompt length alone or logging raw prompts.
 */
export function assessTaskDepth(params: {
  message: string;
  isPlanMode?: boolean;
  hasExplicitDependencies?: boolean;
  knownTargetFiles?: string[];
  repoFileCount?: number;
  selectedModel?: string | null;
  hasMissingContext?: boolean;
}): TaskAssessment {
  const raw = (params.message || "").trim();
  const unquoted = stripQuotedSegments(raw);
  const preservedUserModel = params.selectedModel?.trim() || null;
  const knownFiles = normalizeStringList(params.knownTargetFiles ?? []);
  const explicitPlan = Boolean(params.isPlanMode) || /^\/plan\b/i.test(raw);
  const hasRefactorOrContract = REFACTOR_CONTRACT_RE.test(unquoted);
  const hasMultiModule =
    MULTI_MODULE_RE.test(unquoted) ||
    Boolean(params.hasExplicitDependencies) ||
    knownFiles.length >= 3;
  const hasEdit = EDIT_INTENT_RE.test(unquoted);
  const hasInspect = INSPECT_ONLY_RE.test(unquoted);
  const hasQa = SIMPLE_QA_RE.test(unquoted);
  const ambiguous = Boolean(params.hasMissingContext) || AMBIGUOUS_SCOPE_RE.test(unquoted);

  const executionMode = classifyExecutionRequestMode({
    message: raw,
    isPlanMode: params.isPlanMode,
    hasExplicitDependencies: params.hasExplicitDependencies,
  });

  if (explicitPlan || executionMode === "plan_only") {
    return {
      lane: "inspect",
      executionMode: "plan_only",
      explicitIntent: "plan",
      mutationRisk: "none",
      estimatedScope: hasMultiModule ? "multi_module" : knownFiles.length === 1 ? "single_file" : "unknown",
      uncertainty: ambiguous ? "high" : "low",
      hasCrossContractDependencies: hasRefactorOrContract || hasMultiModule,
      needsClarification: false,
      shouldSpawnTeam: false,
      preservedUserModel,
      missingData: ambiguous ? ["target_scope"] : [],
      reasonCode: "plan_mode_readonly",
      completionCriteria: ["Return an approved read-only plan before any write tool runs."],
      summary: "Plan mode enforced as read-only inspection.",
    };
  }

  if (hasQa && !hasEdit && !hasMultiModule && !hasRefactorOrContract) {
    return {
      lane: "answer",
      executionMode: "simple_qa",
      explicitIntent: "question",
      mutationRisk: "none",
      estimatedScope: "none",
      uncertainty: "low",
      hasCrossContractDependencies: false,
      needsClarification: false,
      shouldSpawnTeam: false,
      preservedUserModel,
      missingData: [],
      reasonCode: "single_function_qa",
      completionCriteria: [],
      summary: "Direct answer without subagent team.",
    };
  }

  if (hasMultiModule || (hasRefactorOrContract && (hasEdit || knownFiles.length >= 2))) {
    return {
      lane: "planned_change",
      executionMode: "complex_plan",
      explicitIntent: hasRefactorOrContract ? "refactor" : "edit",
      mutationRisk: "high",
      estimatedScope: "multi_module",
      uncertainty: ambiguous ? "high" : "medium",
      hasCrossContractDependencies: hasRefactorOrContract || Boolean(params.hasExplicitDependencies),
      needsClarification: Boolean(params.hasMissingContext && knownFiles.length === 0),
      shouldSpawnTeam: true,
      preservedUserModel,
      missingData: params.hasMissingContext ? ["contract_boundaries"] : [],
      reasonCode: hasRefactorOrContract ? "cross_contract_plan" : "multi_module_plan",
      completionCriteria: [
        "Map affected definitions, callers, and contracts before mutating.",
        "Run targeted verification for every modified module and negative controls.",
        "Confirm Undo/rollback preserves unrelated user edits.",
      ],
      summary: "Cross-module plan with explicit completion criteria.",
    };
  }

  if (hasEdit && (ambiguous || (knownFiles.length === 0 && !/\.[a-z0-9]{1,8}\b/i.test(unquoted)))) {
    return {
      lane: "inspect",
      executionMode: "localized_edit",
      explicitIntent: "edit",
      mutationRisk: "medium",
      estimatedScope: "unknown",
      uncertainty: "high",
      hasCrossContractDependencies: false,
      needsClarification: false,
      shouldSpawnTeam: false,
      preservedUserModel,
      missingData: ["target_files"],
      reasonCode: "ambiguous_scope_inspect_first",
      completionCriteria: [
        "Inspect repository files read-only first, then escalate plan if scope expands.",
      ],
      summary: "Scope is unclear; start with read-only inspection.",
    };
  }

  if (hasEdit) {
    return {
      lane: "focused_change",
      executionMode: "localized_edit",
      explicitIntent: "edit",
      mutationRisk: "low",
      estimatedScope: knownFiles.length > 1 ? "multi_module" : "single_file",
      uncertainty: "low",
      hasCrossContractDependencies: false,
      needsClarification: false,
      shouldSpawnTeam: false,
      preservedUserModel,
      missingData: [],
      reasonCode: "localized_edit",
      completionCriteria: ["Apply minimal patch and verify affected tests."],
      summary: "Focused single-scope change.",
    };
  }

  if (hasInspect) {
    return {
      lane: "inspect",
      executionMode: "simple_qa",
      explicitIntent: "inspect",
      mutationRisk: "none",
      estimatedScope: knownFiles.length > 1 ? "multi_module" : "single_file",
      uncertainty: "low",
      hasCrossContractDependencies: false,
      needsClarification: false,
      shouldSpawnTeam: false,
      preservedUserModel,
      missingData: [],
      reasonCode: "read_only_inspect",
      completionCriteria: [],
      summary: "Read-only inspection requested.",
    };
  }

  return {
    lane: "answer",
    executionMode: "simple_qa",
    explicitIntent: "unknown",
    mutationRisk: "none",
    estimatedScope: "none",
    uncertainty: "medium",
    hasCrossContractDependencies: false,
    needsClarification: false,
    shouldSpawnTeam: false,
    preservedUserModel,
    missingData: [],
    reasonCode: "default_direct_answer",
    completionCriteria: [],
    summary: "Direct response without mutating tools.",
  };
}

export function assertToolAllowedForExecutionMode(
  mode: RequestExecutionMode,
  toolName: string,
  args?: Record<string, unknown>
): { allowed: boolean; reason: string | null } {
  if (mode === "plan_only" && isMutatingToolBlockedInPlanMode(toolName, args)) {
    return {
      allowed: false,
      reason: `Tool "${toolName}" is blocked in plan-only mode (read-only policy applies to parent, child subagents, and jobs).`,
    };
  }
  return { allowed: true, reason: null };
}

/**
 * Validates unique task IDs, existing dependency references, and acyclicity (DAG).
 */
export function validateTaskPlanItems(
  items: ReadonlyArray<Pick<TaskPlanItem, "id" | "goal" | "dependsOn">>
): TaskPlanValidationResult {
  const errors: string[] = [];
  const byId = new Map<string, Pick<TaskPlanItem, "id" | "goal" | "dependsOn">>();

  for (const item of items) {
    const id = (item.id || "").trim();
    if (!id) {
      errors.push("Task item is missing a stable non-empty id.");
      continue;
    }
    if (byId.has(id)) {
      errors.push(`Duplicate task id detected: "${id}".`);
      continue;
    }
    if (!item.goal || !item.goal.trim()) {
      errors.push(`Task "${id}" is missing a goal.`);
    }
    byId.set(id, item);
  }

  for (const [id, item] of byId.entries()) {
    for (const dep of item.dependsOn) {
      if (dep === id) {
        errors.push(`Task "${id}" cannot depend on itself.`);
      } else if (!byId.has(dep)) {
        errors.push(`Task "${id}" references missing dependency "${dep}".`);
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, topologicalOrder: [] };
  }

  // Kahn's algorithm for deterministic topological ordering & cycle detection
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const [id, item] of byId.entries()) {
    inDegree.set(id, item.dependsOn.length);
    for (const dep of item.dependsOn) {
      const list = dependents.get(dep) ?? [];
      list.push(id);
      dependents.set(dep, list);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    topologicalOrder.push(cur);
    for (const next of dependents.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (topologicalOrder.length !== byId.size) {
    const cycleIds = Array.from(byId.keys()).filter((id) => !topologicalOrder.includes(id));
    return {
      valid: false,
      errors: [`Dependency cycle detected involving tasks: ${cycleIds.join(", ")}.`],
      topologicalOrder: [],
    };
  }

  return { valid: true, errors: [], topologicalOrder };
}

function refreshReadyStatuses(plan: TaskPlanGraph): void {
  if (plan.stopped) return;
  const statusById = new Map(plan.items.map((i) => [i.id, i.status]));
  for (const item of plan.items) {
    if (item.status !== "pending" && item.status !== "ready") continue;
    const anyDepFailedOrCancelled = item.dependsOn.some((d) => {
      const st = statusById.get(d);
      return st === "failed" || st === "cancelled" || st === "blocked";
    });
    if (anyDepFailedOrCancelled) {
      item.status = "blocked";
      continue;
    }
    const allDepsDone = item.dependsOn.every((d) => statusById.get(d) === "done");
    item.status = allDepsDone ? "ready" : "pending";
  }
}

export function createTaskPlanGraph(params: {
  planId: string;
  mode: RequestExecutionMode;
  items: Array<
    Omit<TaskPlanItem, "status" | "attempts" | "evidence" | "limits"> & {
      limits?: TaskPlanItemLimits;
      requireEvidence?: boolean;
    }
  >;
  limits?: Partial<TaskPlanGlobalLimits>;
  nowMs?: number;
}): { ok: true; plan: TaskPlanGraph } | { ok: false; errors: string[] } {
  const normalized: TaskPlanItem[] = params.items.map((raw) => ({
    id: raw.id.trim(),
    goal: raw.goal.trim(),
    dependsOn: Array.from(new Set(raw.dependsOn.map((d) => d.trim()).filter(Boolean))),
    allowedTargets: Array.from(new Set(raw.allowedTargets.map((t) => t.trim()).filter(Boolean))),
    role: raw.role,
    limits: raw.limits ?? {},
    evidence: { required: raw.requireEvidence !== false, verified: false },
    status: "pending",
    attempts: 0,
  }));

  const validation = validateTaskPlanItems(normalized);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }

  const plan: TaskPlanGraph = {
    planId: params.planId,
    revision: 1,
    mode: params.mode,
    stopped: false,
    stopReason: null,
    limits: {
      maxSteps: params.limits?.maxSteps ?? 24,
      maxTotalDurationMs: params.limits?.maxTotalDurationMs ?? 7 * 60_000,
      maxConcurrency: Math.max(1, params.limits?.maxConcurrency ?? 2),
      maxRetriesPerTask: Math.max(0, params.limits?.maxRetriesPerTask ?? 2),
      maxProviderCalls: params.limits?.maxProviderCalls ?? 40,
      maxCostUsd: params.limits?.maxCostUsd ?? null,
    },
    usage: {
      stepsUsed: 0,
      providerCallsUsed: 0,
      spentCostUsd: 0,
      startedAtMs: params.nowMs ?? Date.now(),
    },
    items: normalized,
    savedNextRequirement: null,
  };
  refreshReadyStatuses(plan);
  return { ok: true, plan };
}

export function checkPlanLimits(
  plan: TaskPlanGraph,
  nowMs = Date.now()
): { withinLimits: boolean; reason: string | null } {
  if (plan.stopped) {
    return { withinLimits: false, reason: plan.stopReason ?? "Plan stopped by user." };
  }
  if (plan.usage.stepsUsed >= plan.limits.maxSteps) {
    return { withinLimits: false, reason: `Step limit reached (${plan.usage.stepsUsed}/${plan.limits.maxSteps}).` };
  }
  if (plan.usage.providerCallsUsed >= plan.limits.maxProviderCalls) {
    return {
      withinLimits: false,
      reason: `Provider call limit reached (${plan.usage.providerCallsUsed}/${plan.limits.maxProviderCalls}).`,
    };
  }
  if (nowMs - plan.usage.startedAtMs >= plan.limits.maxTotalDurationMs) {
    return { withinLimits: false, reason: "Total wall-clock time budget exhausted." };
  }
  if (
    typeof plan.limits.maxCostUsd === "number" &&
    plan.limits.maxCostUsd > 0 &&
    plan.usage.spentCostUsd >= plan.limits.maxCostUsd
  ) {
    return {
      withinLimits: false,
      reason: `Cost budget exhausted ($${plan.usage.spentCostUsd.toFixed(4)} / $${plan.limits.maxCostUsd.toFixed(4)}).`,
    };
  }
  return { withinLimits: true, reason: null };
}

export function getDispatchableTasks(plan: TaskPlanGraph, nowMs = Date.now()): TaskPlanItem[] {
  refreshReadyStatuses(plan);
  const limitCheck = checkPlanLimits(plan, nowMs);
  if (!limitCheck.withinLimits) {
    if (!plan.stopped) {
      plan.savedNextRequirement = limitCheck.reason;
    }
    return [];
  }
  const runningCount = plan.items.filter(
    (i) => i.status === "running" || i.status === "verifying"
  ).length;
  const slots = Math.max(0, plan.limits.maxConcurrency - runningCount);
  if (slots === 0) return [];
  return plan.items.filter((i) => i.status === "ready").slice(0, slots);
}

export function startPlanTask(
  plan: TaskPlanGraph,
  taskId: string,
  expectedRevision: number,
  nowMs = Date.now()
): { ok: boolean; reason: string | null } {
  if (expectedRevision !== plan.revision) {
    return {
      ok: false,
      reason: `Stale plan revision ${expectedRevision} (current revision is ${plan.revision}).`,
    };
  }
  const limitCheck = checkPlanLimits(plan, nowMs);
  if (!limitCheck.withinLimits) {
    plan.savedNextRequirement = limitCheck.reason;
    return { ok: false, reason: limitCheck.reason };
  }
  refreshReadyStatuses(plan);
  const task = plan.items.find((i) => i.id === taskId);
  if (!task) return { ok: false, reason: `Task "${taskId}" not found.` };
  if (task.status !== "ready") {
    return { ok: false, reason: `Task "${taskId}" is not ready (status=${task.status}).` };
  }
  const runningCount = plan.items.filter(
    (i) => i.status === "running" || i.status === "verifying"
  ).length;
  if (runningCount >= plan.limits.maxConcurrency) {
    return { ok: false, reason: "Concurrency limit reached." };
  }
  task.status = "running";
  task.attempts += 1;
  return { ok: true, reason: null };
}

/**
 * Transitions a task to `done` ONLY when plan revision matches, plan is not stopped,
 * and required verification evidence is genuinely verified (child self-report alone is rejected).
 */
export function completePlanTask(params: {
  plan: TaskPlanGraph;
  taskId: string;
  expectedRevision: number;
  childReportedDone: boolean;
  evidence?: { verified: boolean; command?: string; summary?: string };
  nowMs?: number;
}): { ok: boolean; status: TaskPlanItemStatus; reason: string | null } {
  const { plan, taskId, expectedRevision } = params;
  const task = plan.items.find((i) => i.id === taskId);
  if (!task) return { ok: false, status: "failed", reason: `Task "${taskId}" not found.` };

  if (expectedRevision !== plan.revision) {
    return {
      ok: false,
      status: task.status,
      reason: `Ignored stale completion from revision ${expectedRevision} (active revision: ${plan.revision}).`,
    };
  }
  if (plan.stopped) {
    return { ok: false, status: "cancelled", reason: "Plan already stopped; completion ignored." };
  }
  if (!params.childReportedDone) {
    task.status = "failed";
    task.lastError = params.evidence?.summary ?? "Task reported failure.";
    refreshReadyStatuses(plan);
    return { ok: false, status: "failed", reason: task.lastError };
  }

  if (task.evidence.required && !params.evidence?.verified) {
    task.status = "verifying";
    task.lastError = "Child reported done without verified completion evidence.";
    return {
      ok: false,
      status: "verifying",
      reason: "Cannot mark task done solely from child self-report; verified evidence is required.",
    };
  }

  task.evidence = {
    required: task.evidence.required,
    verified: true,
    command: params.evidence?.command,
    summary: params.evidence?.summary,
    verifiedAt: new Date(params.nowMs ?? Date.now()).toISOString(),
  };
  task.status = "done";
  task.lastError = undefined;
  refreshReadyStatuses(plan);
  return { ok: true, status: "done", reason: null };
}

export function assertPlanGrantValid(
  plan: TaskPlanGraph,
  grantId: string,
  approvalRevision: number
): { valid: boolean; reason: string | null } {
  const id = (grantId || "").trim();
  if (!id) return { valid: false, reason: "Missing grant identifier." };
  if (plan.invalidatedGrantIds?.includes(id)) {
    return { valid: false, reason: `Grant "${id}" was invalidated by a plan scope revision.` };
  }
  if (approvalRevision !== plan.revision) {
    return {
      valid: false,
      reason: `Grant "${id}" targets stale revision ${approvalRevision} (active revision: ${plan.revision}).`,
    };
  }
  return { valid: true, reason: null };
}

/**
 * Revises the active plan when the user changes direction or new evidence expands
 * scope: applies each expansionKey at most once, increments revision, preserves
 * only genuinely unchanged `done` items (matching goal, targets, and deps), and
 * invalidates every prior approval grant so stale permissions cannot carry over.
 */
export function reviseTaskPlan(params: {
  plan: TaskPlanGraph;
  nextItems: Array<
    Omit<TaskPlanItem, "status" | "attempts" | "evidence" | "limits"> & {
      limits?: TaskPlanItemLimits;
      requireEvidence?: boolean;
    }
  >;
  expansionKey?: string;
  reason?: string;
}): {
  ok: boolean;
  cancelledIds: string[];
  preservedDoneIds: string[];
  invalidatedGrantIds: string[];
  idempotentNoop?: boolean;
  errors?: string[];
} {
  const expKey = params.expansionKey?.trim();
  if (expKey && params.plan.appliedRevisionKeys?.includes(expKey)) {
    return {
      ok: true,
      idempotentNoop: true,
      cancelledIds: [],
      preservedDoneIds: params.plan.items.filter((i) => i.status === "done").map((i) => i.id),
      invalidatedGrantIds: [],
    };
  }

  const validation = validateTaskPlanItems(params.nextItems);
  if (!validation.valid) {
    return {
      ok: false,
      cancelledIds: [],
      preservedDoneIds: [],
      invalidatedGrantIds: [],
      errors: validation.errors,
    };
  }

  const prevById = new Map(params.plan.items.map((i) => [i.id, i]));
  const nextIds = new Set(params.nextItems.map((i) => i.id.trim()));
  const cancelledIds: string[] = [];
  const preservedDoneIds: string[] = [];
  const invalidatedSet = new Set<string>(params.plan.invalidatedGrantIds ?? []);
  const newlyInvalidated: string[] = [];

  for (const gId of params.plan.activeGrantIds ?? []) {
    if (gId && !invalidatedSet.has(gId)) {
      invalidatedSet.add(gId);
      newlyInvalidated.push(gId);
    }
  }
  for (const oldItem of params.plan.items) {
    if (oldItem.grantId && !invalidatedSet.has(oldItem.grantId)) {
      invalidatedSet.add(oldItem.grantId);
      newlyInvalidated.push(oldItem.grantId);
    }
    if (!nextIds.has(oldItem.id) && oldItem.status !== "done" && oldItem.status !== "cancelled") {
      oldItem.status = "cancelled";
      cancelledIds.push(oldItem.id);
    }
  }

  params.plan.revision += 1;
  params.plan.activeGrantIds = [];
  params.plan.invalidatedGrantIds = Array.from(invalidatedSet);
  if (expKey) {
    params.plan.appliedRevisionKeys = Array.from(
      new Set([...(params.plan.appliedRevisionKeys ?? []), expKey])
    );
  }
  params.plan.items = params.nextItems.map((raw) => {
    const id = raw.id.trim();
    const prev = prevById.get(id);
    const deps = normalizeStringList(raw.dependsOn);
    const targets = normalizeStringList(raw.allowedTargets);
    const keepDone = Boolean(
      prev &&
        prev.status === "done" &&
        prev.goal === raw.goal.trim() &&
        sameStringList(prev.allowedTargets, targets) &&
        sameStringList(prev.dependsOn, deps)
    );
    if (keepDone) preservedDoneIds.push(id);
    return {
      id,
      goal: raw.goal.trim(),
      dependsOn: deps,
      allowedTargets: targets,
      role: raw.role,
      limits: raw.limits ?? {},
      evidence:
        keepDone && prev
          ? { ...prev.evidence }
          : { required: raw.requireEvidence !== false, verified: false },
      status: keepDone ? "done" : "pending",
      attempts: keepDone && prev ? prev.attempts : 0,
    };
  });
  refreshReadyStatuses(params.plan);
  return {
    ok: true,
    cancelledIds,
    preservedDoneIds,
    invalidatedGrantIds: newlyInvalidated,
  };
}

export function stopTaskPlan(plan: TaskPlanGraph, reason = "Stopped by user."): string[] {
  plan.stopped = true;
  plan.stopReason = reason;
  const cancelled: string[] = [];
  for (const item of plan.items) {
    if (item.status !== "done" && item.status !== "failed" && item.status !== "cancelled") {
      item.status = "cancelled";
      cancelled.push(item.id);
    }
  }
  return cancelled;
}

/**
 * Projects TaskPlanGraph onto Bitter's existing UI `PlanStep[]` status vocabulary
 * so the UI and database share a single state model.
 */
export function mapTaskPlanToBitterSteps(plan: TaskPlanGraph): PlanStep[] {
  const statusMap: Record<TaskPlanItemStatus, PlanStep["status"]> = {
    pending: "pending",
    ready: "pending",
    awaiting_approval: "pending",
    blocked: "pending",
    running: "in_progress",
    verifying: "in_progress",
    done: "done",
    failed: "failed",
    cancelled: "skipped",
  };
  return plan.items.map((item) => ({
    title: `${item.id}: ${item.goal}`,
    status: statusMap[item.status],
  }));
}
