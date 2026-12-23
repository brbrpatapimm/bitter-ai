import "server-only";

import crypto from "node:crypto";
import { buildFtsQuery } from "@/lib/memory/db";
import {
  bumpLearningScopeGeneration,
  ensureLessonSchema,
  getLearningPolicy,
  mapLessonCandidateRow,
  normalizePatternKey,
  setLearningPolicy,
  sha256Hex,
  syncLessonFtsRow,
  validateLessonCandidateSafety,
  type LearningPolicy,
  type LessonCandidateJobRecord,
  type LessonCandidateRecord,
  type LessonSourceKind,
} from "@/lib/learning/lesson-candidates-store";

export {
  getLearningPolicy,
  setLearningPolicy,
  type LearningPolicy,
  type LessonCandidateJobRecord,
  type LessonCandidateRecord,
  type LessonSourceKind,
};

export interface VerifiedFailureFixEvidence {
  reproductionCommand: string;
  failureSummary: string;
  changeSummary: string;
  receiptId: string;
  receiptWorkspaceScope: string;
  verificationPassed: boolean;
}

export interface LessonCandidateInput {
  ownerId: string;
  workspaceScope: string;
  patternKey?: string;
  contractVersion?: string;
  symptom: string;
  precondition: string;
  action: string;
  expectedResult: string;
  counterexample: string;
  source: LessonSourceKind;
  evidence?: VerifiedFailureFixEvidence | null;
  ttlMs?: number | null;
  autoMemoryEnabledOverride?: boolean;
  nowMs?: number;
  baseDataDir?: string;
}

export interface LessonCommitResult {
  ok: boolean;
  action: "created" | "deduped" | "rejected" | "blocked_policy" | "blocked_tombstone";
  candidate?: LessonCandidateRecord;
  reason?: string;
}

export interface LessonRecallItem {
  candidate: LessonCandidateRecord;
  whatLearned: string;
  whenUsed: number | null;
  recallReason: string;
  deleteHandle: string;
}

const DEFAULT_LESSON_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function computeContentHash(symptom: string, action: string, expectedResult: string): string {
  return sha256Hex(`${symptom}|${action}|${expectedResult}`.toLowerCase().replace(/\s+/g, " ").trim());
}

function isTombstoned(
  db: NonNullable<ReturnType<typeof ensureLessonSchema>>,
  ownerId: string,
  workspaceScope: string,
  patternKey: string,
  contentHash: string
): boolean {
  const row = db
    .prepare(
      `SELECT id FROM lesson_candidate_tombstones
       WHERE owner_id = ? AND workspace_scope = ? AND (pattern_hash = ? OR content_hash = ?)
       LIMIT 1`
    )
    .get(ownerId, workspaceScope, sha256Hex(patternKey), contentHash);
  return Boolean(row);
}

function isWriteAllowed(policy: LearningPolicy, source: LessonSourceKind, override?: boolean): { ok: boolean; reason?: string } {
  if (source === "manual_note" || source === "user_correction") return { ok: true };
  if (override === false || !policy.autoMemoryEnabled) {
    return { ok: false, reason: "Auto-memory is disabled for this workspace." };
  }
  if (!policy.allowWrite) {
    return { ok: false, reason: "Automatic lesson write permission is disabled." };
  }
  if (policy.frozen) {
    return { ok: false, reason: "Lesson extraction is frozen by rollback policy." };
  }
  return { ok: true };
}

function validateEvidenceForSource(
  source: LessonSourceKind,
  workspaceScope: string,
  evidence?: VerifiedFailureFixEvidence | null
): { ok: true; verified: boolean; label: LessonCandidateRecord["verificationLabel"]; receiptId: string | null } | { ok: false; reason: string } {
  if (source === "user_correction") {
    return { ok: true, verified: true, label: "user_correction", receiptId: evidence?.receiptId ?? null };
  }
  if (!evidence) {
    if (source === "manual_note") {
      return { ok: true, verified: false, label: "unverified", receiptId: null };
    }
    return { ok: false, reason: "Confirmed failure reproduction and verified fix receipt are required." };
  }
  if (
    !evidence.verificationPassed ||
    !evidence.receiptId.trim() ||
    !evidence.reproductionCommand.trim() ||
    !evidence.failureSummary.trim() ||
    !evidence.changeSummary.trim()
  ) {
    return { ok: false, reason: "Incomplete failure->fix verification evidence." };
  }
  if (evidence.receiptWorkspaceScope.trim() !== workspaceScope.trim()) {
    return { ok: false, reason: "Receipt workspace scope does not match target workspace." };
  }
  return { ok: true, verified: true, label: "verified_receipt", receiptId: evidence.receiptId.trim() };
}

