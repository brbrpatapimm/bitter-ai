import "server-only";

import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { completeBoundSkillJob, pauseOrQuarantineSkillVersion } from "@/lib/learning/skill-rollout";

export const SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES = 3;
export const SKILL_DEGRADED_CORRECTION_RATE = 0.5;
export const SKILL_MIN_RUNS_FOR_RATE_CHECK = 4;

export type SkillHealthStatus = "healthy" | "degraded" | "auto_demoted";

export interface SkillHealthRecord {
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  version: number;
  runs: number;
  successes: number;
  failures: number;
  corrections: number;
  consecutiveFailures: number;
  successRate: number;
  correctionRate: number;
  healthStatus: SkillHealthStatus;
  autoDemoted: boolean;
  lastOutcome: "success" | "failure" | "user_correction" | null;
  lastError: string | null;
  updatedAt: number;
}

function ensureSkillHealthSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_version_telemetry (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      successes INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0,
      corrections INTEGER NOT NULL DEFAULT 0,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      auto_demoted INTEGER NOT NULL DEFAULT 0,
      last_outcome TEXT,
      last_error TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, skill_id, version)
    );
    CREATE TABLE IF NOT EXISTS skill_telemetry_events (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      event_key TEXT NOT NULL,
      recorded_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, event_key)
    );
  `);
  return db;
}

function classifyHealth(params: {
  runs: number;
  failures: number;
  corrections: number;
  consecutiveFailures: number;
  autoDemoted: boolean;
}): SkillHealthStatus {
  if (params.autoDemoted) {
    return "auto_demoted";
  }
  const correctionRate = params.runs > 0 ? params.corrections / params.runs : 0;
  if (
    params.consecutiveFailures >= 2 ||
    (params.runs >= SKILL_MIN_RUNS_FOR_RATE_CHECK && correctionRate >= SKILL_DEGRADED_CORRECTION_RATE)
  ) {
    return "degraded";
  }
  return "healthy";
}

function mapHealthRow(row: Record<string, unknown>): SkillHealthRecord {
  const runs = Number(row.runs ?? 0);
  const successes = Number(row.successes ?? 0);
  const failures = Number(row.failures ?? 0);
  const corrections = Number(row.corrections ?? 0);
  const consecutiveFailures = Number(row.consecutive_failures ?? 0);
  const autoDemoted = Number(row.auto_demoted ?? 0) === 1;
  return {
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    skillId: String(row.skill_id ?? ""),
    version: Number(row.version ?? 1),
    runs,
    successes,
    failures,
    corrections,
    consecutiveFailures,
    successRate: runs > 0 ? Number((successes / runs).toFixed(4)) : 0,
    correctionRate: runs > 0 ? Number((corrections / runs).toFixed(4)) : 0,
    healthStatus: classifyHealth({ runs, failures, corrections, consecutiveFailures, autoDemoted }),
    autoDemoted,
    lastOutcome: (row.last_outcome as SkillHealthRecord["lastOutcome"]) ?? null,
    lastError: row.last_error ? String(row.last_error) : null,
    updatedAt: Number(row.updated_at ?? 0),
  };
}

/**
 * Hermes-style closed-loop skill telemetry: tracks real invocation outcomes per
 * (owner, workspace, skill, version). Persists `auto_demoted = 1` strictly AFTER
 * `pauseOrQuarantineSkillVersion` succeeds inside its rollout transaction.
 * Failed/unregistered demotions stay retryable (`autoDemoted = false`, `demotionStatus = "pending_retry"`).
 */
export function recordSkillInvocationOutcome(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  version: number;
  outcome: "success" | "failure" | "user_correction";
  errorMessage?: string;
  eventKey?: string;
  nowMs?: number;
  baseDataDir?: string;
}): {
  health: SkillHealthRecord;
  demoted: boolean;
  revertedToVersion: number | null;
  demotionStatus?: "none" | "demoted" | "pending_retry" | "duplicate_ignored";
  demotionError?: string;
} {
  const db = ensureSkillHealthSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const skillId = params.skillId.trim();
  const version = Math.floor(params.version);
  if (!ownerId || !skillId || !Number.isFinite(version) || version < 1) {
    throw new Error("Invalid skill telemetry scope (ownerId, skillId, version >= 1 required).");
  }
  const now = params.nowMs ?? Date.now();
  const eventKey = params.eventKey?.trim();
  let shouldAttemptDemote = false;
  let wasDemoted = false;
  let consecutiveFailures = 0;
  let lastError: string | null = null;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (eventKey) {
      const dup = db
        .prepare(
          "SELECT 1 FROM skill_telemetry_events WHERE owner_id = ? AND workspace_key = ? AND event_key = ?"
        )
        .get(ownerId, workspaceKey, eventKey);
      if (dup) {
        const existingRow = db
          .prepare(
            `SELECT * FROM skill_version_telemetry
             WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
          )
          .get(ownerId, workspaceKey, skillId, version) as Record<string, unknown> | undefined;
        if (existingRow) {
          db.exec("COMMIT");
          return {
            health: mapHealthRow(existingRow),
            demoted: false,
            revertedToVersion: null,
            demotionStatus: "duplicate_ignored",
          };
        }
      }
    }

    const existing = db
      .prepare(
        `SELECT * FROM skill_version_telemetry
         WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
      )
      .get(ownerId, workspaceKey, skillId, version) as Record<string, unknown> | undefined;

    const runs = Number(existing?.runs ?? 0) + 1;
    const successes = Number(existing?.successes ?? 0) + (params.outcome === "success" ? 1 : 0);
    const failures = Number(existing?.failures ?? 0) + (params.outcome === "failure" ? 1 : 0);
    const corrections = Number(existing?.corrections ?? 0) + (params.outcome === "user_correction" ? 1 : 0);
    consecutiveFailures =
      params.outcome === "success" ? 0 : Number(existing?.consecutive_failures ?? 0) + 1;
    wasDemoted = Number(existing?.auto_demoted ?? 0) === 1;
    shouldAttemptDemote =
      !wasDemoted && consecutiveFailures >= SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES;
    lastError =
      params.outcome === "success" ? null : (params.errorMessage?.trim().slice(0, 300) || null);

    // Record counters with auto_demoted preserved as-is (NEVER mark auto_demoted before rollout succeeds!)
    db.prepare(
      `INSERT OR REPLACE INTO skill_version_telemetry
        (owner_id, workspace_key, skill_id, version, runs, successes, failures, corrections,
         consecutive_failures, auto_demoted, last_outcome, last_error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ownerId,
      workspaceKey,
      skillId,
      version,
      runs,
      successes,
      failures,
      corrections,
      consecutiveFailures,
      wasDemoted ? 1 : 0,
      params.outcome,
      lastError,
      now
    );

    if (eventKey) {
      db.prepare(
        `INSERT OR IGNORE INTO skill_telemetry_events (owner_id, workspace_key, event_key, recorded_at)
         VALUES (?, ?, ?, ?)`
      ).run(ownerId, workspaceKey, eventKey, now);
    }
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }

  let demoted = false;
  let revertedToVersion: number | null = null;
  let demotionStatus: "none" | "demoted" | "pending_retry" = wasDemoted ? "demoted" : "none";
  let demotionError: string | undefined;

  if (shouldAttemptDemote) {
    try {
      const res = pauseOrQuarantineSkillVersion({
        ownerId,
        workspaceRoot: params.workspaceRoot,
        skillId,
        version,
        quarantine: true,
        revertToPrevious: true,
        reason: `Auto-demoted after ${consecutiveFailures} consecutive failure(s)/correction(s): ${lastError ?? "runtime degradation"}`,
        nowMs: now,
        baseDataDir: params.baseDataDir,
      });
      if (res.ok) {
        db.prepare(
          `UPDATE skill_version_telemetry
           SET auto_demoted = 1, updated_at = ?
           WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
        ).run(now, ownerId, workspaceKey, skillId, version);
        demoted = true;
        revertedToVersion = res.authority?.activeVersion ?? null;
        demotionStatus = "demoted";
      } else {
        demotionStatus = "pending_retry";
        demotionError = res.error ?? "Quarantine/rollback did not complete.";
      }
    } catch (err) {
      demotionStatus = "pending_retry";
      demotionError = err instanceof Error ? err.message : String(err);
    }
  }

  const row = db
    .prepare(
      `SELECT * FROM skill_version_telemetry
       WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
    )
    .get(ownerId, workspaceKey, skillId, version) as Record<string, unknown>;

  return {
    health: mapHealthRow(row),
    demoted,
    revertedToVersion,
    demotionStatus,
    ...(demotionError ? { demotionError } : {}),
  };
}

/**
 * Automatic execution-path completion hook for regular bound skill jobs:
 * closes the job record and automatically feeds outcome telemetry into Hermes-style
 * auto-demotion without requiring manual API reporting.
 */
export function finalizeBoundSkillJob(params: {
  jobId: string;
  workspaceRoot: string;
  outcome: "success" | "failure" | "user_correction";
  errorMessage?: string;
  nowMs?: number;
  baseDataDir?: string;
}) {
  const completed = completeBoundSkillJob({
    jobId: params.jobId,
    outcome: params.outcome,
    reason: params.errorMessage,
    nowMs: params.nowMs,
    baseDataDir: params.baseDataDir,
  });
  if (!completed.ok) return { ok: false as const, error: completed.error };
  const telemetry = recordSkillInvocationOutcome({
    ownerId: completed.job.ownerId,
    workspaceRoot: params.workspaceRoot,
    skillId: completed.job.skillId,
    version: completed.job.boundVersion,
    outcome: params.outcome,
    errorMessage: params.errorMessage,
    eventKey: `bound-job:${completed.job.jobId}`,
    nowMs: params.nowMs,
    baseDataDir: params.baseDataDir,
  });
  return { ok: true as const, job: completed.job, telemetry };
}

export function getSkillHealthStatus(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId?: string;
  baseDataDir?: string;
}): SkillHealthRecord[] {
  const db = ensureSkillHealthSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const rows = params.skillId
    ? db
        .prepare(
          `SELECT * FROM skill_version_telemetry
           WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?
           ORDER BY version DESC`
        )
        .all(ownerId, workspaceKey, params.skillId.trim())
    : db
        .prepare(
          `SELECT * FROM skill_version_telemetry
           WHERE owner_id = ? AND workspace_key = ?
           ORDER BY updated_at DESC`
        )
        .all(ownerId, workspaceKey);
  return rows.map((r) => mapHealthRow(r as Record<string, unknown>));
}

export const SKILL_MIN_SUCCESS_RATE = 0.6;
export const SKILL_STALE_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Flags/demotes noisy skills (successRate < 60% with >= 4 runs) and prunes stale
 * un-invoked telemetry rows older than 30 days.
 */
export function pruneStaleOrNoisySkills(params: {
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): { noisyDemoted: string[]; stalePruned: string[] } {
  const db = ensureSkillHealthSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const staleBefore = now - SKILL_STALE_DAYS_MS;

  const records = getSkillHealthStatus({
    ownerId,
    workspaceRoot: params.workspaceRoot,
    baseDataDir: params.baseDataDir,
  });

  const noisyDemoted: string[] = [];
  const stalePruned: string[] = [];

  for (const rec of records) {
    if (
      !rec.autoDemoted &&
      rec.runs >= SKILL_MIN_RUNS_FOR_RATE_CHECK &&
      rec.successRate < SKILL_MIN_SUCCESS_RATE
    ) {
      db.prepare(
        `UPDATE skill_version_telemetry
         SET auto_demoted = 1, last_error = COALESCE(last_error, ?), updated_at = ?
         WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
      ).run(
        `Auto-demoted: low success rate (${Math.round(rec.successRate * 100)}% over ${rec.runs} runs)`,
        now,
        ownerId,
        workspaceKey,
        rec.skillId,
        rec.version
      );
      noisyDemoted.push(`${rec.skillId}@v${rec.version}`);
      continue;
    }

    if (rec.updatedAt > 0 && rec.updatedAt < staleBefore) {
      db.prepare(
        `DELETE FROM skill_version_telemetry
         WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
      ).run(ownerId, workspaceKey, rec.skillId, rec.version);
      stalePruned.push(`${rec.skillId}@v${rec.version}`);
    }
  }

  return { noisyDemoted, stalePruned };
}
