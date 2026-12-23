import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  runIsolatedCaseWithVerifier,
  sha256Text,
  type IsolatedSkillExecutor,
  type PinnedReplayRegistry,
  type SkillReplayCaseResult,
  type SkillReplaySideResult,
} from "@/lib/learning/skill-replay-verifier";

export {
  computeDirectorySnapshotHash,
  type IsolatedSkillExecutor,
  type PinnedReplayCase,
  type PinnedReplayRegistry,
  type ReplayCaseKind,
  type ReplayCaseVerdict,
  type SkillReplayCaseResult,
  type SkillReplayExecutionOutput,
  type SkillReplaySideResult,
} from "@/lib/learning/skill-replay-verifier";

export interface PairedSkillReplayRecord {
  runId: string;
  mode: "isolated_replay";
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  baselineSkillHash: string;
  candidateSkillHash: string;
  registryId: string;
  registryHash: string;
  runnerHash: string;
  budgetUsd: number;
  seed: number;
  attemptsUsed: number;
  maxAttempts: number;
  status: "in_progress" | "completed" | "stopped" | "hash_mismatch";
  baselineResult: SkillReplaySideResult | null;
  candidateResult: SkillReplaySideResult | null;
  promotionReady: boolean;
  promotionBlockReason: string | null;
  autoActivated: false;
  createdAt: number;
  updatedAt: number;
}

export interface SkillReplayDashboardView {
  runId: string;
  mode: "isolated_replay";
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  status: PairedSkillReplayRecord["status"];
  promotionReady: boolean;
  promotionBlockReason: string | null;
  autoActivated: false;
  costDeltaUsd: number | null;
  durationDeltaMs: number | null;
  cases: Array<{
    caseId: string;
    kind: string;
    baselineVerdict: string;
    candidateVerdict: string;
    baselineReason: string;
    candidateReason: string;
    baselineCostUsd: number | null;
    candidateCostUsd: number | null;
  }>;
}

function ensurePairedReplaySchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_paired_replays (
      run_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      baseline_version INTEGER NOT NULL,
      candidate_version INTEGER NOT NULL,
      baseline_skill_hash TEXT NOT NULL,
      candidate_skill_hash TEXT NOT NULL,
      registry_id TEXT NOT NULL,
      registry_hash TEXT NOT NULL,
      runner_hash TEXT NOT NULL,
      budget_usd REAL NOT NULL,
      seed INTEGER NOT NULL,
      attempts_used INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL,
      baseline_result_json TEXT,
      candidate_result_json TEXT,
      promotion_ready INTEGER NOT NULL DEFAULT 0,
      promotion_block_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  return db;
}

function computeRegistryHash(registry: PinnedReplayRegistry): string {
  const payload = {
    registryId: registry.registryId,
    registryVersion: registry.registryVersion,
    cases: registry.cases.map((c) => ({
      caseId: c.caseId,
      kind: c.kind,
      fixtureHash: c.fixtureHash,
      allowedEditPaths: [...c.allowedEditPaths].sort(),
      protectedOraclePaths: [...c.protectedOraclePaths].sort(),
      testCommand: c.testCommand,
      timeoutMs: c.timeoutMs,
    })),
  };
  return sha256Text(JSON.stringify(payload));
}

function summarizeSide(
  side: "baseline" | "candidate",
  skillId: string,
  skillVersion: number,
  skillHash: string,
  cases: SkillReplayCaseResult[],
  now: number
): SkillReplaySideResult {
  return {
    side,
    skillId,
    skillVersion,
    skillHash,
    completedAt: now,
    cases,
    passedCount: cases.filter((c) => c.verdict === "pass").length,
    failedCount: cases.filter((c) => c.verdict === "fail").length,
    blockedCount: cases.filter((c) => c.verdict === "blocked").length,
    timeoutCount: cases.filter((c) => c.verdict === "timeout").length,
    invalidFixtureCount: cases.filter((c) => c.verdict === "invalid_fixture").length,
    totalDurationMs: cases.reduce((sum, c) => sum + c.durationMs, 0),
    totalCostUsd: Number(cases.reduce((sum, c) => sum + c.costUsd, 0).toFixed(6)),
  };
}