export function recordConfirmedLessonCandidate(
  input: LessonCandidateInput,
  options?: { expectedScopeGeneration?: number; skipTombstoneCheck?: boolean }
): LessonCommitResult {
  const ownerId = input.ownerId.trim();
  const workspaceScope = input.workspaceScope.trim();
  if (!ownerId || !workspaceScope) {
    return { ok: false, action: "rejected", reason: "ownerId and workspaceScope are required." };
  }
  const db = ensureLessonSchema(input.baseDataDir);
  if (!db) return { ok: false, action: "rejected", reason: "SQLite store unavailable." };

  const policy = getLearningPolicy({ ownerId, workspaceScope, baseDataDir: input.baseDataDir });
  const writeGate = isWriteAllowed(policy, input.source, input.autoMemoryEnabledOverride);
  if (!writeGate.ok) return { ok: false, action: "blocked_policy", reason: writeGate.reason };

  if (
    typeof options?.expectedScopeGeneration === "number" &&
    options.expectedScopeGeneration < policy.scopeGeneration
  ) {
    return { ok: false, action: "blocked_tombstone", reason: "Stale scope generation after deletion or wipe." };
  }

  const evidenceCheck = validateEvidenceForSource(input.source, workspaceScope, input.evidence);
  if (!evidenceCheck.ok) return { ok: false, action: "rejected", reason: evidenceCheck.reason };

  const rawFields = [
    input.symptom,
    input.precondition,
    input.action,
    input.expectedResult,
    input.counterexample,
    input.evidence?.failureSummary ?? "",
    input.evidence?.changeSummary ?? "",
  ];
  const safety = validateLessonCandidateSafety(rawFields);
  if (!safety.ok) return { ok: false, action: "rejected", reason: safety.reason };

  const [symptom, precondition, action, expectedResult, counterexample] = safety.sanitized;
  if (!symptom || !action || !expectedResult) {
    return { ok: false, action: "rejected", reason: "symptom, action, and expectedResult are required." };
  }

  const patternKey = normalizePatternKey(input.patternKey || `${symptom} ${action}`);
  const contractVersion = (input.contractVersion || "v1").trim().slice(0, 32);
  const contentHash = computeContentHash(symptom, action, expectedResult);

  if (
    !options?.skipTombstoneCheck &&
    input.source !== "user_correction" &&
    isTombstoned(db, ownerId, workspaceScope, patternKey, contentHash)
  ) {
    return { ok: false, action: "blocked_tombstone", reason: "Candidate matches deleted lesson tombstone." };
  }

  const now = input.nowMs ?? Date.now();
  const expiresAt = input.ttlMs === null ? null : now + (input.ttlMs ?? DEFAULT_LESSON_TTL_MS);

  const existingRow = db
    .prepare(
      `SELECT * FROM lesson_candidates
       WHERE owner_id = ? AND workspace_scope = ? AND pattern_key = ? AND contract_version = ? AND status = 'active'
       LIMIT 1`
    )
    .get(ownerId, workspaceScope, patternKey, contractVersion);

  if (existingRow) {
    const existing = mapLessonCandidateRow(existingRow);
    // User corrections beat automatic candidates on the same pattern
    if (existing.source === "user_correction" && input.source !== "user_correction") {
      return { ok: false, action: "rejected", reason: "Existing user correction takes precedence." };
    }
    db.prepare(
      `UPDATE lesson_candidates
       SET symptom = ?, precondition = ?, action = ?, expected_result = ?, counterexample = ?,
           receipt_id = COALESCE(?, receipt_id), verified = ?, verification_label = ?,
           expires_at = ?, updated_at = ?
       WHERE candidate_id = ?`
    ).run(
      symptom,
      precondition,
      action,
      expectedResult,
      counterexample,
      evidenceCheck.receiptId,
      evidenceCheck.verified ? 1 : 0,
      evidenceCheck.label,
      expiresAt,
      now,
      existing.candidateId
    );
    const updated = mapLessonCandidateRow(
      db.prepare("SELECT * FROM lesson_candidates WHERE candidate_id = ?").get(existing.candidateId)!
    );
    syncLessonFtsRow(db, updated, updated.candidateId);
    return { ok: true, action: "deduped", candidate: updated };
  }

  const candidateId = `lesson_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    `INSERT INTO lesson_candidates
      (candidate_id, owner_id, workspace_scope, pattern_key, contract_version, status, verified, verification_label,
       symptom, precondition, action, expected_result, counterexample, receipt_id, source, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    candidateId,
    ownerId,
    workspaceScope,
    patternKey,
    contractVersion,
    evidenceCheck.verified ? 1 : 0,
    evidenceCheck.label,
    symptom,
    precondition,
    action,
    expectedResult,
    counterexample,
    evidenceCheck.receiptId,
    input.source,
    expiresAt,
    now,
    now
  );
  const created = mapLessonCandidateRow(
    db.prepare("SELECT * FROM lesson_candidates WHERE candidate_id = ?").get(candidateId)!
  );
  syncLessonFtsRow(db, created, created.candidateId);
  return { ok: true, action: "created", candidate: created };
}

