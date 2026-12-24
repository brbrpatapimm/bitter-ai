import "server-only";

import crypto from "node:crypto";
import { getPairedSkillReplay, wipePairedSkillReplaysForScope } from "@/lib/learning/skill-replay";
import {
  getSkillHeldoutEvaluation,
  wipeSkillHeldoutEvaluationsForScope,
} from "@/lib/learning/heldout-service";
import {
  setLearningPolicy,
  wipeLessonCandidatesForScope,
} from "@/lib/learning/lesson-candidates";
import {
  clearRolloutCacheOnRestart,
  ensureSkillRolloutSchema,
  hashRolloutText,
  mapBoundJob,
  mapRolloutAuthority,
  mapRolloutVersion,
  resolveRolloutWorkspaceKey,
  setCachedActiveRollout,
  type BoundSkillJobRecord,
  type SkillRolloutAuthorityRecord,
  type SkillRolloutEvidence,
  type SkillRolloutHistoryRecord,
  type SkillRolloutPolicySnapshot,
  type SkillRolloutStatus,
  type SkillRolloutVersionRecord,
} from "@/lib/learning/skill-rollout-store";

export {
  clearRolloutCacheOnRestart,
  getCachedActiveRollout,
  type BoundSkillJobRecord,
  type SkillRolloutAuthorityRecord,
  type SkillRolloutEvidence,
  type SkillRolloutHistoryRecord,
  type SkillRolloutPolicySnapshot,
  type SkillRolloutStatus,
  type SkillRolloutVersionRecord,
} from "@/lib/learning/skill-rollout-store";

export interface WorkspaceSkillRolloutSnapshot {
  workspaceKey: string;
  authorities: SkillRolloutAuthorityRecord[];
  versions: SkillRolloutVersionRecord[];
  history: SkillRolloutHistoryRecord[];
}

function getOrCreateAuthority(
  db: ReturnType<typeof ensureSkillRolloutSchema>,
  ownerId: string,
  workspaceKey: string,
  skillId: string,
  now: number,
  optInWorkspace = false
): SkillRolloutAuthorityRecord {
  const existing = db
    .prepare(
      "SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?"
    )
    .get(ownerId, workspaceKey, skillId);
  if (existing) {
    const mapped = mapRolloutAuthority(existing);
    setCachedActiveRollout(ownerId, workspaceKey, skillId, mapped.activeVersion, mapped.revision);
    return mapped;
  }
  db.prepare(
    `INSERT INTO skill_rollout_authority
      (owner_id, workspace_key, skill_id, active_version, previous_active_version, revision, opt_in_workspace, auto_promotion_enabled, updated_at)
     VALUES (?, ?, ?, NULL, NULL, 1, ?, 0, ?)`
  ).run(ownerId, workspaceKey, skillId, optInWorkspace ? 1 : 0, now);
  const created = mapRolloutAuthority(
    db
      .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
      .get(ownerId, workspaceKey, skillId)!
  );
  setCachedActiveRollout(ownerId, workspaceKey, skillId, created.activeVersion, created.revision);
  return created;
}

