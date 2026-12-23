import "server-only";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { reserveParentTeamBudget } from "@/lib/workflow/runners/model-routing";

export type BudgetReservationStatus = "reserved" | "reconciled" | "released" | "unknown";

export interface TeamBudgetReservationRecord {
  reservationId: string;
  childId: string;
  publicRequestId: string;
  reservedTokens: number;
  reservedCostUsd: number;
  spentTokens: number;
  spentCostUsd: number;
  status: BudgetReservationStatus;
  modelRequested?: string | null;
  createdAt: string;
  closedAt?: string | null;
  reason?: string | null;
}

export interface TeamBudgetUsageRecord {
  publicRequestId: string;
  reservationId: string | null;
  childId: string | null;
  phase: "child" | "synthesis" | "verification";
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  durationMs: number;
  source: "measured" | "estimated";
  modelRequested: string | null;
  modelActual: string | null;
  fallbackReason: string | null;
  recordedAt: string;
}

export interface TeamBudgetDecisionEntry {
  at: string;
  kind: "reserve_batch" | "scale_down" | "block" | "failover_clamp" | "release" | "late_reconcile" | "reopen";
  detail: string;
}

export interface TeamBudgetConfig {
  rootRunId: string;
  totalTokens: number;
  synthesisReserveTokens: number;
  verificationReserveTokens: number;
  totalCostUsd?: number | null;
  parentCostReserveUsd?: number | null;
  minTokensPerChild?: number;
  pinnedModel?: string | null;
  isPlanMode?: boolean;
  persistPath?: string;
}

export interface TeamBudgetSnapshot {
  rootRunId: string;
  totalTokens: number;
  parentSynthesisReserveTokens: number;
  parentVerificationReserveTokens: number;
  totalCostUsd: number | null;
  parentCostReserveUsd: number;
  spentChildTokens: number;
  spentSynthesisTokens: number;
  spentVerificationTokens: number;
  spentInputTokens: number;
  spentOutputTokens: number;
  spentCostUsd: number;
  totalDurationMs: number;
  reservedChildTokens: number;
  reservedChildCostUsd: number;
  availableChildTokens: number;
  availableSynthesisTokens: number;
  availableVerificationTokens: number;
  availableChildCostUsd: number | null;
  pinnedModel: string | null;
  isPlanMode: boolean;
  reservations: TeamBudgetReservationRecord[];
  usageRecords: TeamBudgetUsageRecord[];
  decisions: TeamBudgetDecisionEntry[];
}

export interface DispatchBudgetPlan {
  ok: boolean;
  requestedChildren: number;
  allowedChildren: number;
  perChildTokens: number;
  perChildCostUsd: number | null;
  recommendedConcurrency: number;
  blockedReason: string | null;
  childBudgetTotalTokens: number;
  parentReservedTokens: number;
}

function roundUsd(val: number): number {
  return Math.max(0, Number(val.toFixed(6)));
}

export class TeamBudgetLedger {
  readonly rootRunId: string;
  readonly totalTokens: number;
  readonly synthesisReserveTokens: number;
  readonly verificationReserveTokens: number;
  readonly totalCostUsd: number | null;
  readonly parentCostReserveUsd: number;
  readonly minTokensPerChild: number;
  readonly pinnedModel: string | null;
  readonly isPlanMode: boolean;
  readonly persistPath: string | null;

  private spentChildTokens = 0;
  private spentSynthesisTokens = 0;
  private spentVerificationTokens = 0;
  private spentInputTokens = 0;
  private spentOutputTokens = 0;
  private spentCostUsd = 0;
  private totalDurationMs = 0;
  private readonly reservations = new Map<string, TeamBudgetReservationRecord>();
  private readonly usageByRequestId = new Map<string, TeamBudgetUsageRecord>();
  private readonly decisions: TeamBudgetDecisionEntry[] = [];