export function enqueueLessonCandidateJob(
  input: LessonCandidateInput
): { ok: true; job: LessonCandidateJobRecord } | { ok: false; reason: string } {
  const ownerId = input.ownerId.trim();
  const workspaceScope = input.workspaceScope.trim();
  const db = ensureLessonSchema(input.baseDataDir);
  if (!db) return { ok: false, reason: "SQLite store unavailable." };
  const policy = getLearningPolicy({ ownerId, workspaceScope, baseDataDir: input.baseDataDir });
  const gate = isWriteAllowed(policy, input.source, input.autoMemoryEnabledOverride);
  if (!gate.ok) return { ok: false, reason: gate.reason || "Write blocked by policy." };

  const patternKey = normalizePatternKey(input.patternKey || `${input.symptom} ${input.action}`);
  const now = input.nowMs ?? Date.now();
  const jobId = `ljob_${crypto.randomBytes(6).toString("hex")}`;
  const { baseDataDir: _unused, ...serializable } = input;
  void _unused;
  db.prepare(
    `INSERT INTO lesson_candidate_jobs
      (job_id, owner_id, workspace_scope, pattern_key, payload_json, enqueued_generation, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)`
  ).run(jobId, ownerId, workspaceScope, patternKey, JSON.stringify(serializable), policy.scopeGeneration, now);

  return {
    ok: true,
    job: {
      jobId,
      ownerId,
      workspaceScope,
      patternKey,
      enqueuedGeneration: policy.scopeGeneration,
      status: "queued",
      createdAt: now,
      processedAt: null,
      errorReason: null,
    },
  };
}

export function processPendingLessonJobs(params: {
  ownerId: string;
  workspaceScope: string;
  nowMs?: number;
  baseDataDir?: string;
}): { processed: number; committed: number; dropped: number; results: LessonCommitResult[] } {
  const db = ensureLessonSchema(params.baseDataDir);
  if (!db) return { processed: 0, committed: 0, dropped: 0, results: [] };
  const now = params.nowMs ?? Date.now();
  const rows = db
    .prepare(
      `SELECT * FROM lesson_candidate_jobs
       WHERE owner_id = ? AND workspace_scope = ? AND status = 'queued'
       ORDER BY created_at ASC`
    )
    .all(params.ownerId.trim(), params.workspaceScope.trim());

  let committed = 0;
  let dropped = 0;
  const results: LessonCommitResult[] = [];
  for (const row of rows) {
    const jobId = String(row.job_id);
    const enqueuedGen = Number(row.enqueued_generation ?? 1);
    const payload = JSON.parse(String(row.payload_json)) as LessonCandidateInput;
    const res = recordConfirmedLessonCandidate(
      { ...payload, nowMs: now, baseDataDir: params.baseDataDir },
      { expectedScopeGeneration: enqueuedGen }
    );
    results.push(res);
    const nextStatus = res.ok
      ? "committed"
      : res.action === "blocked_policy"
        ? "dropped_policy"
        : res.action === "blocked_tombstone"
          ? "dropped_tombstone"
          : "rejected_unsafe";
    if (res.ok) committed += 1;
    else dropped += 1;
    db.prepare(
      "UPDATE lesson_candidate_jobs SET status = ?, processed_at = ?, error_reason = ? WHERE job_id = ?"
    ).run(nextStatus, now, res.reason ?? null, jobId);
  }
  return { processed: rows.length, committed, dropped, results };
}

