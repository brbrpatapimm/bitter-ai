import "server-only";
import path from "node:path";
import type { AvailableModel } from "@/lib/models";
import type { SubagentPreset } from "@/lib/subagents/types";

export type DelegationRole = "explorer" | "reviewer" | "implementer" | "verifier";

export interface ParentDelegationPolicy {
  allowWrite: boolean;
  allowVerify: boolean;
  allowShell: boolean;
  isPlanOnly?: boolean;
  allowedTargets?: string[];
  forbiddenTargets?: string[];
}

export interface EffectiveChildPermissions {
  role: DelegationRole;
  preset: SubagentPreset;
  canRead: boolean;
  canWrite: boolean;
  canVerify: boolean;
  canRunShell: boolean;
  allowedTargets: string[];
  forbiddenTargets: string[];
  autoMergeAllowed: false;
}

export interface DelegationContextPacket {
  taskId: string;
  planRevision: number;
  depth: number;
  goal: string;
  baselineHash: string;
  relevantConstraints: string[];
  allowedTargets: string[];
}

export interface DelegationChildReport {
  taskId: string;
  planRevision: number;
  status: "done" | "failed" | "cancelled" | "needs_review";
  changedFiles: string[];
  evidenceVerified: boolean;
  evidenceSummary?: string;
  assumptions: string[];
  blockers: string[];
  conflictDetected?: boolean;
  error?: string;
}

export interface ScheduledDelegationTask {
  taskId: string;
  role: DelegationRole;
  allowedTargets: string[];
  sharedResources?: string[];
}

export interface DelegationBatchPlan {
  waves: ScheduledDelegationTask[][];
  overlaps: Array<{ taskA: string; taskB: string; reason: string }>;
  unknownScopeSerialized: string[];
}

function normalizeRelTarget(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .toLowerCase();
}

function targetsOverlap(aRaw: string, bRaw: string): boolean {
  const a = normalizeRelTarget(aRaw);
  const b = normalizeRelTarget(bRaw);
  if (!a || !b) return true;
  if (a === b) return true;
  const aDir = a.endsWith("/") ? a : `${a}/`;
  const bDir = b.endsWith("/") ? b : `${b}/`;
  return a.startsWith(bDir) || b.startsWith(aDir);
}

/**
 * Checks whether a candidate target path falls inside `allowedTargets` and outside `forbiddenTargets`.
 */
export function isTargetPermittedByScope(params: {
  targetPath: string;
  localCwd: string;
  allowedTargets?: ReadonlyArray<string>;
  forbiddenTargets?: ReadonlyArray<string>;
}): { allowed: boolean; reason: string | null } {
  const resolvedCwd = path.resolve(params.localCwd);
  const resolvedTarget = path.resolve(resolvedCwd, params.targetPath);
  const relRaw = path.relative(resolvedCwd, resolvedTarget);
  if (relRaw.startsWith("..") || path.isAbsolute(relRaw)) {
    return { allowed: false, reason: `Path "${params.targetPath}" escapes workspace root.` };
  }
  const rel = normalizeRelTarget(relRaw);

  if (params.forbiddenTargets && params.forbiddenTargets.length > 0) {
    for (const forb of params.forbiddenTargets) {
      if (targetsOverlap(rel, forb)) {
        return {
          allowed: false,
          reason: `Path "${rel}" is forbidden by active constraint "${forb}".`,
        };
      }
    }
  }

  if (params.allowedTargets && params.allowedTargets.length > 0) {
    const insideAllowed = params.allowedTargets.some((allowed) => {
      const norm = normalizeRelTarget(allowed);
      if (!norm) return false;
      if (norm === rel) return true;
      const prefix = norm.endsWith("/") ? norm : `${norm}/`;
      return rel.startsWith(prefix);
    });
    if (!insideAllowed) {
      return {
        allowed: false,
        reason: `Path "${rel}" is outside delegated allowedTargets (${params.allowedTargets.join(", ")}).`,
      };
    }
  }

  return { allowed: true, reason: null };
}

/**
 * Computes least-privilege child permissions as the strict intersection of
 * parent policy, role capabilities, and active plan-only/target boundaries.
 * Subagents NEVER receive extra auto-merge capability.
 */