function evaluatePromotionReadiness(
  baseline: SkillReplaySideResult | null,
  candidate: SkillReplaySideResult | null,
  budgetUsd: number
): { promotionReady: boolean; blockReason: string | null } {
  if (!baseline || !candidate) {
    return { promotionReady: false, blockReason: "Incomplete paired replay: both baseline and candidate measurements are required." };
  }
  if (candidate.invalidFixtureCount > 0 || baseline.invalidFixtureCount > 0) {
    return { promotionReady: false, blockReason: "Invalid fixture detected during isolated replay." };
  }
  if (candidate.blockedCount > 0 || candidate.timeoutCount > 0 || candidate.failedCount > 0) {
    const firstBad = candidate.cases.find((c) => c.verdict !== "pass");
    return {
      promotionReady: false,
      blockReason: firstBad ? `Candidate failed case ${firstBad.caseId}: ${firstBad.reason}` : "Candidate did not pass all replay cases.",
    };
  }
  if (candidate.totalCostUsd > budgetUsd) {
    return { promotionReady: false, blockReason: `Candidate cost (${candidate.totalCostUsd}) exceeded budget (${budgetUsd}).` };
  }
  const baseById = new Map(baseline.cases.map((c) => [c.caseId, c.verdict]));
  for (const cand of candidate.cases) {
    if (baseById.get(cand.caseId) === "pass" && cand.verdict !== "pass") {
      return { promotionReady: false, blockReason: `Candidate regressed on case ${cand.caseId}.` };
    }
  }
  return { promotionReady: true, blockReason: null };
}