export function applyUserCorrectionToLessons(params: {
  ownerId: string;
  workspaceScope: string;
  patternKey: string;
  contractVersion?: string;
  symptom: string;
  precondition: string;
  action: string;
  expectedResult: string;
  counterexample: string;
  nowMs?: number;
  baseDataDir?: string;
}): LessonCommitResult {
  const db = ensureLessonSchema(params.baseDataDir);
  if (!db) return { ok: false, action: "rejected", reason: "SQLite store unavailable." };
  const ownerId = params.ownerId.trim();
  const workspaceScope = params.workspaceScope.trim();
  const patternKey = normalizePatternKey(params.patternKey);
  const now = params.nowMs ?? Date.now();

  const oldRows = db
    .prepare(
      `SELECT candidate_id FROM lesson_candidates
       WHERE owner_id = ? AND workspace_scope = ? AND pattern_key = ? AND status = 'active'`
    )
    .all(ownerId, workspaceScope, patternKey);

  const created = recordConfirmedLessonCandidate(
    {
      ownerId,
      workspaceScope,
      patternKey,
      contractVersion: params.contractVersion,
      symptom: params.symptom,
      precondition: params.precondition,
      action: params.action,
      expectedResult: params.expectedResult,
      counterexample: params.counterexample,
      source: "user_correction",
      nowMs: now,
      baseDataDir: params.baseDataDir,
    },
    { skipTombstoneCheck: true }
  );
  if (!created.ok || !created.candidate) return created;

  for (const r of oldRows) {
    const oldId = String(r.candidate_id);
    if (oldId === created.candidate.candidateId) continue;
    db.prepare(
      "UPDATE lesson_candidates SET status = 'superseded', superseded_by_id = ?, updated_at = ? WHERE candidate_id = ?"
    ).run(created.candidate.candidateId, now, oldId);
    syncLessonFtsRow(db, null, oldId);
  }
  return created;
}