  constructor(config: TeamBudgetConfig) {
    this.rootRunId = config.rootRunId.trim() || `run_${randomUUID().slice(0, 8)}`;
    this.totalTokens = Math.max(0, Math.floor(config.totalTokens));
    this.synthesisReserveTokens = Math.max(0, Math.floor(config.synthesisReserveTokens));
    this.verificationReserveTokens = Math.max(0, Math.floor(config.verificationReserveTokens));
    this.totalCostUsd =
      typeof config.totalCostUsd === "number" && Number.isFinite(config.totalCostUsd)
        ? Math.max(0, config.totalCostUsd)
        : null;
    this.parentCostReserveUsd = Math.max(0, config.parentCostReserveUsd ?? 0);
    this.minTokensPerChild = Math.max(1, Math.floor(config.minTokensPerChild ?? 128));
    this.pinnedModel = config.pinnedModel?.trim() || null;
    this.isPlanMode = Boolean(config.isPlanMode);
    this.persistPath = config.persistPath?.trim() || null;
    this.persist();
  }

  static reopen(snapshot: TeamBudgetSnapshot, persistPath?: string): TeamBudgetLedger {
    const ledger = new TeamBudgetLedger({
      rootRunId: snapshot.rootRunId,
      totalTokens: snapshot.totalTokens,
      synthesisReserveTokens: snapshot.parentSynthesisReserveTokens,
      verificationReserveTokens: snapshot.parentVerificationReserveTokens,
      totalCostUsd: snapshot.totalCostUsd,
      parentCostReserveUsd: snapshot.parentCostReserveUsd,
      pinnedModel: snapshot.pinnedModel,
      isPlanMode: snapshot.isPlanMode,
      persistPath,
    });
    ledger.spentChildTokens = Math.max(0, Math.floor(snapshot.spentChildTokens));
    ledger.spentSynthesisTokens = Math.max(0, Math.floor(snapshot.spentSynthesisTokens));
    ledger.spentVerificationTokens = Math.max(0, Math.floor(snapshot.spentVerificationTokens));
    ledger.spentInputTokens = Math.max(0, Math.floor(snapshot.spentInputTokens));
    ledger.spentOutputTokens = Math.max(0, Math.floor(snapshot.spentOutputTokens));
    ledger.spentCostUsd = roundUsd(snapshot.spentCostUsd);
    ledger.totalDurationMs = Math.max(0, Math.floor(snapshot.totalDurationMs));
    for (const u of snapshot.usageRecords) {
      ledger.usageByRequestId.set(u.publicRequestId, { ...u });
    }
    let closedCount = 0;
    const now = new Date().toISOString();
    for (const r of snapshot.reservations) {
      const copy: TeamBudgetReservationRecord = { ...r };
      if (copy.status === "reserved") {
        copy.status = "released";
        copy.closedAt = now;
        copy.reason = copy.reason || "Closed dangling reservation on reopen";
        closedCount += 1;
      }
      ledger.reservations.set(copy.reservationId, copy);
    }
    ledger.decisions.push(...snapshot.decisions);
    ledger.recordDecision(
      "reopen",
      `Reopened root budget (closed ${closedCount} dangling reservation(s), preserved ${ledger.spentChildTokens} spent child tokens).`
    );
    ledger.persist();
    return ledger;
  }

  static loadFromDisk(persistPath: string): TeamBudgetLedger | null {
    if (!fs.existsSync(persistPath)) return null;
    const raw = fs.readFileSync(persistPath, "utf8");
    const parsed = JSON.parse(raw) as TeamBudgetSnapshot;
    return TeamBudgetLedger.reopen(parsed, persistPath);
  }

  private recordDecision(kind: TeamBudgetDecisionEntry["kind"], detail: string): void {
    this.decisions.push({ at: new Date().toISOString(), kind, detail });
  }