export function resolveChildPermissions(params: {
  role: DelegationRole;
  parent: ParentDelegationPolicy;
  requestedTargets?: string[];
}): EffectiveChildPermissions {
  const { role, parent } = params;
  const planLocked = Boolean(parent.isPlanOnly);

  const roleDefaults: Record<
    DelegationRole,
    { preset: SubagentPreset; write: boolean; verify: boolean; shell: boolean }
  > = {
    explorer: { preset: "researcher", write: false, verify: false, shell: false },
    reviewer: { preset: "reviewer", write: false, verify: false, shell: false },
    implementer: { preset: "coder", write: true, verify: true, shell: true },
    verifier: { preset: "verifier", write: false, verify: true, shell: false },
  };

  const base = roleDefaults[role];
  const reqTargets = (params.requestedTargets ?? []).map(normalizeRelTarget).filter(Boolean);
  const parentTargets = (parent.allowedTargets ?? []).map(normalizeRelTarget).filter(Boolean);

  let allowedTargets: string[];
  if (parentTargets.length > 0 && reqTargets.length > 0) {
    // Intersection: child target must be permitted by parentTargets
    allowedTargets = reqTargets.filter((rt) =>
      parentTargets.some((pt) => {
        const prefix = pt.endsWith("/") ? pt : `${pt}/`;
        return rt === pt || rt.startsWith(prefix);
      })
    );
  } else if (parentTargets.length > 0) {
    allowedTargets = parentTargets;
  } else {
    allowedTargets = reqTargets;
  }

  return {
    role,
    preset: base.preset,
    canRead: true,
    canWrite: !planLocked && parent.allowWrite && base.write,
    canVerify: !planLocked && parent.allowVerify && base.verify,
    canRunShell: !planLocked && parent.allowShell && base.shell,
    allowedTargets,
    forbiddenTargets: (parent.forbiddenTargets ?? []).map(normalizeRelTarget).filter(Boolean),
    autoMergeAllowed: false,
  };
}

/**
 * Builds a minimal, isolated delegation context packet without leaking parent
 * conversation history, global memory, secrets, or environment variables.
 */
export function buildIsolatedDelegationPacket(params: {
  taskId: string;
  planRevision: number;
  depth: number;
  maxDepth?: number;
  goal: string;
  baselineHash: string;
  relevantConstraints?: string[];
  allowedTargets?: string[];
}): { ok: true; packet: DelegationContextPacket } | { ok: false; error: string } {
  const maxDepth = Math.max(1, params.maxDepth ?? 2);
  if (params.depth > maxDepth) {
    return {
      ok: false,
      error: `Delegation depth ${params.depth} exceeds configured maximum (${maxDepth}).`,
    };
  }
  return {
    ok: true,
    packet: {
      taskId: params.taskId,
      planRevision: params.planRevision,
      depth: params.depth,
      goal: params.goal.trim(),
      baselineHash: params.baselineHash.trim(),
      relevantConstraints: Array.from(
        new Set((params.relevantConstraints ?? []).map((c) => c.trim()).filter(Boolean))
      ),
      allowedTargets: Array.from(
        new Set((params.allowedTargets ?? []).map(normalizeRelTarget).filter(Boolean))
      ),
    },
  };
}

/**
 * Filters candidate models to those meeting subagent tool-calling and context-window requirements.
 */
export function selectDelegationModels(params: {
  candidates: AvailableModel[];
  requireTools: boolean;
  minContextWindow?: number;
}): AvailableModel[] {
  const minCtx = params.minContextWindow ?? 0;
  return params.candidates.filter((m) => {
    if (m.available === false) return false;
    if (params.requireTools && m.supportsTools === false) return false;
    if (minCtx > 0 && typeof m.contextWindow === "number" && m.contextWindow < minCtx) {
      return false;
    }
    return true;
  });
}

/**
 * Reserves provider-call and cost budgets from a parent pool before spawning children
 * and releases unused remainder deterministically when each child finishes or aborts.
 */
export class DelegationBudgetPool {
  private readonly maxCalls: number;
  private readonly maxCostUsd: number | null;
  private reservedCalls = 0;
  private spentCalls = 0;
  private reservedCostUsd = 0;
  private spentCostUsd = 0;
  private readonly activeLeases = new Map<string, { calls: number; costUsd: number }>();

  constructor(params: { maxCalls: number; maxCostUsd?: number | null }) {
    this.maxCalls = Math.max(0, Math.floor(params.maxCalls));
    this.maxCostUsd =
      typeof params.maxCostUsd === "number" && Number.isFinite(params.maxCostUsd)
        ? Math.max(0, params.maxCostUsd)
        : null;
  }

