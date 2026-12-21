import "server-only";

import { execFileSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { abortableSleep } from "@/lib/chat/abortable-sleep";
import { getBitterDataDir } from "@/lib/mcp-store";

interface SqliteStatementLike {
  run(...args: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

interface SqliteModuleLike {
  DatabaseSync: new (filePath: string) => SqliteDatabaseLike;
}

export type JobQueueDomain = "background_job" | "workflow_run" | "prompt_queue";

export type PanelJobLifecycleState =
  | "queued"
  | "active"
  | "interrupted"
  | "awaiting_confirmation"
  | "failed"
  | "completed";

export type LeaseStatus =
  | "queued"
  | "active"
  | "backoff"
  | "interrupted"
  | "awaiting_confirmation"
  | "completed"
  | "failed"
  | "cancelled";

export type WaitingReason = "none" | "awaiting_permission" | "provider_slow" | "backoff";

export interface JobLeaseRecord {
  jobId: string;
  domain: JobQueueDomain;
  status: LeaseStatus;
  ownerId: string | null;
  generation: number;
  attempt: number;
  revision: number;
  lastEventId: string | null;
  leaseExpiresAt: number | null;
  startedAt: number;
  lastHeartbeatAt: number;
  lastProgressAt: number;
  waitingReason: WaitingReason;
  userCancelled: boolean;
  nextRetryAt: number | null;
  error: string | null;
  updatedAt: number;
}

export interface SideEffectRecord {
  jobId: string;
  effectKey: string;
  generation: number;
  targetPath: string | null;
  expectedSha: string | null;
  actualSha: string | null;
  state: "intent" | "acked" | "ambiguous";
  createdAt: number;
  updatedAt: number;
}

export type LivenessVerdict =
  | "healthy"
  | "waiting_permission"
  | "provider_slow"
  | "backoff"
  | "stalled_idle"
  | "wall_timeout";

export interface RestartReconciliationOutcome {
  jobId: string;
  previousStatus: LeaseStatus;
  newStatus: LeaseStatus;
  panelState: PanelJobLifecycleState;
  action:
    | "keep_terminal"
    | "keep_cancelled"
    | "keep_live_lease"
    | "reconciled_already_written"
    | "awaiting_confirmation"
    | "requeue_safe";
  reason: string;
}

const TERMINAL_LEASE_STATES = new Set<LeaseStatus>(["completed", "failed", "cancelled"]);

const gLeaseDb = globalThis as unknown as {
  __bitterJobLeaseDbs?: Map<string, SqliteDatabaseLike>;
};
if (!gLeaseDb.__bitterJobLeaseDbs) {
  gLeaseDb.__bitterJobLeaseDbs = new Map();
}

let cachedSqlite: SqliteModuleLike | null | undefined;

function loadSqlite(): SqliteModuleLike | null {
  if (cachedSqlite !== undefined) return cachedSqlite;
  try {
    const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
      .getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const mod = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (mod && typeof mod.DatabaseSync === "function") {
        cachedSqlite = mod;
        return mod;
      }
    }
  } catch {
    // Fallback below
  }
  try {
    const req = createRequire(import.meta.url);
    const mod = req(["node", "sqlite"].join(":")) as SqliteModuleLike;
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedSqlite = mod;
      return mod;
    }
  } catch {
    // Unavailable
  }
  cachedSqlite = null;
  return null;
}

export function getJobLeaseDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "background-jobs");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "leases.db");
}