function mapReplayRow(row: Record<string, unknown>): PairedSkillReplayRecord {
  return {
    runId: String(row.run_id ?? ""),
    mode: "isolated_replay",
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    skillId: String(row.skill_id ?? ""),
    baselineVersion: Number(row.baseline_version ?? 1),
    candidateVersion: Number(row.candidate_version ?? 2),
    baselineSkillHash: String(row.baseline_skill_hash ?? ""),
    candidateSkillHash: String(row.candidate_skill_hash ?? ""),
    registryId: String(row.registry_id ?? ""),
    registryHash: String(row.registry_hash ?? ""),
    runnerHash: String(row.runner_hash ?? ""),
    budgetUsd: Number(row.budget_usd ?? 1),
    seed: Number(row.seed ?? 42),
    attemptsUsed: Number(row.attempts_used ?? 0),
    maxAttempts: Number(row.max_attempts ?? 2),
    status: String(row.status ?? "in_progress") as PairedSkillReplayRecord["status"],
    baselineResult: row.baseline_result_json
      ? (JSON.parse(String(row.baseline_result_json)) as SkillReplaySideResult)
      : null,
    candidateResult: row.candidate_result_json
      ? (JSON.parse(String(row.candidate_result_json)) as SkillReplaySideResult)
      : null,
    promotionReady: Number(row.promotion_ready ?? 0) === 1,
    promotionBlockReason: row.promotion_block_reason ? String(row.promotion_block_reason) : null,
    autoActivated: false,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function saveReplayRow(db: ReturnType<typeof ensurePairedReplaySchema>, rec: PairedSkillReplayRecord): void {
  db.prepare(
    `INSERT OR REPLACE INTO skill_paired_replays
      (run_id, owner_id, workspace_key, skill_id, baseline_version, candidate_version,
       baseline_skill_hash, candidate_skill_hash, registry_id, registry_hash, runner_hash,
       budget_usd, seed, attempts_used, max_attempts, status,
       baseline_result_json, candidate_result_json, promotion_ready, promotion_block_reason,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    rec.runId,
    rec.ownerId,
    rec.workspaceKey,
    rec.skillId,
    rec.baselineVersion,
    rec.candidateVersion,
    rec.baselineSkillHash,
    rec.candidateSkillHash,
    rec.registryId,
    rec.registryHash,
    rec.runnerHash,
    rec.budgetUsd,
    rec.seed,
    rec.attemptsUsed,
    rec.maxAttempts,
    rec.status,
    rec.baselineResult ? JSON.stringify(rec.baselineResult) : null,
    rec.candidateResult ? JSON.stringify(rec.candidateResult) : null,
    rec.promotionReady ? 1 : 0,
    rec.promotionBlockReason,
    rec.createdAt,
    rec.updatedAt
  );
}

export function getPairedSkillReplay(runId: string, baseDataDir?: string): PairedSkillReplayRecord | null {
  const db = ensurePairedReplaySchema(baseDataDir);
  const row = db.prepare("SELECT * FROM skill_paired_replays WHERE run_id = ?").get(runId);
  return row ? mapReplayRow(row) : null;
}

export function runPairedSkillReplay(params: {
  runId?: string;
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  baselineSkillHash: string;
  candidateSkillHash: string;
  registry: PinnedReplayRegistry;
  runnerVersion?: string;
  allowedTools: string[];
  budgetUsd?: number;
  seed?: number;
  maxAttempts?: number;
  executor: IsolatedSkillExecutor;
  signal?: AbortSignal;
  /** Interrupt hook for testing restart-in-middle recovery (FK49C). */
  interruptAfterSide?: "baseline";
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; record: PairedSkillReplayRecord; executedSides: Array<"baseline" | "candidate"> } | { ok: false; error: string } {
  const db = ensurePairedReplaySchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const registryHash = computeRegistryHash(params.registry);
  const runnerHash = sha256Text(
    `${params.runnerVersion ?? "isolated-replay-v1"}|${[...params.allowedTools].sort().join(",")}`
  );
  const budgetUsd = params.budgetUsd ?? 1.0;
  const seed = params.seed ?? 42;
  const maxAttempts = Math.max(1, params.maxAttempts ?? 2);

  let record: PairedSkillReplayRecord;
  if (params.runId) {
    const existing = getPairedSkillReplay(params.runId, params.baseDataDir);
    if (!existing) return { ok: false, error: "Replay run not found." };
    if (existing.ownerId !== params.ownerId.trim() || existing.workspaceKey !== workspaceKey) {
      return { ok: false, error: "Replay run does not belong to this owner/workspace scope." };
    }
    if (
      existing.baselineSkillHash !== params.baselineSkillHash ||
      existing.candidateSkillHash !== params.candidateSkillHash ||
      existing.registryHash !== registryHash ||
      existing.runnerHash !== runnerHash
    ) {
      existing.status = "hash_mismatch";
      existing.promotionReady = false;
      existing.promotionBlockReason = "Cannot resume replay: pinned fixture, skill, or runner hash drifted.";
      existing.updatedAt = now;
      saveReplayRow(db, existing);
      return { ok: false, error: existing.promotionBlockReason };
    }
    if (existing.attemptsUsed >= existing.maxAttempts && existing.status !== "completed") {
      return { ok: false, error: `Max replay attempts (${existing.maxAttempts}) exceeded.` };
    }
    record = { ...existing, attemptsUsed: existing.attemptsUsed + 1, updatedAt: now };
  } else {
    record = {
      runId: `rpl_${crypto.randomBytes(6).toString("hex")}`,
      mode: "isolated_replay",
      ownerId: params.ownerId.trim(),
      workspaceKey,
      skillId: params.skillId.trim(),
      baselineVersion: params.baselineVersion,
      candidateVersion: params.candidateVersion,
      baselineSkillHash: params.baselineSkillHash,
      candidateSkillHash: params.candidateSkillHash,
      registryId: params.registry.registryId,
      registryHash,
      runnerHash,
      budgetUsd,
      seed,
      attemptsUsed: 1,
      maxAttempts,
      status: "in_progress",
      baselineResult: null,
      candidateResult: null,
      promotionReady: false,
      promotionBlockReason: "Replay in progress.",
      autoActivated: false,
      createdAt: now,
      updatedAt: now,
    };
  }

  const executedSides: Array<"baseline" | "candidate"> = [];

  if (!record.baselineResult) {
    const cases = params.registry.cases.map((pinnedCase) =>
      runIsolatedCaseWithVerifier({
        pinnedCase,
        side: "baseline",
        skillId: record.skillId,
        skillVersion: record.baselineVersion,
        skillHash: record.baselineSkillHash,
        allowedTools: params.allowedTools,
        seed,
        executor: params.executor,
        signal: params.signal,
      })
    );
    record.baselineResult = summarizeSide("baseline", record.skillId, record.baselineVersion, record.baselineSkillHash, cases, now);
    executedSides.push("baseline");
    record.updatedAt = now;
    if (params.signal?.aborted || params.interruptAfterSide === "baseline") {
      record.status = params.signal?.aborted ? "stopped" : "in_progress";
      const promo = evaluatePromotionReadiness(record.baselineResult, record.candidateResult, budgetUsd);
      record.promotionReady = promo.promotionReady;
      record.promotionBlockReason = promo.blockReason;
      saveReplayRow(db, record);
      return { ok: true, record, executedSides };
    }
    saveReplayRow(db, record);
  }

  if (!record.candidateResult) {
    const cases = params.registry.cases.map((pinnedCase) =>
      runIsolatedCaseWithVerifier({
        pinnedCase,
        side: "candidate",
        skillId: record.skillId,
        skillVersion: record.candidateVersion,
        skillHash: record.candidateSkillHash,
        allowedTools: params.allowedTools,
        seed,
        executor: params.executor,
        signal: params.signal,
      })
    );
    record.candidateResult = summarizeSide("candidate", record.skillId, record.candidateVersion, record.candidateSkillHash, cases, now);
    executedSides.push("candidate");
  }

  record.status = params.signal?.aborted ? "stopped" : "completed";
  const promo = evaluatePromotionReadiness(record.baselineResult, record.candidateResult, budgetUsd);
  record.promotionReady = promo.promotionReady;
  record.promotionBlockReason = promo.blockReason;
  record.updatedAt = now;
  saveReplayRow(db, record);
  return { ok: true, record, executedSides };
}

export function listPairedSkillReplays(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId?: string;
  limit?: number;
  baseDataDir?: string;
}): PairedSkillReplayRecord[] {
  const db = ensurePairedReplaySchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const limit = Math.max(1, Math.min(100, params.limit ?? 20));
  const rows = params.skillId
    ? db
        .prepare(
          `SELECT * FROM skill_paired_replays
           WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(params.ownerId.trim(), workspaceKey, params.skillId.trim(), limit)
    : db
        .prepare(
          `SELECT * FROM skill_paired_replays
           WHERE owner_id = ? AND workspace_key = ?
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(params.ownerId.trim(), workspaceKey, limit);
  return rows.map((r) => mapReplayRow(r as Record<string, unknown>));
}

export function wipePairedSkillReplaysForScope(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId?: string;
  baseDataDir?: string;
}): number {
  const db = ensurePairedReplaySchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const res = params.skillId
    ? db
        .prepare(
          "DELETE FROM skill_paired_replays WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?"
        )
        .run(params.ownerId.trim(), workspaceKey, params.skillId.trim())
    : db
        .prepare("DELETE FROM skill_paired_replays WHERE owner_id = ? AND workspace_key = ?")
        .run(params.ownerId.trim(), workspaceKey);
  return Number(res.changes ?? 0);
}

export function purgeExpiredSkillReplays(params: {
  maxAgeMs: number;
  nowMs?: number;
  baseDataDir?: string;
}): number {
  const db = ensurePairedReplaySchema(params.baseDataDir);
  const cutoff = (params.nowMs ?? Date.now()) - Math.max(1_000, params.maxAgeMs);
  const res = db.prepare("DELETE FROM skill_paired_replays WHERE updated_at < ?").run(cutoff);
  return Number(res.changes ?? 0);
}

export function buildReplayDashboardView(record: PairedSkillReplayRecord): SkillReplayDashboardView {
  const baseCases = new Map((record.baselineResult?.cases ?? []).map((c) => [c.caseId, c]));
  const candCases = new Map((record.candidateResult?.cases ?? []).map((c) => [c.caseId, c]));
  const caseIds = Array.from(new Set([...baseCases.keys(), ...candCases.keys()]));

  const costDeltaUsd =
    record.baselineResult && record.candidateResult
      ? Number((record.candidateResult.totalCostUsd - record.baselineResult.totalCostUsd).toFixed(6))
      : null;
  const durationDeltaMs =
    record.baselineResult && record.candidateResult
      ? record.candidateResult.totalDurationMs - record.baselineResult.totalDurationMs
      : null;

  return {
    runId: record.runId,
    mode: record.mode,
    skillId: record.skillId,
    baselineVersion: record.baselineVersion,
    candidateVersion: record.candidateVersion,
    status: record.status,
    promotionReady: record.promotionReady,
    promotionBlockReason: record.promotionBlockReason,
    autoActivated: false,
    costDeltaUsd,
    durationDeltaMs,
    cases: caseIds.map((caseId) => {
      const b = baseCases.get(caseId);
      const c = candCases.get(caseId);
      return {
        caseId,
        kind: c?.kind ?? b?.kind ?? "positive",
        baselineVerdict: b?.verdict ?? "missing",
        candidateVerdict: c?.verdict ?? "missing",
        baselineReason: b?.reason ?? "Not measured",
        candidateReason: c?.reason ?? "Not measured",
        baselineCostUsd: b ? b.costUsd : null,
        candidateCostUsd: c ? c.costUsd : null,
      };
    }),
  };
}