  reserve(childId: string, calls: number, costUsd = 0): { ok: boolean; reason?: string } {
    if (this.activeLeases.has(childId)) {
      return { ok: false, reason: `Child "${childId}" already holds an active budget lease.` };
    }
    const wantCalls = Math.max(1, Math.floor(calls));
    const wantCost = Math.max(0, costUsd);
    if (this.spentCalls + this.reservedCalls + wantCalls > this.maxCalls) {
      return {
        ok: false,
        reason: `Insufficient parent call budget (remaining: ${this.remainingCalls()}, requested: ${wantCalls}).`,
      };
    }
    if (
      this.maxCostUsd !== null &&
      this.spentCostUsd + this.reservedCostUsd + wantCost > this.maxCostUsd + 1e-9
    ) {
      return {
        ok: false,
        reason: `Insufficient parent cost budget (remaining: $${this.remainingCostUsd()?.toFixed(4)}, requested: $${wantCost.toFixed(4)}).`,
      };
    }
    this.reservedCalls += wantCalls;
    this.reservedCostUsd += wantCost;
    this.activeLeases.set(childId, { calls: wantCalls, costUsd: wantCost });
    return { ok: true };
  }

  release(childId: string, actualCallsSpent: number, actualCostSpentUsd = 0): void {
    const lease = this.activeLeases.get(childId);
    if (!lease) return;
    this.activeLeases.delete(childId);
    this.reservedCalls = Math.max(0, this.reservedCalls - lease.calls);
    this.reservedCostUsd = Math.max(0, this.reservedCostUsd - lease.costUsd);
    this.spentCalls += Math.max(0, Math.floor(actualCallsSpent));
    this.spentCostUsd += Math.max(0, actualCostSpentUsd);
  }

  remainingCalls(): number {
    return Math.max(0, this.maxCalls - this.spentCalls - this.reservedCalls);
  }

  remainingCostUsd(): number | null {
    if (this.maxCostUsd === null) return null;
    return Math.max(0, Number((this.maxCostUsd - this.spentCostUsd - this.reservedCostUsd).toFixed(6)));
  }

  getSnapshot() {
    return {
      maxCalls: this.maxCalls,
      spentCalls: this.spentCalls,
      reservedCalls: this.reservedCalls,
      remainingCalls: this.remainingCalls(),
      maxCostUsd: this.maxCostUsd,
      spentCostUsd: this.spentCostUsd,
      reservedCostUsd: this.reservedCostUsd,
      remainingCostUsd: this.remainingCostUsd(),
      activeLeases: this.activeLeases.size,
    };
  }
}

/**
 * Schedules delegated tasks into safe waves:
 * - Read-only roles (`explorer`, `reviewer`, `verifier`) can run in parallel up to `maxConcurrency`.
 * - Writers (`implementer`) run in parallel ONLY when targets are known and pairwise disjoint.
 * - Overlapping targets, shared resources, or unknown-scope writers serialize into separate waves.
 */
export function scheduleDelegationWaves(
  tasks: ReadonlyArray<ScheduledDelegationTask>,
  maxConcurrency = 2
): DelegationBatchPlan {
  const cap = Math.max(1, Math.floor(maxConcurrency));
  const overlaps: Array<{ taskA: string; taskB: string; reason: string }> = [];
  const unknownScopeSerialized: string[] = [];

  for (let i = 0; i < tasks.length; i++) {
    const a = tasks[i];
    if (a.role === "implementer" && a.allowedTargets.length === 0) {
      unknownScopeSerialized.push(a.taskId);
    }
    for (let j = i + 1; j < tasks.length; j++) {
      const b = tasks[j];
      const bothReadOnly = a.role !== "implementer" && b.role !== "implementer";
      if (bothReadOnly) continue;

      if (a.role === "implementer" && a.allowedTargets.length === 0) {
        overlaps.push({ taskA: a.taskId, taskB: b.taskId, reason: `unknown_scope:${a.taskId}` });
        continue;
      }
      if (b.role === "implementer" && b.allowedTargets.length === 0) {
        overlaps.push({ taskA: a.taskId, taskB: b.taskId, reason: `unknown_scope:${b.taskId}` });
        continue;
      }
      const sharedRes = (a.sharedResources ?? []).find((r) => (b.sharedResources ?? []).includes(r));
      if (sharedRes) {
        overlaps.push({ taskA: a.taskId, taskB: b.taskId, reason: `shared_resource:${sharedRes}` });
        continue;
      }
      let matchedTarget: string | null = null;
      for (const ta of a.allowedTargets) {
        for (const tb of b.allowedTargets) {
          if (targetsOverlap(ta, tb)) {
            matchedTarget = `${ta}<->${tb}`;
            break;
          }
        }
        if (matchedTarget) break;
      }
      if (matchedTarget) {
        overlaps.push({ taskA: a.taskId, taskB: b.taskId, reason: `target_overlap:${matchedTarget}` });
      }
    }
  }

  const conflictPairs = new Set(
    overlaps.flatMap((o) => [`${o.taskA}|${o.taskB}`, `${o.taskB}|${o.taskA}`])
  );

  const waves: ScheduledDelegationTask[][] = [];
  for (const task of tasks) {
    let placed = false;
    for (const wave of waves) {
      if (wave.length >= cap) continue;
      const hasConflict = wave.some((existing) =>
        conflictPairs.has(`${existing.taskId}|${task.taskId}`)
      );
      if (!hasConflict) {
        wave.push(task);
        placed = true;
        break;
      }
    }
    if (!placed) {
      waves.push([task]);
    }
  }

  return { waves, overlaps, unknownScopeSerialized };
}