  private persist(): void {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      const tmp = `${this.persistPath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(this.getSnapshot(), null, 2), "utf8");
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // Best-effort persistence; never crash runtime
    }
  }

  private getActiveReservedTokens(): number {
    let sum = 0;
    for (const r of this.reservations.values()) {
      if (r.status === "reserved" || r.status === "unknown") {
        sum += Math.max(0, r.reservedTokens - r.spentTokens);
      }
    }
    return sum;
  }

  private getActiveReservedCostUsd(): number {
    let sum = 0;
    for (const r of this.reservations.values()) {
      if (r.status === "reserved" || r.status === "unknown") {
        sum += Math.max(0, r.reservedCostUsd - r.spentCostUsd);
      }
    }
    return roundUsd(sum);
  }

  getUnreconciledUnknownCount(): number {
    let count = 0;
    for (const r of this.reservations.values()) {
      if (r.status === "unknown") count += 1;
    }
    return count;
  }

  getAvailableChildTokens(): number {
    const remainingTotal = Math.max(
      0,
      this.totalTokens - this.spentChildTokens - this.spentSynthesisTokens - this.spentVerificationTokens - this.getActiveReservedTokens()
    );
    const remainingSynthesisReserve = Math.max(0, this.synthesisReserveTokens - this.spentSynthesisTokens);
    const remainingVerificationReserve = Math.max(0, this.verificationReserveTokens - this.spentVerificationTokens);
    const res = reserveParentTeamBudget({
      totalTokens: remainingTotal,
      synthesisReserveTokens: remainingSynthesisReserve,
      verificationReserveTokens: remainingVerificationReserve,
      childCount: 1,
    });
    return res.childBudgetTotalTokens;
  }

  getAvailableChildCostUsd(): number | null {
    if (this.totalCostUsd === null) return null;
    const remainingTotal = Math.max(0, this.totalCostUsd - this.spentCostUsd - this.getActiveReservedCostUsd());
    const res = reserveParentTeamBudget({
      totalTokens: 1,
      synthesisReserveTokens: 0,
      verificationReserveTokens: 0,
      childCount: 1,
      totalCostUsd: remainingTotal,
      parentCostReserveUsd: this.parentCostReserveUsd,
    });
    return res.remainingCostUsd;
  }

  planDispatch(params: { requestedChildren: number; requestedConcurrency?: number }): DispatchBudgetPlan {
    const requested = Math.max(0, Math.floor(params.requestedChildren));
    const reqConc = Math.max(1, Math.floor(params.requestedConcurrency ?? Math.max(1, requested)));
    const remainingSynthesisReserve = Math.max(0, this.synthesisReserveTokens - this.spentSynthesisTokens);
    const remainingVerificationReserve = Math.max(0, this.verificationReserveTokens - this.spentVerificationTokens);
    const parentReservedTokens = remainingSynthesisReserve + remainingVerificationReserve;

    if (this.getUnreconciledUnknownCount() > 0) {
      const reason = `Blocked dispatch: ${this.getUnreconciledUnknownCount()} unknown child usage reservation(s) must be reconciled before borrowing new space.`;
      this.recordDecision("block", reason);
      this.persist();
      return {
        ok: false,
        requestedChildren: requested,
        allowedChildren: 0,
        perChildTokens: 0,
        perChildCostUsd: this.getAvailableChildCostUsd(),
        recommendedConcurrency: 0,
        blockedReason: reason,
        childBudgetTotalTokens: 0,
        parentReservedTokens,
      };
    }

    const remainingTotal = Math.max(
      0,
      this.totalTokens - this.spentChildTokens - this.spentSynthesisTokens - this.spentVerificationTokens - this.getActiveReservedTokens()
    );
    const remainingCost =
      this.totalCostUsd === null
        ? null
        : Math.max(0, roundUsd(this.totalCostUsd - this.spentCostUsd - this.getActiveReservedCostUsd()));

    const reservation = reserveParentTeamBudget({
      totalTokens: remainingTotal,
      synthesisReserveTokens: remainingSynthesisReserve,
      verificationReserveTokens: remainingVerificationReserve,
      childCount: Math.max(1, requested),
      totalCostUsd: remainingCost,
      parentCostReserveUsd: this.parentCostReserveUsd,
    });

    if (requested === 0 || !reservation.canDispatchChildren || reservation.childBudgetTotalTokens <= 0) {
      const reason = reservation.exhaustedReason || "Insufficient child budget after parent synthesis & verification reserve.";
      this.recordDecision("block", reason);
      this.persist();
      return {
        ok: false,
        requestedChildren: requested,
        allowedChildren: 0,
        perChildTokens: 0,
        perChildCostUsd: reservation.remainingCostUsd,
        recommendedConcurrency: 0,
        blockedReason: reason,
        childBudgetTotalTokens: reservation.childBudgetTotalTokens,
        parentReservedTokens: reservation.parentReservedTokens,
      };
    }

    let allowedChildren = requested;
    let perChildTokens = reservation.perChildBudgetTokens;
    let recommendedConcurrency = Math.min(reqConc, allowedChildren);

    if (perChildTokens < this.minTokensPerChild && reservation.childBudgetTotalTokens >= this.minTokensPerChild) {
      allowedChildren = Math.max(1, Math.min(requested, Math.floor(reservation.childBudgetTotalTokens / this.minTokensPerChild)));
      perChildTokens = Math.floor(reservation.childBudgetTotalTokens / allowedChildren);
      recommendedConcurrency = 1;
      this.recordDecision(
        "scale_down",
        `Reduced fan-out from ${requested} to ${allowedChildren} (perChild=${perChildTokens}, waveConcurrency=1) to keep parent reserves intact.`
      );
    } else if (perChildTokens <= 0) {
      const reason = "Zero per-child token allowance after reserving parent synthesis and verification.";
      this.recordDecision("block", reason);
      this.persist();
      return {
        ok: false,
        requestedChildren: requested,
        allowedChildren: 0,
        perChildTokens: 0,
        perChildCostUsd: reservation.remainingCostUsd,
        recommendedConcurrency: 0,
        blockedReason: reason,
        childBudgetTotalTokens: reservation.childBudgetTotalTokens,
        parentReservedTokens: reservation.parentReservedTokens,
      };
    } else {
      this.recordDecision(
        "reserve_batch",
        `Reserved child pool=${reservation.childBudgetTotalTokens} across ${allowedChildren} child(ren) (${perChildTokens}/child); parent reserve=${reservation.parentReservedTokens}.`
      );
    }

    const perChildCostUsd =
      reservation.remainingCostUsd === null ? null : roundUsd(reservation.remainingCostUsd / Math.max(1, allowedChildren));

    this.persist();
    return {
      ok: true,
      requestedChildren: requested,
      allowedChildren,
      perChildTokens,
      perChildCostUsd,
      recommendedConcurrency,
      blockedReason: null,
      childBudgetTotalTokens: reservation.childBudgetTotalTokens,
      parentReservedTokens: reservation.parentReservedTokens,
    };
  }

  reserveChild(params: {
    childId: string;
    requestedTokens: number;
    requestedCostUsd?: number;
    modelRequested?: string | null;
    publicRequestId?: string;
  }): { ok: true; reservation: TeamBudgetReservationRecord } | { ok: false; reason: string } {
    if (this.getUnreconciledUnknownCount() > 0) {
      return { ok: false, reason: "Cannot reserve new child slot while unknown usage remains unreconciled." };
    }
    const availTokens = this.getAvailableChildTokens();
    const wantTokens = Math.max(0, Math.floor(params.requestedTokens));
    if (wantTokens <= 0 || availTokens <= 0) {
      return { ok: false, reason: "Zero token allowance available for child dispatch." };
    }
    const grantedTokens = Math.min(wantTokens, availTokens);
    const availCost = this.getAvailableChildCostUsd();
    const wantCost = roundUsd(params.requestedCostUsd ?? 0);
    if (availCost !== null && availCost <= 0 && wantCost > 0) {
      return { ok: false, reason: "Remaining cost budget exhausted after parent reservation." };
    }
    const grantedCost = availCost === null ? wantCost : Math.min(wantCost, availCost);

    const record: TeamBudgetReservationRecord = {
      reservationId: `res_${randomUUID().slice(0, 10)}`,
      childId: params.childId,
      publicRequestId: params.publicRequestId?.trim() || `req_${randomUUID().slice(0, 12)}`,
      reservedTokens: grantedTokens,
      reservedCostUsd: grantedCost,
      spentTokens: 0,
      spentCostUsd: 0,
      status: "reserved",
      modelRequested: params.modelRequested ?? null,
      createdAt: new Date().toISOString(),
      closedAt: null,
      reason: null,
    };
    this.reservations.set(record.reservationId, record);
    this.persist();
    return { ok: true, reservation: { ...record } };
  }

  getRemainingAllowanceForReservation(reservationId: string): number {
    const res = this.reservations.get(reservationId);
    if (!res || res.status !== "reserved") return 0;
    return Math.max(0, res.reservedTokens - res.spentTokens);
  }

  recordUsage(params: {
    reservationId?: string | null;
    childId?: string | null;
    phase?: "child" | "synthesis" | "verification";
    publicRequestId: string;
    inputTokens: number;
    outputTokens: number;
    costUsd?: number;
    durationMs?: number;
    source: "measured" | "estimated";
    modelRequested?: string | null;
    modelActual?: string | null;
    fallbackReason?: string | null;
  }): { applied: boolean; deltaTokens: number } {
    const reqId = params.publicRequestId.trim();
    if (!reqId) return { applied: false, deltaTokens: 0 };

    const inputTokens = Math.max(0, Math.floor(params.inputTokens));
    const outputTokens = Math.max(0, Math.floor(params.outputTokens));
    const totalTokens = inputTokens + outputTokens;
    const costUsd = roundUsd(params.costUsd ?? 0);
    const durationMs = Math.max(0, Math.floor(params.durationMs ?? 0));
    const phase = params.phase ?? "child";

    const existing = this.usageByRequestId.get(reqId);
    if (existing) {
      // Never double-count! Allow one-time upgrade from estimated -> measured only.
      if (existing.source === "measured" || params.source === "estimated") {
        return { applied: false, deltaTokens: 0 };
      }
      const deltaInput = inputTokens - existing.inputTokens;
      const deltaOutput = outputTokens - existing.outputTokens;
      const deltaTotal = totalTokens - existing.totalTokens;
      const deltaCost = roundUsd(costUsd - existing.costUsd);
      this.applyUsageDelta({
        phase: existing.phase,
        reservationId: existing.reservationId,
        deltaInput,
        deltaOutput,
        deltaTotal,
        deltaCost,
        deltaDuration: Math.max(0, durationMs - existing.durationMs),
      });
      this.usageByRequestId.set(reqId, {
        ...existing,
        inputTokens,
        outputTokens,
        totalTokens,
        costUsd,
        durationMs: Math.max(existing.durationMs, durationMs),
        source: "measured",
        modelActual: params.modelActual ?? existing.modelActual,
        fallbackReason: params.fallbackReason ?? existing.fallbackReason,
        recordedAt: new Date().toISOString(),
      });
      this.persist();
      return { applied: true, deltaTokens: deltaTotal };
    }

    this.applyUsageDelta({
      phase,
      reservationId: params.reservationId ?? null,
      deltaInput: inputTokens,
      deltaOutput: outputTokens,
      deltaTotal: totalTokens,
      deltaCost: costUsd,
      deltaDuration: durationMs,
    });
    this.usageByRequestId.set(reqId, {
      publicRequestId: reqId,
      reservationId: params.reservationId ?? null,
      childId: params.childId ?? null,
      phase,
      inputTokens,
      outputTokens,
      totalTokens,
      costUsd,
      durationMs,
      source: params.source,
      modelRequested: params.modelRequested ?? null,
      modelActual: params.modelActual ?? null,
      fallbackReason: params.fallbackReason ?? null,
      recordedAt: new Date().toISOString(),
    });
    this.persist();
    return { applied: true, deltaTokens: totalTokens };
  }

  private applyUsageDelta(params: {
    phase: "child" | "synthesis" | "verification";
    reservationId: string | null;
    deltaInput: number;
    deltaOutput: number;
    deltaTotal: number;
    deltaCost: number;
    deltaDuration: number;
  }): void {
    this.spentInputTokens = Math.max(0, this.spentInputTokens + params.deltaInput);
    this.spentOutputTokens = Math.max(0, this.spentOutputTokens + params.deltaOutput);
    this.spentCostUsd = roundUsd(this.spentCostUsd + params.deltaCost);
    this.totalDurationMs = Math.max(0, this.totalDurationMs + params.deltaDuration);
    if (params.phase === "synthesis") {
      this.spentSynthesisTokens = Math.max(0, this.spentSynthesisTokens + params.deltaTotal);
    } else if (params.phase === "verification") {
      this.spentVerificationTokens = Math.max(0, this.spentVerificationTokens + params.deltaTotal);
    } else {
      this.spentChildTokens = Math.max(0, this.spentChildTokens + params.deltaTotal);
      if (params.reservationId) {
        const res = this.reservations.get(params.reservationId);
        if (res) {
          res.spentTokens = Math.max(0, res.spentTokens + params.deltaTotal);
          res.spentCostUsd = roundUsd(res.spentCostUsd + params.deltaCost);
        }
      }
    }
  }

  markReservationUnknown(reservationId: string, reason: string): void {
    const res = this.reservations.get(reservationId);
    if (!res || res.status === "reconciled") return;
    res.status = "unknown";
    res.reason = reason;
    this.persist();
  }

  releaseReservation(reservationId: string, reason = "completed"): void {
    const res = this.reservations.get(reservationId);
    if (!res || res.status === "released" || res.status === "reconciled") return;
    res.status = res.spentTokens > 0 ? "reconciled" : "released";
    res.closedAt = new Date().toISOString();
    res.reason = reason;
    this.recordDecision(
      "release",
      `Released ${res.reservationId} (${res.childId}): reserved=${res.reservedTokens}, spent=${res.spentTokens}, reason=${reason}.`
    );
    this.persist();
  }

  reconcileLateUsage(params: {
    reservationId: string;
    publicRequestId: string;
    inputTokens: number;
    outputTokens: number;
    costUsd?: number;
    durationMs?: number;
    modelActual?: string | null;
  }): { reconciled: boolean; duplicate: boolean } {
    const res = this.reservations.get(params.reservationId);
    const applied = this.recordUsage({
      reservationId: params.reservationId,
      childId: res?.childId ?? null,
      phase: "child",
      publicRequestId: params.publicRequestId,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      costUsd: params.costUsd,
      durationMs: params.durationMs,
      source: "measured",
      modelRequested: res?.modelRequested ?? null,
      modelActual: params.modelActual ?? null,
    });
    if (res && res.status !== "reconciled") {
      res.status = "reconciled";
      res.closedAt = res.closedAt || new Date().toISOString();
      res.reason = "Late provider usage reconciled";
    }
    if (applied.applied) {
      this.recordDecision(
        "late_reconcile",
        `Reconciled late usage for ${params.publicRequestId} (+${applied.deltaTokens} tokens); spent quota permanently preserved.`
      );
      this.persist();
      return { reconciled: true, duplicate: false };
    }
    this.persist();
    return { reconciled: false, duplicate: true };
  }

  consumeParentPhase(params: {
    phase: "synthesis" | "verification";
    publicRequestId: string;
    inputTokens: number;
    outputTokens: number;
    costUsd?: number;
    durationMs?: number;
    modelActual?: string | null;
  }): { ok: boolean; remainingPhaseReserve: number } {
    this.recordUsage({
      phase: params.phase,
      publicRequestId: params.publicRequestId,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      costUsd: params.costUsd,
      durationMs: params.durationMs,
      source: "measured",
      modelActual: params.modelActual ?? null,
    });
    const remainingPhaseReserve =
      params.phase === "synthesis"
        ? Math.max(0, this.synthesisReserveTokens - this.spentSynthesisTokens)
        : Math.max(0, this.verificationReserveTokens - this.spentVerificationTokens);
    return { ok: true, remainingPhaseReserve };
  }

  recordFailoverClamp(detail: string): void {
    this.recordDecision("failover_clamp", detail);
    this.persist();
  }

  getSnapshot(): TeamBudgetSnapshot {
    return {
      rootRunId: this.rootRunId,
      totalTokens: this.totalTokens,
      parentSynthesisReserveTokens: this.synthesisReserveTokens,
      parentVerificationReserveTokens: this.verificationReserveTokens,
      totalCostUsd: this.totalCostUsd,
      parentCostReserveUsd: this.parentCostReserveUsd,
      spentChildTokens: this.spentChildTokens,
      spentSynthesisTokens: this.spentSynthesisTokens,
      spentVerificationTokens: this.spentVerificationTokens,
      spentInputTokens: this.spentInputTokens,
      spentOutputTokens: this.spentOutputTokens,
      spentCostUsd: this.spentCostUsd,
      totalDurationMs: this.totalDurationMs,
      reservedChildTokens: this.getActiveReservedTokens(),
      reservedChildCostUsd: this.getActiveReservedCostUsd(),
      availableChildTokens: this.getAvailableChildTokens(),
      availableSynthesisTokens: Math.max(0, this.synthesisReserveTokens - this.spentSynthesisTokens),
      availableVerificationTokens: Math.max(0, this.verificationReserveTokens - this.spentVerificationTokens),
      availableChildCostUsd: this.getAvailableChildCostUsd(),
      pinnedModel: this.pinnedModel,
      isPlanMode: this.isPlanMode,
      reservations: Array.from(this.reservations.values()).map((r) => ({ ...r })),
      usageRecords: Array.from(this.usageByRequestId.values()).map((u) => ({ ...u })),
      decisions: this.decisions.map((d) => ({ ...d })),
    };
  }
}

export function createTeamBudgetLedger(config: TeamBudgetConfig): TeamBudgetLedger {
  return new TeamBudgetLedger(config);
}
