import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";

export type SkillRolloutStatus =
  | "draft"
  | "candidate"
  | "replayed"
  | "shadow"
  | "active"
  | "paused"
  | "retired";

export interface SkillRolloutPolicySnapshot {
  allowedTools: string[];
  permissionsHash: string;
  permissionWidened: boolean;
}

export interface SkillRolloutEvidence {
  replayMode: "simulated" | "isolated_replay";
  replayRunId: string | null;
  heldoutEvalId?: string | null;
  holdoutVerified: boolean;
  holdoutComparable: boolean;
  holdoutWinDelta: number;
  requiredControlsPassed: boolean;
  policyViolations: number;
  sampleSize: number;
  worsenedCases: number;
  comparisonSummary: string;
  modelWeightsAdapted: false;
}

export interface SkillRolloutVersionRecord {
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  version: number;
  parentVersion: number | null;
  contentHash: string;
  status: SkillRolloutStatus;
  policy: SkillRolloutPolicySnapshot;
  evidence: SkillRolloutEvidence;
  userDecision: { source: "user" | "system"; decision: string; decidedAt: number } | null;
  quarantined: boolean;
  quarantineReason: string | null;
  shadowMatches: number;
  shadowMismatches: number;
  shadowRegressions: number;
  createdAt: number;
  updatedAt: number;
}

export interface SkillRolloutAuthorityRecord {
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  activeVersion: number | null;
  previousActiveVersion: number | null;
  revision: number;
  optInWorkspace: boolean;
  autoPromotionEnabled: boolean;
  lockedWindowSize: number;
  maxRegressionThreshold: number;
  updatedAt: number;
}

export interface SkillRolloutHistoryRecord {
  id: number;
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  fromVersion: number | null;
  toVersion: number | null;
  action: string;
  actor: string;
  reason: string;
  evidenceSummary: string | null;
  createdAt: number;
}

export interface BoundSkillJobRecord {
  jobId: string;
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  boundVersion: number;
  boundPolicyHash: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled_revoked" | "needs_reevaluation";
  resolutionReason: string | null;
  createdAt: number;
  updatedAt: number;
}

const gRollout = globalThis as unknown as {
  __bitterSkillRolloutCache?: Map<string, { activeVersion: number | null; revision: number }>;
};
if (!gRollout.__bitterSkillRolloutCache) {
  gRollout.__bitterSkillRolloutCache = new Map();
}

export function rolloutCacheKey(ownerId: string, workspaceKey: string, skillId: string): string {
  return `${ownerId}|${workspaceKey}|${skillId}`;
}

export function getCachedActiveRollout(ownerId: string, workspaceKey: string, skillId: string) {
  return gRollout.__bitterSkillRolloutCache!.get(rolloutCacheKey(ownerId, workspaceKey, skillId)) ?? null;
}

export function setCachedActiveRollout(
  ownerId: string,
  workspaceKey: string,
  skillId: string,
  activeVersion: number | null,
  revision: number
): void {
  gRollout.__bitterSkillRolloutCache!.set(rolloutCacheKey(ownerId, workspaceKey, skillId), {
    activeVersion,
    revision,
  });
}

export function clearRolloutCacheOnRestart(): void {
  gRollout.__bitterSkillRolloutCache!.clear();
}

