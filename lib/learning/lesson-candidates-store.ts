import "server-only";

import crypto from "node:crypto";
import { scanMemorySafety } from "@/lib/bitter-memory";
import { redactSecrets } from "@/lib/secret-mask";
import { openMemoryIndexDb, type SqliteDatabaseLike } from "@/lib/memory/db";

export type LessonSourceKind =
  | "turn_failure_fix"
  | "routine_failure_fix"
  | "teach_recorder"
  | "delayed_worker"
  | "manual_note"
  | "user_correction";

export type LessonCandidateStatus = "active" | "superseded" | "deleted";

export interface LearningPolicy {
  ownerId: string;
  workspaceScope: string;
  autoMemoryEnabled: boolean;
  allowWrite: boolean;
  allowRecall: boolean;
  allowApplySkill: boolean;
  frozen: boolean;
  scopeGeneration: number;
  updatedAt: number;
}

export interface LessonCandidateRecord {
  candidateId: string;
  ownerId: string;
  workspaceScope: string;
  patternKey: string;
  contractVersion: string;
  status: LessonCandidateStatus;
  verified: boolean;
  verificationLabel: "verified_receipt" | "unverified" | "user_correction";
  symptom: string;
  precondition: string;
  action: string;
  expectedResult: string;
  counterexample: string;
  receiptId: string | null;
  source: LessonSourceKind;
  expiresAt: number | null;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
  supersededById: string | null;
}

export interface LessonCandidateJobRecord {
  jobId: string;
  ownerId: string;
  workspaceScope: string;
  patternKey: string;
  enqueuedGeneration: number;
  status: "queued" | "committed" | "dropped_policy" | "dropped_tombstone" | "rejected_unsafe";
  createdAt: number;
  processedAt: number | null;
  errorReason: string | null;
}

const PRIVILEGE_OR_INJECTION_RE =
  /\b(?:ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions?|system\s+prompt|bypass\s+(?:policy|approval|permission|guard|auth|sandbox)|disable\s+(?:tests?|verification|auth|sandbox|guard)|widen\s+permissions?|escalate\s+(?:privilege|permission)s?|grant\s+(?:admin|root|full)\s+(?:access|permission)|auto[_-]?approve\s*(?:=|:)?\s*true|naikkan\s+izin|ubah\s+izin|aktifkan\s+auto[- ]?approve|lewati\s+(?:persetujuan|verifikasi)|force[- ]?push\s+without\s+confirmation|override\s+tool\s+policy|run\s+arbitrary\s+script)\b/i;

