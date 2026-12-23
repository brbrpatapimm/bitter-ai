import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";

export type TeamExecutionStage =
  | "queued"
  | "running"
  | "partial"
  | "completed"
  | "failed"
  | "cancelled";

export type TeamVerificationStatus =
  | "pending"
  | "passed"
  | "failed"
  | "skipped"
  | "unavailable";

export type TeamApplyStatus =
  | "not_ready"
  | "awaiting_approval"
  | "held_missing_evidence"
  | "applied"
  | "rejected";

export interface TeamChildOutcome {
  childId: string;
  agentId: string;
  role: string;
  attempt: number;
  status: "running" | "succeeded" | "failed" | "cancelled";
  summary: string;
  unappliedChanges: string[];
  updatedAt: number;
}

export type TeamDecisionStatus =
  | "untested"
  | "cancelled"
  | "failed"
  | "stale"
  | "blocked"
  | "verified";

export interface TeamBoardItem {
  taskId: string;
  ownerId: string;
  workspaceKey: string;
  title: string;
  assigneeAgentId: string;
  revision: number;
  latestAttempt: number;
  executionStage: TeamExecutionStage;
  verificationStatus: TeamVerificationStatus;
  applyStatus: TeamApplyStatus;
  threadId: string | null;
  pendingDecisionId: string | null;
  patchFingerprint: string | null;
  decisionStatus: TeamDecisionStatus;
  decisionReasons: string[];
  childOutcomes: TeamChildOutcome[];
  updatedAt: number;
}

export interface TeamArtifactRecord {
  artifactId: string;
  taskId: string;
  ownerId: string;
  workspaceKey: string;
  revision: number;
  kind: "diff" | "test" | "report";
  baselineSha: string | null;
  targetSha: string | null;
  locatorPath: string | null;
  expectedSha256: string | null;
  command: string | null;
  exitCode: number | null;
  passedCount: number | null;
  failedCount: number | null;
  skippedCount: number | null;
  skippedReason: string | null;
  durationMs: number | null;
  redactedPreview: string;
  createdAt: number;
}

export interface TeamBoardEvent {
  eventSeq: number;
  ownerId: string;
  workspaceKey: string;
  taskId: string;
  revision: number;
  attempt: number;
  eventKind: string;
  payload: Record<string, unknown>;
  createdAt: number;
}

function ensureTeamBoardSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_board_items (
      task_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      title TEXT NOT NULL,
      assignee_agent_id TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      latest_attempt INTEGER NOT NULL DEFAULT 1,
      execution_stage TEXT NOT NULL DEFAULT 'queued',
      verification_status TEXT NOT NULL DEFAULT 'pending',
      apply_status TEXT NOT NULL DEFAULT 'not_ready',
      thread_id TEXT,
      pending_decision_id TEXT,
      patch_fingerprint TEXT,
      decision_status TEXT NOT NULL DEFAULT 'untested',
      decision_reasons_json TEXT NOT NULL DEFAULT '[]',
      child_outcomes_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, task_id)
    );
    CREATE INDEX IF NOT EXISTS idx_team_board_scope
      ON team_board_items(owner_id, workspace_key, updated_at DESC);

    CREATE TABLE IF NOT EXISTS team_board_artifacts (
      artifact_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      revision INTEGER NOT NULL,
      kind TEXT NOT NULL,
      baseline_sha TEXT,
      target_sha TEXT,
      locator_path TEXT,
      expected_sha256 TEXT,
      command TEXT,
      exit_code INTEGER,
      passed_count INTEGER,
      failed_count INTEGER,
      skipped_count INTEGER,
      skipped_reason TEXT,
      duration_ms INTEGER,
      redacted_preview TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_team_artifacts_task
      ON team_board_artifacts(task_id, owner_id, workspace_key, revision DESC);

    CREATE TABLE IF NOT EXISTS team_board_events (
      event_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      task_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      attempt INTEGER NOT NULL,
      event_kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_team_events_scope
      ON team_board_events(owner_id, workspace_key, event_seq ASC);
  `);
  const boardDef = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'team_board_items'")
    .get();
  if (boardDef && String(boardDef.sql ?? "").includes("task_id TEXT PRIMARY KEY")) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE team_board_items RENAME TO team_board_items_v1;
      CREATE TABLE team_board_items (
        task_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        title TEXT NOT NULL,
        assignee_agent_id TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        latest_attempt INTEGER NOT NULL DEFAULT 1,
        execution_stage TEXT NOT NULL DEFAULT 'queued',
        verification_status TEXT NOT NULL DEFAULT 'pending',
        apply_status TEXT NOT NULL DEFAULT 'not_ready',
        thread_id TEXT,
        pending_decision_id TEXT,
        child_outcomes_json TEXT NOT NULL DEFAULT '[]',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, workspace_key, task_id)
      );
      INSERT INTO team_board_items SELECT * FROM team_board_items_v1;
      DROP TABLE team_board_items_v1;
      COMMIT;
    `);
  }
  const cols = (
    db.prepare("PRAGMA table_info(team_board_items)").all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!cols.includes("patch_fingerprint")) {
    db.exec("ALTER TABLE team_board_items ADD COLUMN patch_fingerprint TEXT");
  }
  if (!cols.includes("decision_status")) {
    db.exec("ALTER TABLE team_board_items ADD COLUMN decision_status TEXT NOT NULL DEFAULT 'untested'");
  }
  if (!cols.includes("decision_reasons_json")) {
    db.exec("ALTER TABLE team_board_items ADD COLUMN decision_reasons_json TEXT NOT NULL DEFAULT '[]'");
  }
  return db;
}

