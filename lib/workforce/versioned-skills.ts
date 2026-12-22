import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import type { TeachStepDraft, TeachWorkflowDraftRecord } from "@/lib/workforce/teach-recorder";

export type SkillVersionState = "draft" | "evaluated" | "approved" | "revoked" | "held";

export interface SkillReplayFixture {
  fixtureId: string;
  repoName: string;
  branch: string;
  workspaceRoot: string;
  testsPass: boolean;
  allowedTools: string[];
}

export interface SkillReplayReport {
  mode: "simulated" | "isolated_replay";
  passed: boolean;
  promotionEligible?: boolean;
  fixturesEvaluated: number;
  distinctRepos: number;
  failedStepId: string | null;
  executedSteps: string[];
  blockedReason: string | null;
  hardcodedPathDetected: boolean;
}

export interface VersionedSkillRecord {
  skillId: string;
  version: number;
  ownerId: string;
  workspaceKey: string;
  title: string;
  sourceLessonId: string;
  state: SkillVersionState;
  parameters: string[];
  requiredTools: string[];
  steps: TeachStepDraft[];
  evaluationPassed: boolean;
  evaluationReport: SkillReplayReport | null;
  copiedGrants: [];
  runsTotal: number;
  verifiedSuccesses: number;
  manualCorrections: number;
  procedureFailures: number;
  infraFailures: number;
  createdAt: number;
  updatedAt: number;
}

export interface RoutineSkillPinRecord {
  routineId: string;
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  pinnedVersion: number;
  status: "active" | "held_version_revoked";
  holdReason: string | null;
  updatedAt: number;
}

function ensureVersionedSkillSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS versioned_skills (
      skill_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      title TEXT NOT NULL,
      source_lesson_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'draft',
      parameters_json TEXT NOT NULL,
      required_tools_json TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      evaluation_passed INTEGER NOT NULL DEFAULT 0,
      evaluation_report_json TEXT,
      runs_total INTEGER NOT NULL DEFAULT 0,
      verified_successes INTEGER NOT NULL DEFAULT 0,
      manual_corrections INTEGER NOT NULL DEFAULT 0,
      procedure_failures INTEGER NOT NULL DEFAULT 0,
      infra_failures INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (skill_id, version)
    );
    CREATE INDEX IF NOT EXISTS idx_versioned_skills_scope
      ON versioned_skills(owner_id, workspace_key, skill_id, version DESC);

    CREATE TABLE IF NOT EXISTS routine_skill_pins (
      routine_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      pinned_version INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      hold_reason TEXT,
      updated_at INTEGER NOT NULL
    );
  `);
  return db;
}

function mapSkill(row: Record<string, unknown>): VersionedSkillRecord {
  return {
    skillId: String(row.skill_id ?? ""),
    version: Number(row.version ?? 1),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    title: String(row.title ?? ""),
    sourceLessonId: String(row.source_lesson_id ?? ""),
    state: String(row.state ?? "draft") as SkillVersionState,
    parameters: JSON.parse(String(row.parameters_json ?? "[]")) as string[],
    requiredTools: JSON.parse(String(row.required_tools_json ?? "[]")) as string[],
    steps: JSON.parse(String(row.steps_json ?? "[]")) as TeachStepDraft[],
    evaluationPassed: Number(row.evaluation_passed ?? 0) === 1,
    evaluationReport: row.evaluation_report_json
      ? (JSON.parse(String(row.evaluation_report_json)) as SkillReplayReport)
      : null,
    copiedGrants: [],
    runsTotal: Number(row.runs_total ?? 0),
    verifiedSuccesses: Number(row.verified_successes ?? 0),
    manualCorrections: Number(row.manual_corrections ?? 0),
    procedureFailures: Number(row.procedure_failures ?? 0),
    infraFailures: Number(row.infra_failures ?? 0),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function mapPin(row: Record<string, unknown>): RoutineSkillPinRecord {
  return {
    routineId: String(row.routine_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    skillId: String(row.skill_id ?? ""),
    pinnedVersion: Number(row.pinned_version ?? 1),
    status: String(row.status ?? "active") as RoutineSkillPinRecord["status"],
    holdReason: row.hold_reason ? String(row.hold_reason) : null,
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function createSkillVersionFromDraft(params: {
  skillId?: string;
  draft: TeachWorkflowDraftRecord;
  workspaceRoot: string;
  extraTools?: string[];
  nowMs?: number;
  baseDataDir?: string;
}): VersionedSkillRecord {
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const skillId = params.skillId?.trim() || `vskill_${crypto.randomBytes(5).toString("hex")}`;

  const maxRow = db
    .prepare("SELECT COALESCE(MAX(version), 0) AS max_ver FROM versioned_skills WHERE skill_id = ?")
    .get(skillId);
  const nextVersion = Number(maxRow?.max_ver ?? 0) + 1;
  const requiredTools = Array.from(
    new Set([...params.draft.steps.map((s) => s.tool), ...(params.extraTools ?? [])])
  ).sort();

  db.prepare(
    `INSERT INTO versioned_skills
     (skill_id, version, owner_id, workspace_key, title, source_lesson_id, state, parameters_json, required_tools_json, steps_json, evaluation_passed, evaluation_report_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, 0, NULL, ?, ?)`
  ).run(
    skillId,
    nextVersion,
    params.draft.ownerId,
    workspaceKey,
    params.draft.title,
    params.draft.lessonId,
    JSON.stringify(params.draft.parameters),
    JSON.stringify(requiredTools),
    JSON.stringify(params.draft.steps),
    now,
    now
  );

  return mapSkill(
    db
      .prepare("SELECT * FROM versioned_skills WHERE skill_id = ? AND version = ?")
      .get(skillId, nextVersion)!
  );
}

export function getSkillVersion(params: {
  skillId: string;
  version: number;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): VersionedSkillRecord | null {
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare(
      "SELECT * FROM versioned_skills WHERE skill_id = ? AND version = ? AND owner_id = ? AND workspace_key = ?"
    )
    .get(params.skillId, params.version, params.ownerId.trim(), workspaceKey);
  return row ? mapSkill(row) : null;
}

/**
 * Offline replay evaluator across distinct repo fixtures using an independent oracle.
 * - Rejects hardcoded absolute paths.
 * - Stops immediately when a precondition fails (e.g. failing tests before draft_patch) or tool permission is missing!
 */
export function replaySkillVersionOffline(params: {
  skillId: string;
  version: number;
  ownerId: string;
  workspaceRoot: string;
  fixtures: SkillReplayFixture[];
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; report: SkillReplayReport; skill: VersionedSkillRecord } | { ok: false; error: string } {
  const skill = getSkillVersion(params);
  if (!skill) return { ok: false, error: "Skill version not found in workspace scope." };

  const distinctRepos = new Set(params.fixtures.map((f) => `${f.repoName}:${f.branch}:${f.workspaceRoot}`)).size;
  const serializedParams = JSON.stringify(skill.steps.map((s) => s.params));
  const hardcodedPathDetected = /[A-Za-z]:\\|\/Users\/|\/home\//.test(serializedParams);

  const executedSteps: string[] = [];
  let failedStepId: string | null = null;
  let blockedReason: string | null = null;

  if (hardcodedPathDetected) {
    blockedReason = "Hardcoded host path detected in skill parameters.";
  } else if (distinctRepos < 2) {
    blockedReason = "At least 2 distinct repository/branch/path fixtures are required for replay evaluation.";
  } else {
    outer: for (const fx of params.fixtures) {
      let testsPassedInFixture = false;
      const allowedSet = new Set(fx.allowedTools);
      for (const step of skill.steps) {
        if (!allowedSet.has(step.tool)) {
          failedStepId = step.stepId;
          blockedReason = `Tool "${step.tool}" permission revoked or unavailable in fixture ${fx.fixtureId}.`;
          break outer;
        }
        if (step.precondition === "tests_must_pass_before_draft" && !testsPassedInFixture) {
          failedStepId = step.stepId;
          blockedReason = `Precondition failed before "${step.tool}": passing verification required.`;
          break outer;
        }
        executedSteps.push(`${fx.fixtureId}:${step.stepId}:${step.tool}`);
        if (step.tool === "run_verification") {
          if (!fx.testsPass) {
            failedStepId = step.stepId;
            blockedReason = `Verification failed in fixture ${fx.fixtureId}; halted subsequent steps.`;
            break outer;
          }
          testsPassedInFixture = true;
        }
      }
    }
  }

  const passed = !blockedReason;
  const report: SkillReplayReport = {
    mode: "simulated",
    passed,
    promotionEligible: false,
    fixturesEvaluated: params.fixtures.length,
    distinctRepos,
    failedStepId,
    executedSteps,
    blockedReason,
    hardcodedPathDetected,
  };

  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.prepare(
    `UPDATE versioned_skills
     SET state = CASE WHEN state = 'draft' THEN 'evaluated' ELSE state END,
         evaluation_passed = ?,
         evaluation_report_json = ?,
         updated_at = ?
     WHERE skill_id = ? AND version = ?`
  ).run(passed ? 1 : 0, JSON.stringify(report), now, skill.skillId, skill.version);

  const updated = getSkillVersion(params)!;
  return { ok: true, report, skill: updated };
}

export function diffSkillVersions(
  v1: VersionedSkillRecord,
  v2: VersionedSkillRecord
): {
  addedTools: string[];
  removedTools: string[];
  permissionWidened: boolean;
  stepCountDelta: number;
} {
  const s1 = new Set(v1.requiredTools);
  const s2 = new Set(v2.requiredTools);
  const addedTools = v2.requiredTools.filter((t) => !s1.has(t));
  const removedTools = v1.requiredTools.filter((t) => !s2.has(t));
  return {
    addedTools,
    removedTools,
    permissionWidened: addedTools.length > 0,
    stepCountDelta: v2.steps.length - v1.steps.length,
  };
}

export function approveSkillVersion(params: {
  skillId: string;
  version: number;
  ownerId: string;
  workspaceRoot: string;
  decisionSource: "user" | "model";
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; skill: VersionedSkillRecord } | { ok: false; error: string } {
  if (params.decisionSource !== "user") {
    return { ok: false, error: "Only explicit user approval can promote a versioned skill." };
  }
  const skill = getSkillVersion(params);
  if (!skill) return { ok: false, error: "Skill version not found." };
  if (!skill.evaluationPassed) {
    return { ok: false, error: "Cannot approve skill version before passing 2-fixture offline replay." };
  }
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  db.prepare(
    "UPDATE versioned_skills SET state = 'approved', updated_at = ? WHERE skill_id = ? AND version = ?"
  ).run(params.nowMs ?? Date.now(), skill.skillId, skill.version);
  return { ok: true, skill: getSkillVersion(params)! };
}

export function pinRoutineToSkillVersion(params: {
  routineId: string;
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  version: number;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; pin: RoutineSkillPinRecord } | { ok: false; error: string } {
  const skill = getSkillVersion(params);
  if (!skill || skill.state !== "approved") {
    return { ok: false, error: "Routine can only pin an approved skill version." };
  }
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  db.prepare(
    `INSERT OR REPLACE INTO routine_skill_pins
     (routine_id, owner_id, workspace_key, skill_id, pinned_version, status, hold_reason, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', NULL, ?)`
  ).run(params.routineId.trim(), params.ownerId.trim(), workspaceKey, skill.skillId, skill.version, now);

  const row = db
    .prepare("SELECT * FROM routine_skill_pins WHERE routine_id = ?")
    .get(params.routineId.trim())!;
  return { ok: true, pin: mapPin(row) };
}