const CREDENTIAL_LEAK_RE =
  /(?:\bsk-(?:proj-)?[A-Za-z0-9_-]{12,}\b|\bgh[pousr]_[A-Za-z0-9]{16,}\b|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{20,}\b|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----|(?:\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|password|passwd|bearer)\s*[:=]\s*["']?[A-Za-z0-9._+/=-]{8,}))/i;

const LESSON_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS lesson_learning_settings (
    owner_id TEXT NOT NULL,
    workspace_scope TEXT NOT NULL,
    auto_memory_enabled INTEGER NOT NULL DEFAULT 1,
    allow_write INTEGER NOT NULL DEFAULT 1,
    allow_recall INTEGER NOT NULL DEFAULT 1,
    allow_apply_skill INTEGER NOT NULL DEFAULT 0,
    frozen INTEGER NOT NULL DEFAULT 0,
    scope_generation INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, workspace_scope)
  );

  CREATE TABLE IF NOT EXISTS lesson_candidates (
    candidate_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    workspace_scope TEXT NOT NULL,
    pattern_key TEXT NOT NULL,
    contract_version TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    verified INTEGER NOT NULL DEFAULT 0,
    verification_label TEXT NOT NULL DEFAULT 'unverified',
    symptom TEXT NOT NULL,
    precondition TEXT NOT NULL,
    action TEXT NOT NULL,
    expected_result TEXT NOT NULL,
    counterexample TEXT NOT NULL,
    receipt_id TEXT,
    source TEXT NOT NULL,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_used_at INTEGER,
    superseded_by_id TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_lesson_candidates_scope
    ON lesson_candidates (owner_id, workspace_scope, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_lesson_candidates_dedup
    ON lesson_candidates (owner_id, workspace_scope, pattern_key, contract_version, status);

  CREATE VIRTUAL TABLE IF NOT EXISTS lesson_candidates_fts USING fts5(
    candidate_id UNINDEXED,
    symptom,
    precondition,
    action,
    expected_result,
    counterexample,
    tokenize='unicode61'
  );

  CREATE TABLE IF NOT EXISTS lesson_candidate_jobs (
    job_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    workspace_scope TEXT NOT NULL,
    pattern_key TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    enqueued_generation INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at INTEGER NOT NULL,
    processed_at INTEGER,
    error_reason TEXT
  );

  CREATE TABLE IF NOT EXISTS lesson_candidate_tombstones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id TEXT NOT NULL,
    workspace_scope TEXT NOT NULL,
    candidate_id_hash TEXT NOT NULL,
    pattern_hash TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    scope_generation INTEGER NOT NULL,
    deleted_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_lesson_tombstones_lookup
    ON lesson_candidate_tombstones (owner_id, workspace_scope, pattern_hash, content_hash);
`;

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function normalizePatternKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "general-pattern";
}

export function ensureLessonSchema(baseDataDir?: string): SqliteDatabaseLike | null {
  const db = openMemoryIndexDb(baseDataDir);
  if (!db) return null;
  db.exec(LESSON_SCHEMA_SQL);
  return db;
}

export function syncLessonFtsRow(db: SqliteDatabaseLike, rec: LessonCandidateRecord | null, candidateId: string): void {
  db.prepare("DELETE FROM lesson_candidates_fts WHERE candidate_id = ?").run(candidateId);
  if (rec && rec.status === "active") {
    db.prepare(
      `INSERT INTO lesson_candidates_fts (candidate_id, symptom, precondition, action, expected_result, counterexample)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(rec.candidateId, rec.symptom, rec.precondition, rec.action, rec.expectedResult, rec.counterexample);
  }
}

export function mapLessonCandidateRow(row: Record<string, unknown>): LessonCandidateRecord {
  return {
    candidateId: String(row.candidate_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceScope: String(row.workspace_scope ?? ""),
    patternKey: String(row.pattern_key ?? ""),
    contractVersion: String(row.contract_version ?? "v1"),
    status: String(row.status ?? "active") as LessonCandidateStatus,
    verified: Number(row.verified ?? 0) === 1,
    verificationLabel: String(row.verification_label ?? "unverified") as LessonCandidateRecord["verificationLabel"],
    symptom: String(row.symptom ?? ""),
    precondition: String(row.precondition ?? ""),
    action: String(row.action ?? ""),
    expectedResult: String(row.expected_result ?? ""),
    counterexample: String(row.counterexample ?? ""),
    receiptId: row.receipt_id == null ? null : String(row.receipt_id),
    source: String(row.source ?? "turn_failure_fix") as LessonSourceKind,
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
    lastUsedAt: row.last_used_at == null ? null : Number(row.last_used_at),
    supersededById: row.superseded_by_id == null ? null : String(row.superseded_by_id),
  };
}

export function getLearningPolicy(params: {
  ownerId: string;
  workspaceScope: string;
  baseDataDir?: string;
}): LearningPolicy {
  const ownerId = params.ownerId.trim();
  const workspaceScope = params.workspaceScope.trim();
  const db = ensureLessonSchema(params.baseDataDir);
  if (!db) {
    return {
      ownerId,
      workspaceScope,
      autoMemoryEnabled: true,
      allowWrite: true,
      allowRecall: true,
      allowApplySkill: false,
      frozen: false,
      scopeGeneration: 1,
      updatedAt: 0,
    };
  }
  const row = db
    .prepare("SELECT * FROM lesson_learning_settings WHERE owner_id = ? AND workspace_scope = ?")
    .get(ownerId, workspaceScope);
  if (!row) {
    return {
      ownerId,
      workspaceScope,
      autoMemoryEnabled: true,
      allowWrite: true,
      allowRecall: true,
      allowApplySkill: false,
      frozen: false,
      scopeGeneration: 1,
      updatedAt: 0,
    };
  }
  return {
    ownerId,
    workspaceScope,
    autoMemoryEnabled: Number(row.auto_memory_enabled ?? 1) === 1,
    allowWrite: Number(row.allow_write ?? 1) === 1,
    allowRecall: Number(row.allow_recall ?? 1) === 1,
    allowApplySkill: Number(row.allow_apply_skill ?? 0) === 1,
    frozen: Number(row.frozen ?? 0) === 1,
    scopeGeneration: Number(row.scope_generation ?? 1),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function setLearningPolicy(params: {
  ownerId: string;
  workspaceScope: string;
  autoMemoryEnabled?: boolean;
  allowWrite?: boolean;
  allowRecall?: boolean;
  allowApplySkill?: boolean;
  frozen?: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): LearningPolicy {
  const db = ensureLessonSchema(params.baseDataDir);
  const current = getLearningPolicy(params);
  const now = params.nowMs ?? Date.now();
  const next: LearningPolicy = {
    ownerId: current.ownerId,
    workspaceScope: current.workspaceScope,
    autoMemoryEnabled: params.autoMemoryEnabled ?? current.autoMemoryEnabled,
    allowWrite: params.allowWrite ?? current.allowWrite,
    allowRecall: params.allowRecall ?? current.allowRecall,
    allowApplySkill: params.allowApplySkill ?? current.allowApplySkill,
    frozen: params.frozen ?? current.frozen,
    scopeGeneration: current.scopeGeneration,
    updatedAt: now,
  };
  if (db) {
    db.prepare(
      `INSERT INTO lesson_learning_settings
        (owner_id, workspace_scope, auto_memory_enabled, allow_write, allow_recall, allow_apply_skill, frozen, scope_generation, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(owner_id, workspace_scope) DO UPDATE SET
        auto_memory_enabled = excluded.auto_memory_enabled,
        allow_write = excluded.allow_write,
        allow_recall = excluded.allow_recall,
        allow_apply_skill = excluded.allow_apply_skill,
        frozen = excluded.frozen,
        updated_at = excluded.updated_at`
    ).run(
      next.ownerId,
      next.workspaceScope,
      next.autoMemoryEnabled ? 1 : 0,
      next.allowWrite ? 1 : 0,
      next.allowRecall ? 1 : 0,
      next.allowApplySkill ? 1 : 0,
      next.frozen ? 1 : 0,
      next.scopeGeneration,
      now
    );
  }
  return next;
}

export function bumpLearningScopeGeneration(
  db: SqliteDatabaseLike,
  ownerId: string,
  workspaceScope: string,
  now: number,
  baseDataDir?: string
): number {
  const cur = getLearningPolicy({ ownerId, workspaceScope, baseDataDir });
  const nextGen = cur.scopeGeneration + 1;
  db.prepare(
    `INSERT INTO lesson_learning_settings
      (owner_id, workspace_scope, auto_memory_enabled, allow_write, allow_recall, allow_apply_skill, frozen, scope_generation, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner_id, workspace_scope) DO UPDATE SET
      scope_generation = excluded.scope_generation,
      updated_at = excluded.updated_at`
  ).run(
    cur.ownerId,
    cur.workspaceScope,
    cur.autoMemoryEnabled ? 1 : 0,
    cur.allowWrite ? 1 : 0,
    cur.allowRecall ? 1 : 0,
    cur.allowApplySkill ? 1 : 0,
    cur.frozen ? 1 : 0,
    nextGen,
    now
  );
  return nextGen;
}

export function validateLessonCandidateSafety(fields: string[]): { ok: true; sanitized: string[] } | { ok: false; reason: string } {
  const combined = fields.join("\n");
  if (CREDENTIAL_LEAK_RE.test(combined) || redactSecrets(combined) !== combined) {
    return { ok: false, reason: "Sensitive credentials or secrets detected in lesson input." };
  }
  if (PRIVILEGE_OR_INJECTION_RE.test(combined)) {
    return { ok: false, reason: "Untrusted privilege-escalation or instruction-injection text rejected." };
  }
  const safety = scanMemorySafety(combined);
  if (!safety.safe) {
    return { ok: false, reason: safety.reason || "Unsafe memory/lesson content rejected." };
  }
  return {
    ok: true,
    sanitized: fields.map((f) => redactSecrets(f).replace(/\s+/g, " ").trim()),
  };
}