function mapItem(row: Record<string, unknown>): TeamBoardItem {
  return {
    taskId: String(row.task_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    title: String(row.title ?? ""),
    assigneeAgentId: String(row.assignee_agent_id ?? ""),
    revision: Number(row.revision ?? 1),
    latestAttempt: Number(row.latest_attempt ?? 1),
    executionStage: String(row.execution_stage ?? "queued") as TeamExecutionStage,
    verificationStatus: String(row.verification_status ?? "pending") as TeamVerificationStatus,
    applyStatus: String(row.apply_status ?? "not_ready") as TeamApplyStatus,
    threadId: row.thread_id ? String(row.thread_id) : null,
    pendingDecisionId: row.pending_decision_id ? String(row.pending_decision_id) : null,
    patchFingerprint: row.patch_fingerprint ? String(row.patch_fingerprint) : null,
    decisionStatus: (String(row.decision_status ?? "untested") || "untested") as TeamDecisionStatus,
    decisionReasons: JSON.parse(String(row.decision_reasons_json ?? "[]")) as string[],
    childOutcomes: JSON.parse(String(row.child_outcomes_json ?? "[]")) as TeamChildOutcome[],
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function mapArtifact(row: Record<string, unknown>): TeamArtifactRecord {
  return {
    artifactId: String(row.artifact_id ?? ""),
    taskId: String(row.task_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    revision: Number(row.revision ?? 1),
    kind: String(row.kind ?? "report") as TeamArtifactRecord["kind"],
    baselineSha: row.baseline_sha ? String(row.baseline_sha) : null,
    targetSha: row.target_sha ? String(row.target_sha) : null,
    locatorPath: row.locator_path ? String(row.locator_path) : null,
    expectedSha256: row.expected_sha256 ? String(row.expected_sha256) : null,
    command: row.command ? String(row.command) : null,
    exitCode: row.exit_code !== null && row.exit_code !== undefined ? Number(row.exit_code) : null,
    passedCount:
      row.passed_count !== null && row.passed_count !== undefined ? Number(row.passed_count) : null,
    failedCount:
      row.failed_count !== null && row.failed_count !== undefined ? Number(row.failed_count) : null,
    skippedCount:
      row.skipped_count !== null && row.skipped_count !== undefined
        ? Number(row.skipped_count)
        : null,
    skippedReason: row.skipped_reason ? String(row.skipped_reason) : null,
    durationMs:
      row.duration_ms !== null && row.duration_ms !== undefined ? Number(row.duration_ms) : null,
    redactedPreview: String(row.redacted_preview ?? ""),
    createdAt: Number(row.created_at ?? 0),
  };
}

function appendBoardEvent(
  db: ReturnType<typeof ensureTeamBoardSchema>,
  params: {
    ownerId: string;
    workspaceKey: string;
    taskId: string;
    revision: number;
    attempt: number;
    eventKind: string;
    payload: Record<string, unknown>;
    nowMs: number;
  }
): number {
  const res = db
    .prepare(
      `INSERT INTO team_board_events
       (owner_id, workspace_key, task_id, revision, attempt, event_kind, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.ownerId,
      params.workspaceKey,
      params.taskId,
      params.revision,
      params.attempt,
      params.eventKind,
      JSON.stringify(params.payload),
      params.nowMs
    );
  return Number(res.lastInsertRowid ?? 0);
}

export function upsertTeamBoardItem(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  title: string;
  assigneeAgentId: string;
  threadId?: string | null;
  nowMs?: number;
  baseDataDir?: string;
}): { item: TeamBoardItem; eventSeq: number } {
  const db = ensureTeamBoardSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();

  db.exec("BEGIN IMMEDIATE");
  let eventSeq = 0;
  try {
    db.prepare(
      `INSERT INTO team_board_items
       (task_id, owner_id, workspace_key, title, assignee_agent_id, revision, latest_attempt, execution_stage, verification_status, apply_status, thread_id, pending_decision_id, child_outcomes_json, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 1, 'queued', 'pending', 'not_ready', ?, NULL, '[]', ?)
       ON CONFLICT(owner_id, workspace_key, task_id) DO UPDATE SET
         title = excluded.title,
         assignee_agent_id = excluded.assignee_agent_id,
         thread_id = COALESCE(excluded.thread_id, team_board_items.thread_id),
         updated_at = excluded.updated_at`
    ).run(
      params.taskId.trim(),
      params.ownerId.trim(),
      workspaceKey,
      redactSecrets(params.title).slice(0, 200),
      params.assigneeAgentId.trim(),
      params.threadId ?? null,
      now
    );
    eventSeq = appendBoardEvent(db, {
      ownerId: params.ownerId.trim(),
      workspaceKey,
      taskId: params.taskId.trim(),
      revision: 1,
      attempt: 1,
      eventKind: "task_upserted",
      payload: { title: redactSecrets(params.title).slice(0, 200) },
      nowMs: now,
    });
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }

  const row = db
    .prepare(
      "SELECT * FROM team_board_items WHERE owner_id = ? AND workspace_key = ? AND task_id = ?"
    )
    .get(params.ownerId.trim(), workspaceKey, params.taskId.trim())!;
  return { item: mapItem(row), eventSeq };
}

/**
 * Records a versioned artifact (diff, test, or sanitized report) linked to a board task revision.
 */
export function recordTeamArtifact(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  revision: number;
  kind: "diff" | "test" | "report";
  baselineSha?: string | null;
  targetSha?: string | null;
  locatorPath?: string | null;
  command?: string | null;
  exitCode?: number | null;
  passedCount?: number | null;
  failedCount?: number | null;
  skippedCount?: number | null;
  skippedReason?: string | null;
  durationMs?: number | null;
  preview: string;
  nowMs?: number;
  baseDataDir?: string;
}): TeamArtifactRecord {
  const db = ensureTeamBoardSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const artifactId = `tart_${crypto.randomBytes(6).toString("hex")}`;

  let expectedSha256: string | null = null;
  if (params.locatorPath && fs.existsSync(params.locatorPath)) {
    expectedSha256 = crypto
      .createHash("sha256")
      .update(fs.readFileSync(params.locatorPath))
      .digest("hex");
  }

  db.prepare(
    `INSERT INTO team_board_artifacts
     (artifact_id, task_id, owner_id, workspace_key, revision, kind, baseline_sha, target_sha, locator_path, expected_sha256, command, exit_code, passed_count, failed_count, skipped_count, skipped_reason, duration_ms, redacted_preview, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    artifactId,
    params.taskId.trim(),
    params.ownerId.trim(),
    workspaceKey,
    params.revision,
    params.kind,
    params.baselineSha ?? null,
    params.targetSha ?? null,
    params.locatorPath ?? null,
    expectedSha256,
    params.command ?? null,
    params.exitCode ?? null,
    params.passedCount ?? null,
    params.failedCount ?? null,
    params.skippedCount ?? null,
    params.skippedReason ?? null,
    params.durationMs ?? null,
    redactSecrets(params.preview).slice(0, 2000),
    now
  );

  return mapArtifact(
    db.prepare("SELECT * FROM team_board_artifacts WHERE artifact_id = ?").get(artifactId)!
  );
}

/**
 * Verifies an artifact on disk: if missing or hash drifted, labels it unavailable so UI and apply gates hold!
 */
export function inspectTeamArtifact(params: {
  artifactId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}):
  | { ok: true; available: true; artifact: TeamArtifactRecord; content?: string }
  | { ok: true; available: false; artifact: TeamArtifactRecord; reason: string }
  | { ok: false; error: string } {
  const db = ensureTeamBoardSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare(
      "SELECT * FROM team_board_artifacts WHERE artifact_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .get(params.artifactId, params.ownerId.trim(), workspaceKey);
  if (!row) return { ok: false, error: "Artifact not found in workspace scope." };
  const artifact = mapArtifact(row);
  if (artifact.locatorPath) {
    if (!fs.existsSync(artifact.locatorPath)) {
      return {
        ok: true,
        available: false,
        artifact,
        reason: "Evidence unavailable: artifact file is missing from disk.",
      };
    }
    const buf = fs.readFileSync(artifact.locatorPath);
    const actualSha = crypto.createHash("sha256").update(buf).digest("hex");
    if (artifact.expectedSha256 && actualSha !== artifact.expectedSha256) {
      return {
        ok: true,
        available: false,
        artifact,
        reason: "Evidence unavailable: artifact digest changed on disk.",
      };
    }
    return { ok: true, available: true, artifact, content: redactSecrets(buf.toString("utf8")) };
  }
  return { ok: true, available: true, artifact };
}

/**
 * Updates child outcomes & board state monotonically.
 * - Rejects stale attempt/revision events so an older success NEVER overwrites a newer failure!
 * - Automatically computes `partial` when one worker succeeds and another fails.
 * - Holds `applyStatus` as `held_missing_evidence` if any required revision artifact is missing on disk.
 */
export function applyTeamBoardUpdate(params: {
  taskId: string;
  ownerId: string;
  workspaceRoot: string;
  revision: number;
  attempt: number;
  childOutcomes?: TeamChildOutcome[];
  verificationStatus?: TeamVerificationStatus;
  requestedApplyStatus?: TeamApplyStatus;
  pendingDecisionId?: string | null;
  patchFingerprint?: string | null;
  decisionStatus?: TeamDecisionStatus;
  decisionReasons?: string[];
  nowMs?: number;
  baseDataDir?: string;
}):
  | { ok: true; ignoredStale: boolean; item: TeamBoardItem; eventSeq: number }
  | { ok: false; error: string } {
  const db = ensureTeamBoardSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const row = db
    .prepare("SELECT * FROM team_board_items WHERE task_id = ? AND owner_id = ? AND workspace_key = ?")
    .get(params.taskId.trim(), params.ownerId.trim(), workspaceKey);
  if (!row) return { ok: false, error: "Board task not found in workspace scope." };
  const current = mapItem(row);

  // Monotonic fence: reject older revision or older attempt (prevents regression after failure!)
  if (
    params.revision < current.revision ||
    (params.revision === current.revision && params.attempt < current.latestAttempt)
  ) {
    return { ok: true, ignoredStale: true, item: current, eventSeq: 0 };
  }

  const outcomes = params.childOutcomes ?? current.childOutcomes;
  let executionStage: TeamExecutionStage = current.executionStage;
  if (outcomes.length > 0) {
    const succeeded = outcomes.filter((c) => c.status === "succeeded").length;
    const failed = outcomes.filter((c) => c.status === "failed").length;
    const cancelled = outcomes.filter((c) => c.status === "cancelled").length;
    const running = outcomes.filter((c) => c.status === "running").length;
    if (running > 0) {
      executionStage = "running";
    } else if (succeeded > 0 && (failed > 0 || cancelled > 0)) {
      executionStage = "partial";
    } else if (failed > 0) {
      executionStage = "failed";
    } else if (cancelled === outcomes.length) {
      executionStage = "cancelled";
    } else if (succeeded === outcomes.length) {
      executionStage = "completed";
    }
  }

  const verificationStatus = params.verificationStatus ?? current.verificationStatus;

  // Verify all file-backed artifacts for this revision exist and match their SHA-256
  const revArtifacts = db
    .prepare(
      "SELECT * FROM team_board_artifacts WHERE task_id = ? AND owner_id = ? AND workspace_key = ? AND revision = ?"
    )
    .all(current.taskId, current.ownerId, current.workspaceKey, params.revision)
    .map(mapArtifact);

  const missingEvidence = revArtifacts.some((art) => {
    if (!art.locatorPath) return false;
    if (!fs.existsSync(art.locatorPath)) return true;
    if (!art.expectedSha256) return false;
    const sha = crypto.createHash("sha256").update(fs.readFileSync(art.locatorPath)).digest("hex");
    return sha !== art.expectedSha256;
  });

  let applyStatus: TeamApplyStatus = params.requestedApplyStatus ?? current.applyStatus;
  if (missingEvidence) {
    applyStatus = "held_missing_evidence";
  } else if (executionStage === "failed" || executionStage === "partial" || verificationStatus !== "passed") {
    if (applyStatus === "applied" || applyStatus === "awaiting_approval") {
      applyStatus = "not_ready";
    }
  }

  const decisionStatus: TeamDecisionStatus = missingEvidence
    ? "failed"
    : params.decisionStatus ??
      (executionStage === "cancelled"
        ? "cancelled"
        : verificationStatus === "passed"
          ? "verified"
          : verificationStatus === "failed"
            ? "failed"
            : verificationStatus === "pending"
              ? current.decisionStatus
              : "blocked");
  const decisionReasons = params.decisionReasons
    ? params.decisionReasons.map((r) => redactSecrets(r).slice(0, 400))
    : missingEvidence
      ? ["Evidence unavailable: artifact missing or digest drifted on disk."]
      : current.decisionReasons;
  const patchFingerprint =
    params.patchFingerprint !== undefined ? params.patchFingerprint : current.patchFingerprint;

  db.exec("BEGIN IMMEDIATE");
  let eventSeq = 0;
  try {
    db.prepare(
      `UPDATE team_board_items
       SET revision = ?,
           latest_attempt = ?,
           execution_stage = ?,
           verification_status = ?,
           apply_status = ?,
           pending_decision_id = ?,
           patch_fingerprint = ?,
           decision_status = ?,
           decision_reasons_json = ?,
           child_outcomes_json = ?,
           updated_at = ?
       WHERE task_id = ? AND owner_id = ? AND workspace_key = ?`
    ).run(
      params.revision,
      params.attempt,
      executionStage,
      verificationStatus,
      applyStatus,
      params.pendingDecisionId !== undefined ? params.pendingDecisionId : current.pendingDecisionId,
      patchFingerprint,
      decisionStatus,
      JSON.stringify(decisionReasons),
      JSON.stringify(outcomes),
      now,
      current.taskId,
      current.ownerId,
      current.workspaceKey
    );
    eventSeq = appendBoardEvent(db, {
      ownerId: current.ownerId,
      workspaceKey: current.workspaceKey,
      taskId: current.taskId,
      revision: params.revision,
      attempt: params.attempt,
      eventKind: "task_updated",
      payload: {
        executionStage,
        verificationStatus,
        applyStatus,
        pendingDecisionId:
          params.pendingDecisionId !== undefined ? params.pendingDecisionId : current.pendingDecisionId,
        patchFingerprint,
        decisionStatus,
      },
      nowMs: now,
    });
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }

  const updated = mapItem(
    db
      .prepare(
        "SELECT * FROM team_board_items WHERE owner_id = ? AND workspace_key = ? AND task_id = ?"
      )
      .get(current.ownerId, current.workspaceKey, current.taskId)!
  );
  return { ok: true, ignoredStale: false, item: updated, eventSeq };
}

/**
 * Returns a consistent snapshot (items + artifacts + latest eventSeq + cursor pagination).
 */
export function getTeamBoardSnapshot(params: {
  ownerId: string;
  workspaceRoot: string;
  filterAgentId?: string;
  filterStage?: TeamExecutionStage;
  cursorUpdatedAt?: number;
  limit?: number;
  baseDataDir?: string;
}): {
  lastEventSeq: number;
  items: TeamBoardItem[];
  artifactsByTask: Record<string, Array<{ artifact: TeamArtifactRecord; available: boolean; reason?: string }>>;
  nextCursor: number | null;
} {
  const db = ensureTeamBoardSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const limit = Math.max(1, Math.min(100, params.limit ?? 50));

  const seqRow = db
    .prepare(
      "SELECT COALESCE(MAX(event_seq), 0) AS max_seq FROM team_board_events WHERE owner_id = ? AND workspace_key = ?"
    )
    .get(params.ownerId.trim(), workspaceKey);
  const lastEventSeq = Number(seqRow?.max_seq ?? 0);

  let rows = db
    .prepare(
      "SELECT * FROM team_board_items WHERE owner_id = ? AND workspace_key = ? ORDER BY updated_at DESC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapItem);

  if (params.filterAgentId) {
    rows = rows.filter((i) => i.assigneeAgentId === params.filterAgentId);
  }
  if (params.filterStage) {
    rows = rows.filter((i) => i.executionStage === params.filterStage);
  }
  if (typeof params.cursorUpdatedAt === "number") {
    rows = rows.filter((i) => i.updatedAt < params.cursorUpdatedAt!);
  }

  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? page[page.length - 1]?.updatedAt ?? null : null;

  const artifactsByTask: Record<
    string,
    Array<{ artifact: TeamArtifactRecord; available: boolean; reason?: string }>
  > = {};

  for (const item of page) {
    const arts = db
      .prepare(
        "SELECT * FROM team_board_artifacts WHERE task_id = ? AND owner_id = ? AND workspace_key = ? ORDER BY revision DESC, created_at DESC"
      )
      .all(item.taskId, item.ownerId, item.workspaceKey)
      .map(mapArtifact);
    artifactsByTask[item.taskId] = arts.map((art) => {
      const check = inspectTeamArtifact({
        artifactId: art.artifactId,
        ownerId: item.ownerId,
        workspaceRoot: params.workspaceRoot,
        baseDataDir: params.baseDataDir,
      });
      if (check.ok && !check.available) {
        return { artifact: art, available: false, reason: check.reason };
      }
      return { artifact: art, available: true };
    });
  }

  return { lastEventSeq, items: page, artifactsByTask, nextCursor };
}

/**
 * Pure stream consumer helper used by browser windows to handle reconnects, duplicates, and sequence gaps.
 */
export function reconcileBoardStreamSeq(params: {
  clientLastEventSeq: number;
  incomingEventSeq: number;
}): "ignore_duplicate" | "apply_in_order" | "resync_snapshot_required" {
  if (params.incomingEventSeq <= params.clientLastEventSeq) return "ignore_duplicate";
  if (params.incomingEventSeq === params.clientLastEventSeq + 1) return "apply_in_order";
  return "resync_snapshot_required";
}
