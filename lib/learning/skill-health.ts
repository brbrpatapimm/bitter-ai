import "server-only";

import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { pauseOrQuarantineSkillVersion } from "@/lib/learning/skill-rollout";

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
  if (params.autoDemoted || params.consecutiveFailures >= SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES) {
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
 * (owner, workspace, skill, version). Automatically quarantines & demotes an active
 * learned skill back to the prior healthy version once consecutive failures cross
 * threshold (default: 3), keeping scope isolation and disabling auto-promotion.
 */
export function recordSkillInvocationOutcome(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  version: number;
  outcome: "success" | "failure" | "user_correction";
  errorMessage?: string;
  nowMs?: number;
  baseDataDir?: string;
}): {
  health: SkillHealthRecord;
  demoted: boolean;
  revertedToVersion: number | null;
} {
  const db = ensureSkillHealthSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const skillId = params.skillId.trim();
  const version = Math.max(1, Math.floor(params.version));
  const now = params.nowMs ?? Date.now();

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
  const consecutiveFailures =
    params.outcome === "success" ? 0 : Number(existing?.consecutive_failures ?? 0) + 1;
  const wasDemoted = Number(existing?.auto_demoted ?? 0) === 1;
  const shouldDemote = !wasDemoted && consecutiveFailures >= SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES;
  const lastError =
    params.outcome === "success" ? null : (params.errorMessage?.trim().slice(0, 300) || null);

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
    wasDemoted || shouldDemote ? 1 : 0,
    params.outcome,
    lastError,
    now
  );

  let demoted = false;
  let revertedToVersion: number | null = null;
  if (shouldDemote) {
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
      demoted = true;
      revertedToVersion = res.authority?.activeVersion ?? null;
    }
  }

  const row = db
    .prepare(
      `SELECT * FROM skill_version_telemetry
       WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
    )
    .get(ownerId, workspaceKey, skillId, version) as Record<string, unknown>;

  return { health: mapHealthRow(row), demoted, revertedToVersion };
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