/**
 * Recursive stop-tree registry (OpenCode stop-tree pattern) ensuring that stopping
 * a parent immediately aborts all children and grandchildren and rejects late spawns.
 */
export class DelegationStopTree {
  private readonly nodes = new Map<
    string,
    { parentId: string | null; controller: AbortController; stopped: boolean; children: Set<string> }
  >();

  register(nodeId: string, parentId: string | null = null): AbortSignal {
    const existing = this.nodes.get(nodeId);
    if (existing) return existing.controller.signal;

    const controller = new AbortController();
    const parent = parentId ? this.nodes.get(parentId) : undefined;
    const stopped = Boolean(parent?.stopped || parent?.controller.signal.aborted);
    if (stopped) {
      controller.abort(new Error(`Parent "${parentId}" already stopped`));
    }
    this.nodes.set(nodeId, { parentId, controller, stopped, children: new Set() });
    if (parent) {
      parent.children.add(nodeId);
    }
    return controller.signal;
  }

  stopTree(rootId: string, reason = "Stopped by parent"): string[] {
    const abortedIds: string[] = [];
    const visit = (id: string) => {
      const node = this.nodes.get(id);
      if (!node) return;
      node.stopped = true;
      if (!node.controller.signal.aborted) {
        node.controller.abort(new Error(reason));
        abortedIds.push(id);
      }
      for (const childId of node.children) {
        visit(childId);
      }
    };
    visit(rootId);
    return abortedIds;
  }

  isStopped(nodeId: string): boolean {
    const node = this.nodes.get(nodeId);
    return Boolean(node?.stopped || node?.controller.signal.aborted);
  }
}

/**
 * Aggregates child reports strictly:
 * - Rejects reports from stale plan revisions.
 * - Flags file collisions between two children for conflict review (never silent double-merge).
 * - A single failed/cancelled/unverified child prevents reporting overall success.
 */
export function evaluateDelegationReports(params: {
  activePlanRevision: number;
  reports: ReadonlyArray<DelegationChildReport>;
}): {
  overallOk: boolean;
  accepted: DelegationChildReport[];
  ignoredStaleRevision: DelegationChildReport[];
  conflictingFiles: string[];
  failedTasks: string[];
} {
  const accepted: DelegationChildReport[] = [];
  const ignoredStaleRevision: DelegationChildReport[] = [];
  const fileOwners = new Map<string, string[]>();
  const failedTasks: string[] = [];

  for (const r of params.reports) {
    if (r.planRevision !== params.activePlanRevision) {
      ignoredStaleRevision.push(r);
      continue;
    }
    accepted.push(r);
    for (const f of r.changedFiles) {
      const norm = normalizeRelTarget(f);
      const owners = fileOwners.get(norm) ?? [];
      owners.push(r.taskId);
      fileOwners.set(norm, owners);
    }
    if (r.status !== "done" || !r.evidenceVerified || r.conflictDetected) {
      failedTasks.push(r.taskId);
    }
  }

  const conflictingFiles: string[] = [];
  for (const [file, owners] of fileOwners.entries()) {
    if (owners.length > 1) {
      conflictingFiles.push(file);
    }
  }

  const overallOk =
    accepted.length > 0 && failedTasks.length === 0 && conflictingFiles.length === 0;

  return {
    overallOk,
    accepted,
    ignoredStaleRevision,
    conflictingFiles,
    failedTasks,
  };
}