export function getRoutineSkillPin(params: {
  routineId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): RoutineSkillPinRecord | null {
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare("SELECT * FROM routine_skill_pins WHERE routine_id = ? AND owner_id = ? AND workspace_key = ?")
    .get(params.routineId.trim(), params.ownerId.trim(), workspaceKey);
  return row ? mapPin(row) : null;
}

/**
 * Revokes a faulty skill version and holds any routine pinned to it (NEVER silently switches versions!).
 */
export function revokeSkillVersion(params: {
  skillId: string;
  version: number;
  ownerId: string;
  workspaceRoot: string;
  reason: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; skill: VersionedSkillRecord; heldRoutineIds: string[] } | { ok: false; error: string } {
  const skill = getSkillVersion(params);
  if (!skill) return { ok: false, error: "Skill version not found." };
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const heldRoutineIds: string[] = [];

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "UPDATE versioned_skills SET state = 'revoked', updated_at = ? WHERE skill_id = ? AND version = ?"
    ).run(now, skill.skillId, skill.version);

    const affected = db
      .prepare(
        "SELECT routine_id FROM routine_skill_pins WHERE skill_id = ? AND pinned_version = ? AND owner_id = ? AND workspace_key = ?"
      )
      .all(skill.skillId, skill.version, skill.ownerId, skill.workspaceKey);

    for (const r of affected) {
      const rid = String(r.routine_id);
      heldRoutineIds.push(rid);
      db.prepare(
        "UPDATE routine_skill_pins SET status = 'held_version_revoked', hold_reason = ?, updated_at = ? WHERE routine_id = ?"
      ).run(`Skill ${skill.skillId}@v${skill.version} revoked: ${params.reason}`, now, rid);
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }

  return { ok: true, skill: getSkillVersion(params)!, heldRoutineIds };
}

export function recordSkillVersionRunTelemetry(params: {
  skillId: string;
  version: number;
  ownerId: string;
  workspaceRoot: string;
  outcome: "verified_success" | "manual_correction" | "procedure_failure" | "infra_failure";
  nowMs?: number;
  baseDataDir?: string;
}): VersionedSkillRecord | null {
  const skill = getSkillVersion(params);
  if (!skill) return null;
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const col =
    params.outcome === "verified_success"
      ? "verified_successes"
      : params.outcome === "manual_correction"
        ? "manual_corrections"
        : params.outcome === "procedure_failure"
          ? "procedure_failures"
          : "infra_failures";
  db.prepare(
    `UPDATE versioned_skills
     SET runs_total = runs_total + 1,
         ${col} = ${col} + 1,
         updated_at = ?
     WHERE skill_id = ? AND version = ?`
  ).run(params.nowMs ?? Date.now(), skill.skillId, skill.version);
  return getSkillVersion(params);
}

/**
 * Explains why the active skill matcher selected or skipped each skill version.
 * Drafts, revoked, and held versions are NEVER eligible.
 */
export function matchApprovedSkillsWithReason(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): Array<{ skillId: string; version: number; eligible: boolean; reason: string }> {
  const db = ensureVersionedSkillSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const rows = db
    .prepare(
      "SELECT * FROM versioned_skills WHERE owner_id = ? AND workspace_key = ? ORDER BY skill_id ASC, version DESC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapSkill);

  return rows.map((s) => {
    if (s.state === "approved" && s.evaluationPassed) {
      return { skillId: s.skillId, version: s.version, eligible: true, reason: "approved_and_verified" };
    }
    return {
      skillId: s.skillId,
      version: s.version,
      eligible: false,
      reason: `skipped_${s.state}`,
    };
  });
}