export function deleteLessonCandidate(params: {
  ownerId: string;
  workspaceScope: string;
  candidateId: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; deleted: boolean; scopeGeneration: number } {
  const db = ensureLessonSchema(params.baseDataDir);
  if (!db) return { ok: false, deleted: false, scopeGeneration: 1 };
  const ownerId = params.ownerId.trim();
  const workspaceScope = params.workspaceScope.trim();
  const now = params.nowMs ?? Date.now();

  const row = db
    .prepare(
      "SELECT * FROM lesson_candidates WHERE candidate_id = ? AND owner_id = ? AND workspace_scope = ?"
    )
    .get(params.candidateId, ownerId, workspaceScope);

  const nextGen = bumpLearningScopeGeneration(db, ownerId, workspaceScope, now, params.baseDataDir);
  if (!row) {
    return { ok: true, deleted: false, scopeGeneration: nextGen };
  }
  const rec = mapLessonCandidateRow(row);
  const contentHash = computeContentHash(rec.symptom, rec.action, rec.expectedResult);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO lesson_candidate_tombstones
        (owner_id, workspace_scope, candidate_id_hash, pattern_hash, content_hash, scope_generation, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ownerId,
      workspaceScope,
      sha256Hex(rec.candidateId),
      sha256Hex(rec.patternKey),
      contentHash,
      nextGen,
      now
    );
    db.prepare("DELETE FROM lesson_candidates WHERE candidate_id = ?").run(rec.candidateId);
    syncLessonFtsRow(db, null, rec.candidateId);
    db.prepare(
      `UPDATE lesson_candidate_jobs
       SET status = 'dropped_tombstone', processed_at = ?, error_reason = 'Cancelled by user deletion'
       WHERE owner_id = ? AND workspace_scope = ? AND pattern_key = ? AND status = 'queued'`
    ).run(now, ownerId, workspaceScope, rec.patternKey);
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
  return { ok: true, deleted: true, scopeGeneration: nextGen };
}

export function recallLessonCandidates(params: {
  ownerId: string;
  workspaceScope: string;
  query?: string;
  includeUnverified?: boolean;
  limit?: number;
  nowMs?: number;
  baseDataDir?: string;
}): LessonRecallItem[] {
  const db = ensureLessonSchema(params.baseDataDir);
  if (!db) return [];
  const ownerId = params.ownerId.trim();
  const workspaceScope = params.workspaceScope.trim();
  const policy = getLearningPolicy({ ownerId, workspaceScope, baseDataDir: params.baseDataDir });
  if (!policy.allowRecall || policy.frozen) return [];

  const now = params.nowMs ?? Date.now();
  const limit = Math.max(1, Math.min(20, params.limit ?? 10));
  const ftsQuery = params.query ? buildFtsQuery(params.query) : "";
  const verifiedClause = params.includeUnverified ? "" : "AND lc.verified = 1";

  const rows = ftsQuery
    ? db
        .prepare(
          `SELECT lc.* FROM lesson_candidates lc
           JOIN lesson_candidates_fts fts ON fts.candidate_id = lc.candidate_id
           WHERE lc.owner_id = ? AND lc.workspace_scope = ? AND lc.status = 'active'
             AND (lc.expires_at IS NULL OR lc.expires_at > ?)
             ${verifiedClause}
             AND lesson_candidates_fts MATCH ?
           ORDER BY (CASE WHEN lc.source = 'user_correction' THEN 0 ELSE 1 END), lc.updated_at DESC
           LIMIT ?`
        )
        .all(ownerId, workspaceScope, now, ftsQuery, limit)
    : db
        .prepare(
          `SELECT lc.* FROM lesson_candidates lc
           WHERE lc.owner_id = ? AND lc.workspace_scope = ? AND lc.status = 'active'
             AND (lc.expires_at IS NULL OR lc.expires_at > ?)
             ${verifiedClause}
           ORDER BY (CASE WHEN lc.source = 'user_correction' THEN 0 ELSE 1 END), lc.updated_at DESC
           LIMIT ?`
        )
        .all(ownerId, workspaceScope, now, limit);

  return rows.map((row) => {
    const rec = mapLessonCandidateRow(row);
    db.prepare("UPDATE lesson_candidates SET last_used_at = ? WHERE candidate_id = ?").run(now, rec.candidateId);
    rec.lastUsedAt = now;
    return {
      candidate: rec,
      whatLearned: `${rec.symptom} -> ${rec.action}`,
      whenUsed: rec.lastUsedAt,
      recallReason: rec.receiptId
        ? `Matched ${rec.workspaceScope} lesson backed by receipt ${rec.receiptId}`
        : `Matched ${rec.workspaceScope} ${rec.verificationLabel} note`,
      deleteHandle: rec.candidateId,
    };
  });
}

export function exportLessonCandidates(params: {
  ownerId: string;
  workspaceScope: string;
  nowMs?: number;
  baseDataDir?: string;
}): LessonCandidateRecord[] {
  const db = ensureLessonSchema(params.baseDataDir);
  if (!db) return [];
  const now = params.nowMs ?? Date.now();
  return db
    .prepare(
      `SELECT * FROM lesson_candidates
       WHERE owner_id = ? AND workspace_scope = ? AND status = 'active'
         AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY updated_at DESC`
    )
    .all(params.ownerId.trim(), params.workspaceScope.trim(), now)
    .map(mapLessonCandidateRow);
}

export function freezeLessonLearning(params: {
  ownerId: string;
  workspaceScope: string;
  frozen: boolean;
  nowMs?: number;
  baseDataDir?: string;
}): LearningPolicy {
  return setLearningPolicy(params);
}

export function wipeLessonCandidatesForScope(params: {
  ownerId: string;
  workspaceScope: string;
  nowMs?: number;
  baseDataDir?: string;
}): { deletedCount: number; scopeGeneration: number } {
  const db = ensureLessonSchema(params.baseDataDir);
  if (!db) return { deletedCount: 0, scopeGeneration: 0 };
  const ownerId = params.ownerId.trim();
  const workspaceScope = params.workspaceScope.trim();
  const now = params.nowMs ?? Date.now();
  const rows = db
    .prepare("SELECT candidate_id FROM lesson_candidates WHERE owner_id = ? AND workspace_scope = ?")
    .all(ownerId, workspaceScope);
  let deletedCount = 0;
  let scopeGeneration = bumpLearningScopeGeneration(db, ownerId, workspaceScope, now, params.baseDataDir);
  for (const r of rows) {
    const res = deleteLessonCandidate({
      ownerId,
      workspaceScope,
      candidateId: String(r.candidate_id),
      nowMs: now,
      baseDataDir: params.baseDataDir,
    });
    if (res.deleted) deletedCount += 1;
    scopeGeneration = res.scopeGeneration;
  }
  db.prepare(
    `UPDATE lesson_candidate_jobs
     SET status = 'dropped_tombstone', processed_at = ?, error_reason = 'Cancelled by workspace wipe'
     WHERE owner_id = ? AND workspace_scope = ? AND status = 'queued'`
  ).run(now, ownerId, workspaceScope);
  return { deletedCount, scopeGeneration };
}