export function openJobLeaseDb(
  baseDataDir?: string,
  options?: { busyTimeoutMs?: number }
): SqliteDatabaseLike {
  const sqlite = loadSqlite();
  if (!sqlite) {
    throw new Error("SQLite job lease store unavailable in this runtime.");
  }
  const dbPath = getJobLeaseDbPath(baseDataDir);
  const pool = gLeaseDb.__bitterJobLeaseDbs!;
  const existing = pool.get(dbPath);
  if (existing) {
    if (typeof options?.busyTimeoutMs === "number") {
      existing.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs))};`);
    }
    return existing;
  }

  const db = new sqlite.DatabaseSync(dbPath);
  const busyMs = Math.max(0, Math.floor(options?.busyTimeoutMs ?? 2000));
  db.exec(`
    PRAGMA busy_timeout = ${busyMs};
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS job_leases (
      job_id TEXT PRIMARY KEY,
      domain TEXT NOT NULL DEFAULT 'background_job',
      status TEXT NOT NULL DEFAULT 'queued',
      owner_id TEXT,
      generation INTEGER NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      last_event_id TEXT,
      lease_expires_at INTEGER,
      started_at INTEGER NOT NULL,
      last_heartbeat_at INTEGER NOT NULL,
      last_progress_at INTEGER NOT NULL,
      waiting_reason TEXT NOT NULL DEFAULT 'none',
      user_cancelled INTEGER NOT NULL DEFAULT 0,
      next_retry_at INTEGER,
      error TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS job_effects_journal (
      job_id TEXT NOT NULL,
      effect_key TEXT NOT NULL,
      generation INTEGER NOT NULL,
      target_path TEXT,
      expected_sha TEXT,
      actual_sha TEXT,
      state TEXT NOT NULL DEFAULT 'intent',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (job_id, effect_key)
    );
  `);

  pool.set(dbPath, db);
  return db;
}

export function closeJobLeaseDb(baseDataDir?: string): void {
  const pool = gLeaseDb.__bitterJobLeaseDbs;
  if (!pool) return;
  if (!baseDataDir) {
    for (const [key, db] of pool.entries()) {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // ignore
      }
      try {
        db.close();
      } catch {
        // ignore
      }
      pool.delete(key);
    }
    return;
  }
  const dbPath = getJobLeaseDbPath(baseDataDir);
  const existing = pool.get(dbPath);
  if (!existing) return;
  try {
    existing.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
    // ignore
  }
  try {
    existing.close();
  } catch {
    // ignore
  }
  pool.delete(dbPath);
}

function mapLeaseRow(row: Record<string, unknown>): JobLeaseRecord {
  return {
    jobId: String(row.job_id ?? ""),
    domain: (String(row.domain ?? "background_job") as JobQueueDomain),
    status: (String(row.status ?? "queued") as LeaseStatus),
    ownerId: row.owner_id ? String(row.owner_id) : null,
    generation: Number(row.generation ?? 0),
    attempt: Number(row.attempt ?? 0),
    revision: Number(row.revision ?? 1),
    lastEventId: row.last_event_id ? String(row.last_event_id) : null,
    leaseExpiresAt: row.lease_expires_at !== null && row.lease_expires_at !== undefined
      ? Number(row.lease_expires_at)
      : null,
    startedAt: Number(row.started_at ?? 0),
    lastHeartbeatAt: Number(row.last_heartbeat_at ?? 0),
    lastProgressAt: Number(row.last_progress_at ?? 0),
    waitingReason: (String(row.waiting_reason ?? "none") as WaitingReason),
    userCancelled: Number(row.user_cancelled ?? 0) === 1,
    nextRetryAt: row.next_retry_at !== null && row.next_retry_at !== undefined
      ? Number(row.next_retry_at)
      : null,
    error: row.error ? String(row.error) : null,
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function mapLeaseStatusToPanelState(status: LeaseStatus): PanelJobLifecycleState {
  switch (status) {
    case "queued":
    case "backoff":
      return "queued";
    case "active":
      return "active";
    case "interrupted":
      return "interrupted";
    case "awaiting_confirmation":
      return "awaiting_confirmation";
    case "completed":
      return "completed";
    case "failed":
    case "cancelled":
      return "failed";
  }
}

export function getJobLease(jobId: string, baseDataDir?: string): JobLeaseRecord | null {
  const db = openJobLeaseDb(baseDataDir);
  const row = db.prepare("SELECT * FROM job_leases WHERE job_id = ?").get(jobId);
  return row ? mapLeaseRow(row) : null;
}

/**
 * Atomically claims a job for a worker using `BEGIN IMMEDIATE`, establishing owner,
 * lease expiry, monotonic execution generation, and attempt count.
 * Two racing workers result in strictly one winner.
 */
export function claimJobAtomically(params: {
  jobId: string;
  workerId: string;
  domain?: JobQueueDomain;
  leaseDurationMs?: number;
  nowMs?: number;
  baseDataDir?: string;
  busyTimeoutMs?: number;
}): {
  claimed: boolean;
  reason?: string;
  lease: JobLeaseRecord | null;
} {
  const db = openJobLeaseDb(params.baseDataDir, { busyTimeoutMs: params.busyTimeoutMs });
  const now = params.nowMs ?? Date.now();
  const leaseDurationMs = Math.max(1_000, params.leaseDurationMs ?? 30_000);
  const expiresAt = now + leaseDurationMs;
  const domain = params.domain ?? "background_job";

  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM job_leases WHERE job_id = ?").get(params.jobId);
    if (!row) {
      const eventId = `evt_${crypto.randomBytes(6).toString("hex")}`;
      db.prepare(
        `INSERT INTO job_leases
         (job_id, domain, status, owner_id, generation, attempt, revision, last_event_id, lease_expires_at, started_at, last_heartbeat_at, last_progress_at, waiting_reason, user_cancelled, next_retry_at, error, updated_at)
         VALUES (?, ?, 'active', ?, 1, 1, 1, ?, ?, ?, ?, ?, 'none', 0, NULL, NULL, ?)`
      ).run(params.jobId, domain, params.workerId, eventId, expiresAt, now, now, now, now);
      db.exec("COMMIT");
      return { claimed: true, lease: getJobLease(params.jobId, params.baseDataDir) };
    }

    const current = mapLeaseRow(row);
    if (TERMINAL_LEASE_STATES.has(current.status) || current.userCancelled) {
      db.exec("ROLLBACK");
      return {
        claimed: false,
        reason: `Job is terminal (${current.status}) and cannot be claimed.`,
        lease: current,
      };
    }
    if (current.status === "awaiting_confirmation") {
      db.exec("ROLLBACK");
      return {
        claimed: false,
        reason: "Job has ambiguous side-effects and is awaiting confirmation.",
        lease: current,
      };
    }
    if (
      current.status === "active" &&
      current.ownerId &&
      current.leaseExpiresAt !== null &&
      current.leaseExpiresAt > now
    ) {
      db.exec("ROLLBACK");
      return {
        claimed: false,
        reason: `Job already leased by ${current.ownerId} (generation ${current.generation}).`,
        lease: current,
      };
    }
    if (current.status === "backoff" && current.nextRetryAt !== null && current.nextRetryAt > now) {
      db.exec("ROLLBACK");
      return {
        claimed: false,
        reason: `Job is in Retry-After backoff until ${current.nextRetryAt}.`,
        lease: current,
      };
    }

    const nextGen = current.generation + 1;
    const nextAttempt = current.attempt + 1;
    const nextRev = current.revision + 1;
    const eventId = `evt_${crypto.randomBytes(6).toString("hex")}`;
    db.prepare(
      `UPDATE job_leases
       SET status = 'active',
           owner_id = ?,
           generation = ?,
           attempt = ?,
           revision = ?,
           last_event_id = ?,
           lease_expires_at = ?,
           last_heartbeat_at = ?,
           last_progress_at = ?,
           waiting_reason = 'none',
           next_retry_at = NULL,
           updated_at = ?
       WHERE job_id = ? AND generation = ?`
    ).run(
      params.workerId,
      nextGen,
      nextAttempt,
      nextRev,
      eventId,
      expiresAt,
      now,
      now,
      now,
      params.jobId,
      current.generation
    );
    db.exec("COMMIT");
    return { claimed: true, lease: getJobLease(params.jobId, params.baseDataDir) };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

export function heartbeatJobLease(params: {
  jobId: string;
  workerId: string;
  generation: number;
  leaseDurationMs?: number;
  madeProgress?: boolean;
  waitingReason?: WaitingReason;
  eventId?: string;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; reason?: string; lease: JobLeaseRecord | null } {
  const db = openJobLeaseDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const leaseDurationMs = Math.max(1_000, params.leaseDurationMs ?? 30_000);
  const expiresAt = now + leaseDurationMs;

  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM job_leases WHERE job_id = ?").get(params.jobId);
    if (!row) {
      db.exec("ROLLBACK");
      return { ok: false, reason: "Job lease not found.", lease: null };
    }
    const current = mapLeaseRow(row);
    if (TERMINAL_LEASE_STATES.has(current.status)) {
      db.exec("ROLLBACK");
      return { ok: false, reason: `Job is already terminal (${current.status}).`, lease: current };
    }
    if (current.ownerId !== params.workerId || current.generation !== params.generation) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        reason: `Stale worker event rejected (expected ${current.ownerId}@g${current.generation}, got ${params.workerId}@g${params.generation}).`,
        lease: current,
      };
    }

    const nextProgressAt = params.madeProgress ? now : current.lastProgressAt;
    const nextWaiting = params.waitingReason ?? current.waitingReason;
    const nextEventId = params.eventId ?? current.lastEventId;
    db.prepare(
      `UPDATE job_leases
       SET lease_expires_at = ?,
           last_heartbeat_at = ?,
           last_progress_at = ?,
           waiting_reason = ?,
           last_event_id = ?,
           revision = revision + 1,
           updated_at = ?
       WHERE job_id = ? AND generation = ? AND owner_id = ?`
    ).run(
      expiresAt,
      now,
      nextProgressAt,
      nextWaiting,
      nextEventId,
      now,
      params.jobId,
      params.generation,
      params.workerId
    );
    db.exec("COMMIT");
    return { ok: true, lease: getJobLease(params.jobId, params.baseDataDir) };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function evaluateJobLiveness(params: {
  lease: JobLeaseRecord;
  nowMs: number;
  idleTimeoutMs?: number;
  wallTimeoutMs?: number;
  providerSlowGraceMs?: number;
}): { verdict: LivenessVerdict; idleMs: number; wallMs: number } {
  const idleTimeoutMs = params.idleTimeoutMs ?? 5 * 60_000;
  const wallTimeoutMs = params.wallTimeoutMs ?? 45 * 60_000;
  const providerSlowGraceMs = params.providerSlowGraceMs ?? 10 * 60_000;

  const idleMs = Math.max(0, params.nowMs - params.lease.lastProgressAt);
  const wallMs = Math.max(0, params.nowMs - params.lease.startedAt);

  if (params.lease.status === "backoff" || params.lease.waitingReason === "backoff") {
    return { verdict: "backoff", idleMs, wallMs };
  }
  if (params.lease.waitingReason === "awaiting_permission") {
    return { verdict: "waiting_permission", idleMs, wallMs };
  }
  if (wallMs >= wallTimeoutMs) {
    return { verdict: "wall_timeout", idleMs, wallMs };
  }
  if (params.lease.waitingReason === "provider_slow" && idleMs < providerSlowGraceMs) {
    return { verdict: "provider_slow", idleMs, wallMs };
  }
  if (idleMs >= idleTimeoutMs) {
    return { verdict: "stalled_idle", idleMs, wallMs };
  }
  return { verdict: "healthy", idleMs, wallMs };
}

/**
 * Idempotent terminal transition with generation fencing so stale workers
 * can never resurrect or overwrite a completed/cancelled/reclaimed job.
 */
export function transitionJobTerminal(params: {
  jobId: string;
  targetStatus: "completed" | "failed" | "cancelled";
  workerId?: string | null;
  generation?: number | null;
  userCancelled?: boolean;
  error?: string | null;
  nowMs?: number;
  baseDataDir?: string;
}): {
  applied: boolean;
  alreadyTerminal: boolean;
  staleGeneration: boolean;
  lease: JobLeaseRecord | null;
} {
  const db = openJobLeaseDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();

  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM job_leases WHERE job_id = ?").get(params.jobId);
    if (!row) {
      db.exec("ROLLBACK");
      return { applied: false, alreadyTerminal: false, staleGeneration: false, lease: null };
    }
    const current = mapLeaseRow(row);
    if (TERMINAL_LEASE_STATES.has(current.status)) {
      db.exec("ROLLBACK");
      return { applied: false, alreadyTerminal: true, staleGeneration: false, lease: current };
    }
    const isUserStop = Boolean(params.userCancelled && params.targetStatus === "cancelled");
    if (
      !isUserStop &&
      typeof params.generation === "number" &&
      params.generation !== current.generation
    ) {
      db.exec("ROLLBACK");
      return { applied: false, alreadyTerminal: false, staleGeneration: true, lease: current };
    }

    db.prepare(
      `UPDATE job_leases
       SET status = ?,
           owner_id = NULL,
           lease_expires_at = NULL,
           waiting_reason = 'none',
           user_cancelled = CASE WHEN ? = 1 THEN 1 ELSE user_cancelled END,
           error = ?,
           revision = revision + 1,
           updated_at = ?
       WHERE job_id = ?`
    ).run(params.targetStatus, isUserStop ? 1 : 0, params.error ?? null, now, params.jobId);
    db.exec("COMMIT");
    return {
      applied: true,
      alreadyTerminal: false,
      staleGeneration: false,
      lease: getJobLease(params.jobId, params.baseDataDir),
    };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function recordSideEffectIntent(params: {
  jobId: string;
  effectKey: string;
  generation: number;
  targetPath?: string | null;
  expectedSha?: string | null;
  nowMs?: number;
  baseDataDir?: string;
}): void {
  const db = openJobLeaseDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.prepare(
    `INSERT OR REPLACE INTO job_effects_journal
     (job_id, effect_key, generation, target_path, expected_sha, actual_sha, state, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, 'intent', ?, ?)`
  ).run(
    params.jobId,
    params.effectKey,
    params.generation,
    params.targetPath ?? null,
    params.expectedSha ?? null,
    now,
    now
  );
}

export function acknowledgeSideEffect(params: {
  jobId: string;
  effectKey: string;
  generation: number;
  actualSha?: string | null;
  nowMs?: number;
  baseDataDir?: string;
}): void {
  const db = openJobLeaseDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  db.prepare(
    `UPDATE job_effects_journal
     SET state = 'acked', actual_sha = ?, updated_at = ?
     WHERE job_id = ? AND effect_key = ? AND generation = ?`
  ).run(params.actualSha ?? null, now, params.jobId, params.effectKey, params.generation);
}

export function computeFileSha256(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    return crypto.createHash("sha256").update(buf).digest("hex");
  } catch {
    return null;
  }
}

/**
 * Reconciles interrupted jobs after a restart:
 * - Never retries user-cancelled or terminal jobs.
 * - Keeps active jobs whose lease is still unexpired (e.g. another live worker).
 * - Checks unacknowledged side-effect intents against disk hashes:
 *   - If disk matches `expectedSha`, marks acked (no duplicate write!).
 *   - If ambiguous, transitions to `awaiting_confirmation` without auto-retrying.
 * - Only safe jobs with zero ambiguous side effects are marked eligible for safe retry.
 */
export function reconcileLeasedJobsAfterRestart(params: {
  baseDataDir?: string;
  nowMs?: number;
  maxAttempts?: number;
  reclaimExpiredOnly?: boolean;
}): RestartReconciliationOutcome[] {
  const db = openJobLeaseDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const maxAttempts = Math.max(1, params.maxAttempts ?? 3);
  const rows = db.prepare("SELECT * FROM job_leases").all().map(mapLeaseRow);
  const outcomes: RestartReconciliationOutcome[] = [];

  for (const job of rows) {
    if (job.userCancelled || job.status === "cancelled") {
      outcomes.push({
        jobId: job.jobId,
        previousStatus: job.status,
        newStatus: "cancelled",
        panelState: "failed",
        action: "keep_cancelled",
        reason: "User-cancelled jobs are never retried after restart.",
      });
      continue;
    }

    if (TERMINAL_LEASE_STATES.has(job.status)) {
      outcomes.push({
        jobId: job.jobId,
        previousStatus: job.status,
        newStatus: job.status,
        panelState: mapLeaseStatusToPanelState(job.status),
        action: "keep_terminal",
        reason: `Job already in terminal state (${job.status}).`,
      });
      continue;
    }

    if (
      params.reclaimExpiredOnly &&
      job.status === "active" &&
      job.leaseExpiresAt !== null &&
      job.leaseExpiresAt > now
    ) {
      outcomes.push({
        jobId: job.jobId,
        previousStatus: job.status,
        newStatus: "active",
        panelState: "active",
        action: "keep_live_lease",
        reason: "Lease is still valid and held by an active worker.",
      });
      continue;
    }

    const pendingEffects = db
      .prepare("SELECT * FROM job_effects_journal WHERE job_id = ? AND state = 'intent'")
      .all(job.jobId);

    if (pendingEffects.length > 0) {
      let allMatchedDisk = true;
      for (const eff of pendingEffects) {
        const targetPath = eff.target_path ? String(eff.target_path) : null;
        const expectedSha = eff.expected_sha ? String(eff.expected_sha) : null;
        const actualSha = targetPath ? computeFileSha256(targetPath) : null;
        if (expectedSha && actualSha && actualSha === expectedSha) {
          db.prepare(
            "UPDATE job_effects_journal SET state = 'acked', actual_sha = ?, updated_at = ? WHERE job_id = ? AND effect_key = ?"
          ).run(actualSha, now, job.jobId, String(eff.effect_key));
        } else {
          allMatchedDisk = false;
          db.prepare(
            "UPDATE job_effects_journal SET state = 'ambiguous', actual_sha = ?, updated_at = ? WHERE job_id = ? AND effect_key = ?"
          ).run(actualSha, now, job.jobId, String(eff.effect_key));
        }
      }

      if (allMatchedDisk) {
        db.prepare(
          `UPDATE job_leases
           SET status = 'completed', owner_id = NULL, lease_expires_at = NULL, revision = revision + 1, updated_at = ?
           WHERE job_id = ?`
        ).run(now, job.jobId);
        outcomes.push({
          jobId: job.jobId,
          previousStatus: job.status,
          newStatus: "completed",
          panelState: "completed",
          action: "reconciled_already_written",
          reason: "Effect already persisted on disk before crash; acknowledged without duplicating write.",
        });
      } else {
        db.prepare(
          `UPDATE job_leases
           SET status = 'awaiting_confirmation', owner_id = NULL, lease_expires_at = NULL, error = 'Ambiguous side-effect after restart; awaiting confirmation', revision = revision + 1, updated_at = ?
           WHERE job_id = ?`
        ).run(now, job.jobId);
        outcomes.push({
          jobId: job.jobId,
          previousStatus: job.status,
          newStatus: "awaiting_confirmation",
          panelState: "awaiting_confirmation",
          action: "awaiting_confirmation",
          reason: "Unacknowledged side-effect could not be verified on disk; paused for reconciliation.",
        });
      }
      continue;
    }

    if (job.attempt >= maxAttempts) {
      db.prepare(
        `UPDATE job_leases
         SET status = 'interrupted', owner_id = NULL, lease_expires_at = NULL, error = 'Interrupted after max retry attempts', revision = revision + 1, updated_at = ?
         WHERE job_id = ?`
      ).run(now, job.jobId);
      outcomes.push({
        jobId: job.jobId,
        previousStatus: job.status,
        newStatus: "interrupted",
        panelState: "interrupted",
        action: "awaiting_confirmation",
        reason: "Retry limit reached after restart.",
      });
      continue;
    }

    db.prepare(
      `UPDATE job_leases
       SET status = 'queued', owner_id = NULL, lease_expires_at = NULL, waiting_reason = 'none', revision = revision + 1, updated_at = ?
       WHERE job_id = ?`
    ).run(now, job.jobId);
    outcomes.push({
      jobId: job.jobId,
      previousStatus: job.status,
      newStatus: "queued",
      panelState: "queued",
      action: "requeue_safe",
      reason: "No ambiguous side-effects; safely requeued for retry.",
    });
  }

  return outcomes;
}

/**
 * Schedules a bounded retry respecting Retry-After while releasing active worker ownership
 * (never holding execution slots during backoff). Aborts cleanly on Stop.
 */
export function scheduleBackoffRelease(params: {
  jobId: string;
  generation: number;
  attempt: number;
  maxAttempts: number;
  retryAfterMs?: number | null;
  baseDelayMs?: number;
  nowMs?: number;
  baseDataDir?: string;
}): {
  scheduled: boolean;
  delayMs: number;
  nextRetryAt: number | null;
  reason?: string;
} {
  const db = openJobLeaseDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const current = getJobLease(params.jobId, params.baseDataDir);
  if (!current) return { scheduled: false, delayMs: 0, nextRetryAt: null, reason: "Job not found." };
  if (current.userCancelled || TERMINAL_LEASE_STATES.has(current.status)) {
    return { scheduled: false, delayMs: 0, nextRetryAt: null, reason: "Job is cancelled or terminal." };
  }
  if (current.generation !== params.generation) {
    return { scheduled: false, delayMs: 0, nextRetryAt: null, reason: "Stale generation." };
  }
  if (params.attempt >= params.maxAttempts) {
    transitionJobTerminal({
      jobId: params.jobId,
      generation: params.generation,
      targetStatus: "failed",
      error: `Exceeded max retry attempts (${params.maxAttempts}).`,
      nowMs: now,
      baseDataDir: params.baseDataDir,
    });
    return { scheduled: false, delayMs: 0, nextRetryAt: null, reason: "Retry limit exhausted." };
  }

  const exponential = (params.baseDelayMs ?? 1_000) * Math.pow(2, Math.max(0, params.attempt - 1));
  const delayMs = Math.max(exponential, params.retryAfterMs ?? 0);
  const nextRetryAt = now + delayMs;

  // Release owner & lease while waiting so no worker resource is held during backoff
  db.prepare(
    `UPDATE job_leases
     SET status = 'backoff',
         owner_id = NULL,
         lease_expires_at = NULL,
         waiting_reason = 'backoff',
         next_retry_at = ?,
         revision = revision + 1,
         updated_at = ?
     WHERE job_id = ? AND generation = ?`
  ).run(nextRetryAt, now, params.jobId, params.generation);

  return { scheduled: true, delayMs, nextRetryAt };
}

export async function waitForRetryBackoff(
  delayMs: number,
  signal: AbortSignal
): Promise<{ aborted: boolean }> {
  if (signal.aborted) return { aborted: true };
  await abortableSleep(delayMs, signal);
  return { aborted: signal.aborted };
}

function killChildProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.killed || child.exitCode !== null) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 4_000,
      });
      return;
    } catch {
      // Fallback to direct kill
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Already exited
  }
}

/**
 * Interrupt scope (adapted from Hermes InterruptScope) that binds abort controllers,
 * streams/sleeps, and real OS child processes to a single Stop signal so cancellation
 * leaves zero orphan processes.
 */
export class JobInterruptScope {
  private readonly controller = new AbortController();
  private readonly children = new Set<ChildProcess>();
  private readonly cleanupHooks = new Set<() => void>();
  private cancelled = false;
  public reason: string | null = null;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get isCancelled(): boolean {
    return this.cancelled || this.controller.signal.aborted;
  }

  trackChild(child: ChildProcess): void {
    if (this.isCancelled) {
      killChildProcessTree(child);
      return;
    }
    this.children.add(child);
    const untrack = () => {
      this.children.delete(child);
    };
    child.once("exit", untrack);
    child.once("close", untrack);
  }

  onCancel(fn: () => void): () => void {
    if (this.isCancelled) {
      try {
        fn();
      } catch {
        // ignore
      }
      return () => {};
    }
    this.cleanupHooks.add(fn);
    return () => {
      this.cleanupHooks.delete(fn);
    };
  }

  cancel(reason = "Stopped by user"): { killedPids: number[] } {
    const killedPids: number[] = [];
    if (!this.cancelled) {
      this.cancelled = true;
      this.reason = reason;
      if (!this.controller.signal.aborted) {
        this.controller.abort(new Error(reason));
      }
    }
    for (const child of Array.from(this.children)) {
      if (child.pid) killedPids.push(child.pid);
      killChildProcessTree(child);
      this.children.delete(child);
    }
    for (const hook of Array.from(this.cleanupHooks)) {
      try {
        hook();
      } catch {
        // ignore hook failure
      }
      this.cleanupHooks.delete(hook);
    }
    return { killedPids };
  }
}