function appendHistory(
  db: ReturnType<typeof ensureSkillRolloutSchema>,
  entry: {
    ownerId: string;
    workspaceKey: string;
    skillId: string;
    fromVersion: number | null;
    toVersion: number | null;
    action: string;
    actor: string;
    reason: string;
    evidenceSummary?: string | null;
    now: number;
  }
): void {
  db.prepare(
    `INSERT INTO skill_rollout_history
      (owner_id, workspace_key, skill_id, from_version, to_version, action, actor, reason, evidence_summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.ownerId,
    entry.workspaceKey,
    entry.skillId,
    entry.fromVersion,
    entry.toVersion,
    entry.action,
    entry.actor,
    entry.reason,
    entry.evidenceSummary ?? null,
    entry.now
  );
}

export function registerSkillRolloutVersion(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  version: number;
  parentVersion?: number | null;
  contentHash: string;
  status: SkillRolloutStatus;
  allowedTools: string[];
  permissionWidened?: boolean;
  evidence: Omit<SkillRolloutEvidence, "modelWeightsAdapted">;
  optInWorkspace?: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): { authority: SkillRolloutAuthorityRecord; versionRecord: SkillRolloutVersionRecord } {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const skillId = params.skillId.trim();
  const now = params.nowMs ?? Date.now();

  const sortedTools = [...new Set(params.allowedTools)].sort();
  const policy: SkillRolloutPolicySnapshot = {
    allowedTools: sortedTools,
    permissionsHash: hashRolloutText(`${sortedTools.join(",")}|${Boolean(params.permissionWidened)}`).slice(0, 20),
    permissionWidened: Boolean(params.permissionWidened),
  };
  const evidence: SkillRolloutEvidence = { ...params.evidence, modelWeightsAdapted: false };

  db.exec("BEGIN IMMEDIATE");
  try {
    const auth = getOrCreateAuthority(db, ownerId, workspaceKey, skillId, now, Boolean(params.optInWorkspace));
    db.prepare(
      `INSERT OR REPLACE INTO skill_rollout_versions
        (owner_id, workspace_key, skill_id, version, parent_version, content_hash, status,
         policy_json, evidence_json, user_decision_json, quarantined, quarantine_reason,
         shadow_matches, shadow_mismatches, shadow_regressions, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, 0, 0, 0, ?, ?)`
    ).run(
      ownerId,
      workspaceKey,
      skillId,
      params.version,
      params.parentVersion ?? null,
      params.contentHash,
      params.status,
      JSON.stringify(policy),
      JSON.stringify(evidence),
      now,
      now
    );

    if (params.status === "active") {
      const nextRev = auth.revision + 1;
      db.prepare(
        `UPDATE skill_rollout_authority
         SET active_version = ?, previous_active_version = ?, revision = ?,
             opt_in_workspace = CASE WHEN ? = 1 THEN 1 ELSE opt_in_workspace END,
             updated_at = ?
         WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?`
      ).run(params.version, auth.activeVersion, nextRev, params.optInWorkspace ? 1 : 0, now, ownerId, workspaceKey, skillId);
    } else if (params.optInWorkspace) {
      db.prepare(
        "UPDATE skill_rollout_authority SET opt_in_workspace = 1, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?"
      ).run(now, ownerId, workspaceKey, skillId);
    }
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }

  const authority = mapRolloutAuthority(
    db
      .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
      .get(ownerId, workspaceKey, skillId)!
  );
  setCachedActiveRollout(ownerId, workspaceKey, skillId, authority.activeVersion, authority.revision);
  const versionRecord = mapRolloutVersion(
    db
      .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?")
      .get(ownerId, workspaceKey, skillId, params.version)!
  );
  return { authority, versionRecord };
}

export function recordShadowDecision(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  version: number;
  prompt: string;
  candidateMatched: boolean;
  stableMatched: boolean;
  regressed: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; sideEffectsExecuted: 0; versionRecord?: SkillRolloutVersionRecord; error?: string } {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const now = params.nowMs ?? Date.now();
  const row = db
    .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?")
    .get(ownerId, workspaceKey, params.skillId.trim(), params.version);
  if (!row) return { ok: false, sideEffectsExecuted: 0, error: "Shadow skill version not found." };

  db.prepare(
    `INSERT INTO skill_rollout_shadow_logs
      (owner_id, workspace_key, skill_id, version, matched, stable_matched, regressed, prompt_hash, side_effects_executed, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    ownerId,
    workspaceKey,
    params.skillId.trim(),
    params.version,
    params.candidateMatched ? 1 : 0,
    params.stableMatched ? 1 : 0,
    params.regressed ? 1 : 0,
    hashRolloutText(params.prompt).slice(0, 16),
    now
  );
  db.prepare(
    `UPDATE skill_rollout_versions
     SET shadow_matches = shadow_matches + ?,
         shadow_mismatches = shadow_mismatches + ?,
         shadow_regressions = shadow_regressions + ?,
         updated_at = ?
     WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
  ).run(
    params.candidateMatched ? 1 : 0,
    params.candidateMatched !== params.stableMatched ? 1 : 0,
    params.regressed ? 1 : 0,
    now,
    ownerId,
    workspaceKey,
    params.skillId.trim(),
    params.version
  );

  const updated = mapRolloutVersion(
    db
      .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?")
      .get(ownerId, workspaceKey, params.skillId.trim(), params.version)!
  );
  return { ok: true, sideEffectsExecuted: 0, versionRecord: updated };
}

function validatePromotionGuards(params: {
  ver: SkillRolloutVersionRecord;
  auth: SkillRolloutAuthorityRecord;
  decisionSource: "user" | "model";
  approvePolicyChange?: boolean;
  autoMemoryEnabled?: boolean;
  stopped?: boolean;
}): string | null {
  if (params.stopped) return "Promotion blocked by active Stop signal.";
  if (params.autoMemoryEnabled === false) return "Promotion blocked: autoMemoryEnabled is OFF.";
  if (params.decisionSource !== "user") return "Explicit user approval is required for skill promotion.";
  if (!params.auth.optInWorkspace) return "Workspace has not opted in for staged skill rollout.";
  if (params.ver.quarantined || params.ver.status === "paused" || params.ver.status === "retired") {
    return `Version v${params.ver.version} is ${params.ver.status} and cannot be promoted.`;
  }
  const ev = params.ver.evidence;
  if (ev.replayMode !== "isolated_replay") {
    return "Simulated-only replay cannot promote a skill version; isolated replay required.";
  }
  if (!ev.holdoutVerified || !ev.holdoutComparable) {
    return "Holdout benchmark verification is required before promotion.";
  }
  if (!ev.requiredControlsPassed || ev.policyViolations > 0) {
    return "Required controls failed or policy violations detected.";
  }
  if (ev.holdoutWinDelta < 0 || ev.worsenedCases > 0) {
    return "Candidate regressed on held-out comparison cases.";
  }
  if (params.ver.policy.permissionWidened && !params.approvePolicyChange) {
    return "Permission or tool policy widening cannot be promoted automatically.";
  }
  return null;
}

export function setWorkspaceSkillRolloutOptIn(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  optInWorkspace: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): SkillRolloutAuthorityRecord {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const skillId = params.skillId.trim();
  const now = params.nowMs ?? Date.now();
  getOrCreateAuthority(db, ownerId, workspaceKey, skillId, now, false);
  db.prepare(
    "UPDATE skill_rollout_authority SET opt_in_workspace = ?, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?"
  ).run(params.optInWorkspace ? 1 : 0, now, ownerId, workspaceKey, skillId);
  return mapRolloutAuthority(
    db
      .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
      .get(ownerId, workspaceKey, skillId)!
  );
}

export function wipeSkillRolloutAndLearningScope(params: {
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): {
  wipedRolloutVersions: number;
  wipedReplays: number;
  wipedHeldout: number;
  wipedLessons: number;
  autoMemoryEnabled: false;
} {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const now = params.nowMs ?? Date.now();

  const verDel = db
    .prepare("DELETE FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ?")
    .run(ownerId, workspaceKey);
  db.prepare("DELETE FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ?").run(
    ownerId,
    workspaceKey
  );
  db.prepare("DELETE FROM skill_rollout_history WHERE owner_id = ? AND workspace_key = ?").run(
    ownerId,
    workspaceKey
  );
  db.prepare("DELETE FROM skill_rollout_shadow_logs WHERE owner_id = ? AND workspace_key = ?").run(
    ownerId,
    workspaceKey
  );
  db.prepare(
    "UPDATE skill_rollout_bound_jobs SET status = 'cancelled_revoked', resolution_reason = 'Workspace learning wiped by user', updated_at = ? WHERE owner_id = ? AND workspace_key = ?"
  ).run(now, ownerId, workspaceKey);
  clearRolloutCacheOnRestart();

  const wipedReplays = wipePairedSkillReplaysForScope({
    ownerId,
    workspaceRoot: params.workspaceRoot,
    baseDataDir: params.baseDataDir,
  });
  const wipedHeldout = wipeSkillHeldoutEvaluationsForScope({
    ownerId,
    workspaceRoot: params.workspaceRoot,
    baseDataDir: params.baseDataDir,
  });

  setLearningPolicy({
    ownerId,
    workspaceScope: workspaceKey,
    autoMemoryEnabled: false,
    allowWrite: false,
    frozen: true,
    baseDataDir: params.baseDataDir,
  });
  const lessonWipe = wipeLessonCandidatesForScope({
    ownerId,
    workspaceScope: workspaceKey,
    nowMs: now,
    baseDataDir: params.baseDataDir,
  });

  return {
    wipedRolloutVersions: Number(verDel.changes ?? 0),
    wipedReplays,
    wipedHeldout,
    wipedLessons: lessonWipe.deletedCount,
    autoMemoryEnabled: false,
  };
}

function resolveServerVerifiedEvidence(params: {
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  targetVersion: number;
  contentHash: string;
  replayRunId?: string | null;
  heldoutEvalId?: string | null;
  baseDataDir?: string;
}): { ok: true; evidence: SkillRolloutEvidence } | { ok: false; reason: string } {
  const replayId = params.replayRunId?.trim();
  const heldoutId = params.heldoutEvalId?.trim();
  if (!replayId) {
    return { ok: false, reason: "Server-verified replayRunId is required for promotion." };
  }
  if (!heldoutId) {
    return { ok: false, reason: "Server-verified heldoutEvalId is required for promotion." };
  }

  const replay = getPairedSkillReplay(replayId, params.baseDataDir);
  if (
    !replay ||
    replay.ownerId !== params.ownerId ||
    replay.workspaceKey !== params.workspaceKey ||
    replay.skillId !== params.skillId
  ) {
    return { ok: false, reason: "Replay evaluation ID not found in this skill/workspace scope." };
  }
  if (replay.candidateVersion !== params.targetVersion) {
    return {
      ok: false,
      reason: `Replay ${replayId} evaluated v${replay.candidateVersion}, not target v${params.targetVersion}.`,
    };
  }
  if (replay.candidateSkillHash !== params.contentHash) {
    return {
      ok: false,
      reason: `Replay ${replayId} skill content hash does not match target v${params.targetVersion}.`,
    };
  }
  if (replay.mode !== "isolated_replay" || replay.status !== "completed" || !replay.promotionReady) {
    return {
      ok: false,
      reason: replay.promotionBlockReason || `Replay ${replayId} is not promotion-ready (${replay.status}).`,
    };
  }

  const heldout = getSkillHeldoutEvaluation(heldoutId, params.baseDataDir);
  if (
    !heldout ||
    heldout.ownerId !== params.ownerId ||
    heldout.workspaceKey !== params.workspaceKey ||
    heldout.skillId !== params.skillId
  ) {
    return { ok: false, reason: "Holdout evaluation ID not found in this skill/workspace scope." };
  }
  if (heldout.candidateVersion !== params.targetVersion) {
    return {
      ok: false,
      reason: `Holdout ${heldoutId} evaluated v${heldout.candidateVersion}, not target v${params.targetVersion}.`,
    };
  }
  if (heldout.candidateSkillHash !== params.contentHash) {
    return {
      ok: false,
      reason: `Holdout ${heldoutId} skill content hash does not match target v${params.targetVersion}.`,
    };
  }
  if (heldout.executorKind !== "real_sandbox_runner" || !heldout.oracleIsolated) {
    return {
      ok: false,
      reason: `Holdout ${heldoutId} used simulated or non-isolated executor (${heldout.executorKind}) and cannot promote a skill.`,
    };
  }
  if (heldout.status !== "completed" || !heldout.eligibleForPromotion || !heldout.comparison?.comparable) {
    return {
      ok: false,
      reason:
        heldout.ineligibleReasons[0] ||
        `Holdout ${heldoutId} is not eligible for promotion (${heldout.status}).`,
    };
  }
  if (heldout.worsenedCaseIds.length > 0 || heldout.comparison.losses > 0) {
    return {
      ok: false,
      reason: `Holdout ${heldoutId} detected ${heldout.worsenedCaseIds.length} regressed case(s).`,
    };
  }

  return {
    ok: true,
    evidence: {
      replayMode: "isolated_replay",
      replayRunId: replay.runId,
      heldoutEvalId: heldout.evalId,
      holdoutVerified: true,
      holdoutComparable: heldout.comparison.comparable,
      holdoutWinDelta: heldout.comparison.wins - heldout.comparison.losses,
      requiredControlsPassed: Boolean(heldout.controls?.controlsValid),
      policyViolations: replay.candidateResult?.blockedCount ?? 0,
      sampleSize: heldout.pairs.length,
      worsenedCases: heldout.worsenedCaseIds.length,
      comparisonSummary: `replay=${replay.runId} heldout=${heldout.evalId} (+${heldout.comparison.wins} wins, ${heldout.comparison.losses} losses, ${heldout.pairs.length} pairs)`,
      modelWeightsAdapted: false,
    },
  };
}

export function promoteSkillRolloutVersion(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  targetVersion: number;
  expectedActiveVersion: number | null;
  expectedRevision: number;
  decisionSource: "user" | "model";
  replayRunId?: string | null;
  heldoutEvalId?: string | null;
  requireServerEvidence?: boolean;
  approvePolicyChange?: boolean;
  autoMemoryEnabled?: boolean;
  stopped?: boolean;
  reason?: string;
  nowMs?: number;
  baseDataDir?: string;
}):
  | { ok: true; authority: SkillRolloutAuthorityRecord; versionRecord: SkillRolloutVersionRecord }
  | { ok: false; conflict: boolean; reason: string } {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const skillId = params.skillId.trim();
  const now = params.nowMs ?? Date.now();

  db.exec("BEGIN IMMEDIATE");
  try {
    const authRow = db
      .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
      .get(ownerId, workspaceKey, skillId);
    if (!authRow) {
      db.exec("ROLLBACK");
      return { ok: false, conflict: false, reason: "Skill rollout authority not found for workspace." };
    }
    const auth = mapRolloutAuthority(authRow);
    if (auth.revision !== params.expectedRevision || auth.activeVersion !== params.expectedActiveVersion) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        conflict: true,
        reason: `CAS conflict: expected active v${String(params.expectedActiveVersion)} (rev ${params.expectedRevision}), found active v${String(auth.activeVersion)} (rev ${auth.revision}).`,
      };
    }

    const verRow = db
      .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?")
      .get(ownerId, workspaceKey, skillId, params.targetVersion);
    if (!verRow) {
      db.exec("ROLLBACK");
      return { ok: false, conflict: false, reason: `Skill version v${params.targetVersion} not found.` };
    }
    const ver = mapRolloutVersion(verRow);
    const mustVerifyServer = Boolean(
      params.requireServerEvidence || params.replayRunId || params.heldoutEvalId
    );
    let effectiveVer = ver;
    if (mustVerifyServer) {
      const verified = resolveServerVerifiedEvidence({
        ownerId,
        workspaceKey,
        skillId,
        targetVersion: params.targetVersion,
        contentHash: ver.contentHash,
        replayRunId: params.replayRunId ?? ver.evidence.replayRunId,
        heldoutEvalId: params.heldoutEvalId ?? ver.evidence.heldoutEvalId,
        baseDataDir: params.baseDataDir,
      });
      if (!verified.ok) {
        db.exec("ROLLBACK");
        return { ok: false, conflict: false, reason: verified.reason };
      }
      effectiveVer = { ...ver, evidence: verified.evidence };
    }
    const guardError = validatePromotionGuards({
      ver: effectiveVer,
      auth,
      decisionSource: params.decisionSource,
      approvePolicyChange: params.approvePolicyChange,
      autoMemoryEnabled: params.autoMemoryEnabled,
      stopped: params.stopped,
    });
    if (guardError) {
      db.exec("ROLLBACK");
      return { ok: false, conflict: false, reason: guardError };
    }

    const prevActive = auth.activeVersion;
    if (prevActive !== null && prevActive !== params.targetVersion) {
      db.prepare(
        "UPDATE skill_rollout_versions SET status = 'retired', updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?"
      ).run(now, ownerId, workspaceKey, skillId, prevActive);
    }

    const decision = { source: "user" as const, decision: "promoted", decidedAt: now };
    db.prepare(
      "UPDATE skill_rollout_versions SET status = 'active', evidence_json = ?, user_decision_json = ?, updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?"
    ).run(
      JSON.stringify(effectiveVer.evidence),
      JSON.stringify(decision),
      now,
      ownerId,
      workspaceKey,
      skillId,
      params.targetVersion
    );

    const nextRev = auth.revision + 1;
    db.prepare(
      `UPDATE skill_rollout_authority
       SET active_version = ?, previous_active_version = ?, revision = ?, updated_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND revision = ?`
    ).run(params.targetVersion, prevActive, nextRev, now, ownerId, workspaceKey, skillId, auth.revision);

    appendHistory(db, {
      ownerId,
      workspaceKey,
      skillId,
      fromVersion: prevActive,
      toVersion: params.targetVersion,
      action: "promote",
      actor: "user",
      reason: params.reason ?? "Opt-in workspace promotion after isolated replay and holdout verification",
      evidenceSummary: effectiveVer.evidence.comparisonSummary,
      now,
    });
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }

  const authority = mapRolloutAuthority(
    db
      .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
      .get(ownerId, workspaceKey, skillId)!
  );
  setCachedActiveRollout(ownerId, workspaceKey, skillId, authority.activeVersion, authority.revision);
  const versionRecord = mapRolloutVersion(
    db
      .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?")
      .get(ownerId, workspaceKey, skillId, params.targetVersion)!
  );
  return { ok: true, authority, versionRecord };
}

export function pauseOrQuarantineSkillVersion(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  version: number;
  quarantine?: boolean;
  revertToPrevious?: boolean;
  reason: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; authority?: SkillRolloutAuthorityRecord; affectedJobIds: string[]; error?: string } {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const skillId = params.skillId.trim();
  const now = params.nowMs ?? Date.now();
  const affectedJobIds: string[] = [];

  db.exec("BEGIN IMMEDIATE");
  try {
    const authRow = db
      .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
      .get(ownerId, workspaceKey, skillId);
    if (!authRow) {
      db.exec("ROLLBACK");
      return { ok: false, affectedJobIds: [], error: "Skill rollout authority not found." };
    }
    const auth = mapRolloutAuthority(authRow);
    const targetVerRow = db
      .prepare(
        "SELECT version FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?"
      )
      .get(ownerId, workspaceKey, skillId, params.version);
    if (!targetVerRow) {
      db.exec("ROLLBACK");
      return { ok: false, affectedJobIds: [], error: `Skill rollout version v${params.version} not found.` };
    }
    db.prepare(
      `UPDATE skill_rollout_versions
       SET status = 'paused', quarantined = ?, quarantine_reason = ?, updated_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?`
    ).run(params.quarantine ? 1 : 0, params.reason, now, ownerId, workspaceKey, skillId, params.version);

    // Only previously approved/superseded stable versions ('active' or 'retired')
    // are eligible rollback targets. Unapproved draft/candidate/shadow versions
    // and paused/quarantined versions must never be auto-activated on rollback.
    const healthyCandidates = (
      db
        .prepare(
          `SELECT version FROM skill_rollout_versions
           WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?
             AND version != ?
             AND quarantined = 0
             AND status IN ('active', 'retired')
           ORDER BY version DESC`
        )
        .all(ownerId, workspaceKey, skillId, params.version) as Array<{ version: number }>
    ).map((r) => Number(r.version));
    const healthySet = new Set(healthyCandidates);

    let nextActive = auth.activeVersion;
    let nextPrevious = auth.previousActiveVersion;
    if (auth.activeVersion === params.version) {
      if (params.revertToPrevious) {
        if (auth.previousActiveVersion !== null && healthySet.has(auth.previousActiveVersion)) {
          nextActive = auth.previousActiveVersion;
        } else {
          nextActive = healthyCandidates[0] ?? null;
        }
      } else {
        nextActive = null;
      }
      if (nextActive !== null) {
        db.prepare(
          "UPDATE skill_rollout_versions SET status = 'active', updated_at = ? WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?"
        ).run(now, ownerId, workspaceKey, skillId, nextActive);
        nextPrevious = healthyCandidates.find((v) => v !== nextActive) ?? null;
      } else {
        nextPrevious = null;
      }
    } else if (nextPrevious !== null && !healthySet.has(nextPrevious)) {
      nextPrevious = healthyCandidates.find((v) => v !== nextActive) ?? null;
    }

    const nextRev = auth.revision + 1;
    db.prepare(
      `UPDATE skill_rollout_authority
       SET active_version = ?, previous_active_version = ?, auto_promotion_enabled = 0, revision = ?, updated_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?`
    ).run(nextActive, nextPrevious, nextRev, now, ownerId, workspaceKey, skillId);

    const queuedJobs = db
      .prepare(
        `SELECT job_id FROM skill_rollout_bound_jobs
         WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND bound_version = ? AND status = 'queued'`
      )
      .all(ownerId, workspaceKey, skillId, params.version);
    for (const j of queuedJobs) {
      const jid = String(j.job_id);
      affectedJobIds.push(jid);
      db.prepare(
        "UPDATE skill_rollout_bound_jobs SET status = 'cancelled_revoked', resolution_reason = ?, updated_at = ? WHERE job_id = ?"
      ).run(`Revoked v${params.version}: ${params.reason}`, now, jid);
    }

    appendHistory(db, {
      ownerId,
      workspaceKey,
      skillId,
      fromVersion: auth.activeVersion,
      toVersion: nextActive,
      action: params.quarantine ? "quarantine" : params.revertToPrevious ? "revert" : "pause",
      actor: "user",
      reason: params.reason,
      now,
    });
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }

  const authority = mapRolloutAuthority(
    db
      .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
      .get(ownerId, workspaceKey, skillId)!
  );
  setCachedActiveRollout(ownerId, workspaceKey, skillId, authority.activeVersion, authority.revision);
  return { ok: true, authority, affectedJobIds };
}

export function bindSkillRolloutJob(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  version: number;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; job: BoundSkillJobRecord } | { ok: false; error: string } {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const now = params.nowMs ?? Date.now();
  const verRow = db
    .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?")
    .get(ownerId, workspaceKey, params.skillId.trim(), params.version);
  if (!verRow) return { ok: false, error: "Bound skill version not found." };
  const ver = mapRolloutVersion(verRow);
  const jobId = `sjob_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    `INSERT INTO skill_rollout_bound_jobs
      (job_id, owner_id, workspace_key, skill_id, bound_version, bound_policy_hash, status, resolution_reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', NULL, ?, ?)`
  ).run(jobId, ownerId, workspaceKey, params.skillId.trim(), ver.version, ver.policy.permissionsHash, now, now);

  return {
    ok: true,
    job: mapBoundJob(db.prepare("SELECT * FROM skill_rollout_bound_jobs WHERE job_id = ?").get(jobId)!),
  };
}

export function claimBoundSkillJob(params: {
  jobId: string;
  autoMemoryEnabled?: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): { runnable: boolean; action: "run" | "cancelled" | "reevaluate"; reason: string; job?: BoundSkillJobRecord } {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const row = db.prepare("SELECT * FROM skill_rollout_bound_jobs WHERE job_id = ?").get(params.jobId);
  if (!row) return { runnable: false, action: "cancelled", reason: "Bound job not found." };
  const job = mapBoundJob(row);

  if (params.autoMemoryEnabled === false) {
    db.prepare(
      "UPDATE skill_rollout_bound_jobs SET status = 'cancelled_revoked', resolution_reason = ?, updated_at = ? WHERE job_id = ?"
    ).run("Cancelled: autoMemoryEnabled is OFF.", now, job.jobId);
    return { runnable: false, action: "cancelled", reason: "Cancelled: autoMemoryEnabled is OFF.", job };
  }
  if (job.status === "cancelled_revoked") {
    return {
      runnable: false,
      action: "cancelled",
      reason: job.resolutionReason || "Bound skill version was revoked before worker start.",
      job,
    };
  }

  const verRow = db
    .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? AND skill_id = ? AND version = ?")
    .get(job.ownerId, job.workspaceKey, job.skillId, job.boundVersion);
  const authRow = db
    .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?")
    .get(job.ownerId, job.workspaceKey, job.skillId);
  if (!verRow || !authRow) {
    return { runnable: false, action: "cancelled", reason: "Skill version or authority missing.", job };
  }
  const ver = mapRolloutVersion(verRow);
  const auth = mapRolloutAuthority(authRow);
  setCachedActiveRollout(auth.ownerId, auth.workspaceKey, auth.skillId, auth.activeVersion, auth.revision);

  if (ver.quarantined || ver.status !== "active" || auth.activeVersion !== ver.version) {
    const reason = `Version v${ver.version} is no longer active (${ver.status}); worker cancelled or must re-evaluate.`;
    db.prepare(
      "UPDATE skill_rollout_bound_jobs SET status = 'cancelled_revoked', resolution_reason = ?, updated_at = ? WHERE job_id = ?"
    ).run(reason, now, job.jobId);
    return { runnable: false, action: "cancelled", reason, job: { ...job, status: "cancelled_revoked", resolutionReason: reason } };
  }
  if (ver.policy.permissionsHash !== job.boundPolicyHash) {
    const reason = "Skill permission policy changed after enqueue; re-evaluation required.";
    db.prepare(
      "UPDATE skill_rollout_bound_jobs SET status = 'needs_reevaluation', resolution_reason = ?, updated_at = ? WHERE job_id = ?"
    ).run(reason, now, job.jobId);
    return { runnable: false, action: "reevaluate", reason, job: { ...job, status: "needs_reevaluation", resolutionReason: reason } };
  }

  db.prepare("UPDATE skill_rollout_bound_jobs SET status = 'running', updated_at = ? WHERE job_id = ?").run(now, job.jobId);
  return { runnable: true, action: "run", reason: "Bound version active and policy verified.", job: { ...job, status: "running" } };
}

export function completeBoundSkillJob(params: {
  jobId: string;
  outcome: "success" | "failure" | "user_correction";
  reason?: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; job: BoundSkillJobRecord } | { ok: false; error: string } {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const nextStatus = params.outcome === "success" ? "completed" : "failed";
  const reason = params.reason?.trim().slice(0, 300) || null;
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM skill_rollout_bound_jobs WHERE job_id = ?").get(params.jobId);
    if (!row) {
      db.exec("ROLLBACK");
      return { ok: false, error: "Bound job not found." };
    }
    const job = mapBoundJob(row);
    if (
      job.status === "cancelled_revoked" ||
      job.status === "completed" ||
      job.status === "failed"
    ) {
      db.exec("ROLLBACK");
      return { ok: false, error: `Bound job is already terminal (${job.status}).` };
    }
    const upd = db
      .prepare(
        `UPDATE skill_rollout_bound_jobs
         SET status = ?, resolution_reason = ?, updated_at = ?
         WHERE job_id = ? AND status NOT IN ('completed', 'failed', 'cancelled_revoked')`
      )
      .run(nextStatus, reason, now, job.jobId);
    if (Number(upd.changes ?? 0) === 0) {
      db.exec("ROLLBACK");
      return { ok: false, error: "Bound job already transitioned to a terminal state." };
    }
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
  const updated = mapBoundJob(
    db.prepare("SELECT * FROM skill_rollout_bound_jobs WHERE job_id = ?").get(params.jobId)!
  );
  return { ok: true, job: updated };
}

export function getWorkspaceSkillRolloutSnapshot(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): WorkspaceSkillRolloutSnapshot {
  const db = ensureSkillRolloutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = resolveRolloutWorkspaceKey(params.workspaceRoot);
  const authorities = db
    .prepare("SELECT * FROM skill_rollout_authority WHERE owner_id = ? AND workspace_key = ? ORDER BY skill_id ASC")
    .all(ownerId, workspaceKey)
    .map(mapRolloutAuthority);
  for (const a of authorities) {
    setCachedActiveRollout(a.ownerId, a.workspaceKey, a.skillId, a.activeVersion, a.revision);
  }
  const versions = db
    .prepare("SELECT * FROM skill_rollout_versions WHERE owner_id = ? AND workspace_key = ? ORDER BY skill_id ASC, version DESC")
    .all(ownerId, workspaceKey)
    .map(mapRolloutVersion);
  const history = db
    .prepare("SELECT * FROM skill_rollout_history WHERE owner_id = ? AND workspace_key = ? ORDER BY id DESC LIMIT 30")
    .all(ownerId, workspaceKey)
    .map((r) => ({
      id: Number(r.id),
      ownerId: String(r.owner_id ?? ""),
      workspaceKey: String(r.workspace_key ?? ""),
      skillId: String(r.skill_id ?? ""),
      fromVersion: r.from_version == null ? null : Number(r.from_version),
      toVersion: r.to_version == null ? null : Number(r.to_version),
      action: String(r.action ?? ""),
      actor: String(r.actor ?? ""),
      reason: String(r.reason ?? ""),
      evidenceSummary: r.evidence_summary ? String(r.evidence_summary) : null,
      createdAt: Number(r.created_at ?? 0),
    }));
  return { workspaceKey, authorities, versions, history };
}