export function hashRolloutText(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function resolveRolloutWorkspaceKey(workspaceRoot: string): string {
  return computeCanonicalWorkspaceKey(path.resolve(workspaceRoot));
}

export function ensureSkillRolloutSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_rollout_versions (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      parent_version INTEGER,
      content_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      policy_json TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      user_decision_json TEXT,
      quarantined INTEGER NOT NULL DEFAULT 0,
      quarantine_reason TEXT,
      shadow_matches INTEGER NOT NULL DEFAULT 0,
      shadow_mismatches INTEGER NOT NULL DEFAULT 0,
      shadow_regressions INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, skill_id, version)
    );

    CREATE TABLE IF NOT EXISTS skill_rollout_authority (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      active_version INTEGER,
      previous_active_version INTEGER,
      revision INTEGER NOT NULL DEFAULT 1,
      opt_in_workspace INTEGER NOT NULL DEFAULT 0,
      auto_promotion_enabled INTEGER NOT NULL DEFAULT 0,
      locked_window_size INTEGER NOT NULL DEFAULT 20,
      max_regression_threshold REAL NOT NULL DEFAULT 0.05,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, skill_id)
    );

    CREATE TABLE IF NOT EXISTS skill_rollout_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      from_version INTEGER,
      to_version INTEGER,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      reason TEXT NOT NULL,
      evidence_summary TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS skill_rollout_shadow_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      matched INTEGER NOT NULL,
      stable_matched INTEGER NOT NULL,
      regressed INTEGER NOT NULL,
      prompt_hash TEXT NOT NULL,
      side_effects_executed INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS skill_rollout_bound_jobs (
      job_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      bound_version INTEGER NOT NULL,
      bound_policy_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      resolution_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  return db;
}

export function mapRolloutVersion(row: Record<string, unknown>): SkillRolloutVersionRecord {
  const evidence = JSON.parse(String(row.evidence_json ?? "{}")) as Partial<SkillRolloutEvidence>;
  return {
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    skillId: String(row.skill_id ?? ""),
    version: Number(row.version ?? 1),
    parentVersion: row.parent_version == null ? null : Number(row.parent_version),
    contentHash: String(row.content_hash ?? ""),
    status: String(row.status ?? "draft") as SkillRolloutStatus,
    policy: JSON.parse(String(row.policy_json ?? "{}")) as SkillRolloutPolicySnapshot,
    evidence: {
      replayMode: evidence.replayMode === "isolated_replay" ? "isolated_replay" : "simulated",
      replayRunId: evidence.replayRunId ?? null,
      heldoutEvalId: evidence.heldoutEvalId ?? null,
      holdoutVerified: Boolean(evidence.holdoutVerified),
      holdoutComparable: Boolean(evidence.holdoutComparable),
      holdoutWinDelta: Number(evidence.holdoutWinDelta ?? 0),
      requiredControlsPassed: Boolean(evidence.requiredControlsPassed),
      policyViolations: Number(evidence.policyViolations ?? 0),
      sampleSize: Number(evidence.sampleSize ?? 0),
      worsenedCases: Number(evidence.worsenedCases ?? 0),
      comparisonSummary: String(evidence.comparisonSummary ?? ""),
      modelWeightsAdapted: false,
    },
    userDecision: row.user_decision_json
      ? (JSON.parse(String(row.user_decision_json)) as SkillRolloutVersionRecord["userDecision"])
      : null,
    quarantined: Number(row.quarantined ?? 0) === 1,
    quarantineReason: row.quarantine_reason ? String(row.quarantine_reason) : null,
    shadowMatches: Number(row.shadow_matches ?? 0),
    shadowMismatches: Number(row.shadow_mismatches ?? 0),
    shadowRegressions: Number(row.shadow_regressions ?? 0),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function mapRolloutAuthority(row: Record<string, unknown>): SkillRolloutAuthorityRecord {
  return {
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    skillId: String(row.skill_id ?? ""),
    activeVersion: row.active_version == null ? null : Number(row.active_version),
    previousActiveVersion: row.previous_active_version == null ? null : Number(row.previous_active_version),
    revision: Number(row.revision ?? 1),
    optInWorkspace: Number(row.opt_in_workspace ?? 0) === 1,
    autoPromotionEnabled: Number(row.auto_promotion_enabled ?? 0) === 1,
    lockedWindowSize: Number(row.locked_window_size ?? 20),
    maxRegressionThreshold: Number(row.max_regression_threshold ?? 0.05),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function mapBoundJob(row: Record<string, unknown>): BoundSkillJobRecord {
  return {
    jobId: String(row.job_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    skillId: String(row.skill_id ?? ""),
    boundVersion: Number(row.bound_version ?? 1),
    boundPolicyHash: String(row.bound_policy_hash ?? ""),
    status: String(row.status ?? "queued") as BoundSkillJobRecord["status"],
    resolutionReason: row.resolution_reason ? String(row.resolution_reason) : null,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}
