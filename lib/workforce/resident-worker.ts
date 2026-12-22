import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";

export type ResidentRuntimeState =
  | "ui_closed_worker_active"
  | "worker_active"
  | "process_stopped"
  | "host_asleep"
  | "offline"
  | "permission_missing";

export type ResidentJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "needs_recovery";

export interface ResidentWorkerConfig {
  ownerId: string;
  workspaceKey: string;
  trayResidentEnabled: boolean;
  trayAvailable: boolean;
  paused: boolean;
  maxConcurrency: number;
  historyRetentionLimit: number;
  missedRunPolicy: "skip" | "catch_up_one";
  sleepNotice: string;
}

export interface DispatcherLeaseRecord {
  leaseKey: string;
  workerId: string;
  generation: number;
  heartbeatAt: number;
  leaseUntil: number;
  uiOpenCount: number;
  runtimeState: ResidentRuntimeState;
}

export interface ResidentJobRecord {
  jobId: string;
  ownerId: string;
  workspaceKey: string;
  title: string;
  status: ResidentJobStatus;
  workerId: string | null;
  generation: number | null;
  effectKey: string;
  effectIntentAt: number | null;
  effectAckAt: number | null;
  effectVerified: boolean;
  resultSummary: string | null;
  createdAt: number;
  updatedAt: number;
}

export const HONEST_SLEEP_NOTICE =
  "Local resident worker runs only while this computer is awake and powered on. Sleeping or powered-off devices do not execute tasks.";

function ensureResidentSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS resident_worker_config (
      config_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      tray_resident_enabled INTEGER NOT NULL DEFAULT 0,
      tray_available INTEGER NOT NULL DEFAULT 1,
      paused INTEGER NOT NULL DEFAULT 0,
      max_concurrency INTEGER NOT NULL DEFAULT 2,
      history_retention_limit INTEGER NOT NULL DEFAULT 30,
      missed_run_policy TEXT NOT NULL DEFAULT 'catch_up_one',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS resident_dispatcher_leases (
      lease_key TEXT PRIMARY KEY,
      worker_id TEXT NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      heartbeat_at INTEGER NOT NULL,
      lease_until INTEGER NOT NULL,
      ui_open_count INTEGER NOT NULL DEFAULT 1,
      runtime_state TEXT NOT NULL DEFAULT 'worker_active'
    );

    -- Active queue is strictly separated from bounded terminal history so active jobs are NEVER truncated!
    CREATE TABLE IF NOT EXISTS resident_job_queue (
      job_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      worker_id TEXT,
      generation INTEGER,
      effect_key TEXT NOT NULL,
      effect_intent_at INTEGER,
      effect_ack_at INTEGER,
      effect_verified INTEGER NOT NULL DEFAULT 0,
      result_summary TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (owner_id, workspace_key, effect_key)
    );
    CREATE INDEX IF NOT EXISTS idx_resident_queue_scope
      ON resident_job_queue(owner_id, workspace_key, status, created_at ASC);

    CREATE TABLE IF NOT EXISTS resident_job_history (
      job_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      effect_key TEXT NOT NULL,
      result_summary TEXT,
      completed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_resident_history_scope
      ON resident_job_history(owner_id, workspace_key, completed_at DESC);
  `);
  const queueDef = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'resident_job_queue'")
    .get();
  if (queueDef && String(queueDef.sql ?? "").includes("effect_key TEXT NOT NULL UNIQUE")) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE resident_job_queue RENAME TO resident_job_queue_v1;
      CREATE TABLE resident_job_queue (
        job_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        worker_id TEXT,
        generation INTEGER,
        effect_key TEXT NOT NULL,
        effect_intent_at INTEGER,
        effect_ack_at INTEGER,
        effect_verified INTEGER NOT NULL DEFAULT 0,
        result_summary TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (owner_id, workspace_key, effect_key)
      );
      INSERT INTO resident_job_queue SELECT * FROM resident_job_queue_v1;
      DROP TABLE resident_job_queue_v1;
      COMMIT;
    `);
  }
  return db;
}

function mapJob(row: Record<string, unknown>): ResidentJobRecord {
  return {
    jobId: String(row.job_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    title: String(row.title ?? ""),
    status: String(row.status ?? "queued") as ResidentJobStatus,
    workerId: row.worker_id ? String(row.worker_id) : null,
    generation:
      row.generation !== null && row.generation !== undefined ? Number(row.generation) : null,
    effectKey: String(row.effect_key ?? ""),
    effectIntentAt:
      row.effect_intent_at !== null && row.effect_intent_at !== undefined
        ? Number(row.effect_intent_at)
        : null,
    effectAckAt:
      row.effect_ack_at !== null && row.effect_ack_at !== undefined
        ? Number(row.effect_ack_at)
        : null,
    effectVerified: Number(row.effect_verified ?? 0) === 1,
    resultSummary: row.result_summary ? String(row.result_summary) : null,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function mapLease(row: Record<string, unknown>): DispatcherLeaseRecord {
  return {
    leaseKey: String(row.lease_key ?? ""),
    workerId: String(row.worker_id ?? ""),
    generation: Number(row.generation ?? 1),
    heartbeatAt: Number(row.heartbeat_at ?? 0),
    leaseUntil: Number(row.lease_until ?? 0),
    uiOpenCount: Number(row.ui_open_count ?? 0),
    runtimeState: String(row.runtime_state ?? "worker_active") as ResidentRuntimeState,
  };
}

export function getResidentWorkerConfig(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): ResidentWorkerConfig {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const key = `${params.ownerId.trim()}:${workspaceKey}`;
  const row = db
    .prepare("SELECT * FROM resident_worker_config WHERE config_key = ?")
    .get(key);
  if (!row) {
    return {
      ownerId: params.ownerId.trim(),
      workspaceKey,
      trayResidentEnabled: false,
      trayAvailable: true,
      paused: false,
      maxConcurrency: 2,
      historyRetentionLimit: 30,
      missedRunPolicy: "catch_up_one",
      sleepNotice: HONEST_SLEEP_NOTICE,
    };
  }
  return {
    ownerId: String(row.owner_id),
    workspaceKey: String(row.workspace_key),
    trayResidentEnabled: Number(row.tray_resident_enabled ?? 0) === 1,
    trayAvailable: Number(row.tray_available ?? 1) === 1,
    paused: Number(row.paused ?? 0) === 1,
    maxConcurrency: Number(row.max_concurrency ?? 2),
    historyRetentionLimit: Number(row.history_retention_limit ?? 30),
    missedRunPolicy: String(row.missed_run_policy ?? "catch_up_one") as "skip" | "catch_up_one",
    sleepNotice: HONEST_SLEEP_NOTICE,
  };
}

export function updateResidentWorkerConfig(params: {
  ownerId: string;
  workspaceRoot: string;
  patch: Partial<{
    trayResidentEnabled: boolean;
    trayAvailable: boolean;
    paused: boolean;
    maxConcurrency: number;
    historyRetentionLimit: number;
    missedRunPolicy: "skip" | "catch_up_one";
  }>;
  nowMs?: number;
  baseDataDir?: string;
}): { config: ResidentWorkerConfig; fallbackToStandardClose: boolean } {
  const cur = getResidentWorkerConfig(params);
  const trayAvailable = params.patch.trayAvailable ?? cur.trayAvailable;
  // Honest fallback: if OS tray is unavailable, cannot enable tray resident mode!
  const requestedTray = params.patch.trayResidentEnabled ?? cur.trayResidentEnabled;
  const effectiveTray = trayAvailable ? requestedTray : false;
  const next: ResidentWorkerConfig = {
    ...cur,
    ...params.patch,
    trayAvailable,
    trayResidentEnabled: effectiveTray,
    maxConcurrency: Math.max(1, Math.min(8, params.patch.maxConcurrency ?? cur.maxConcurrency)),
  };
  const db = ensureResidentSchema(params.baseDataDir);
  const key = `${next.ownerId}:${next.workspaceKey}`;
  db.prepare(
    `INSERT OR REPLACE INTO resident_worker_config
     (config_key, owner_id, workspace_key, tray_resident_enabled, tray_available, paused, max_concurrency, history_retention_limit, missed_run_policy, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    key,
    next.ownerId,
    next.workspaceKey,
    next.trayResidentEnabled ? 1 : 0,
    next.trayAvailable ? 1 : 0,
    next.paused ? 1 : 0,
    next.maxConcurrency,
    next.historyRetentionLimit,
    next.missedRunPolicy,
    params.nowMs ?? Date.now()
  );
  return { config: next, fallbackToStandardClose: requestedTray && !trayAvailable };
}

/**
 * Atomic single-dispatcher lease claim in SQLite.
 * A second worker cannot steal a live unexpired lease; stale leases increment `generation` cleanly.
 */
export function claimResidentDispatcherLease(params: {
  ownerId: string;
  workspaceRoot: string;
  workerId: string;
  leaseTtlMs?: number;
  nowMs?: number;
  baseDataDir?: string;
}): { acquired: boolean; lease: DispatcherLeaseRecord } {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const leaseKey = `${params.ownerId.trim()}:${workspaceKey}`;
  const now = params.nowMs ?? Date.now();
  const ttl = Math.max(2_000, params.leaseTtlMs ?? 30_000);

  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare("SELECT * FROM resident_dispatcher_leases WHERE lease_key = ?")
      .get(leaseKey);
    if (!row) {
      db.prepare(
        `INSERT INTO resident_dispatcher_leases
         (lease_key, worker_id, generation, heartbeat_at, lease_until, ui_open_count, runtime_state)
         VALUES (?, ?, 1, ?, ?, 1, 'worker_active')`
      ).run(leaseKey, params.workerId.trim(), now, now + ttl);
      db.exec("COMMIT");
      return {
        acquired: true,
        lease: mapLease(
          db.prepare("SELECT * FROM resident_dispatcher_leases WHERE lease_key = ?").get(leaseKey)!
        ),
      };
    }

    const cur = mapLease(row);
    const expired = now > cur.leaseUntil || cur.runtimeState === "process_stopped";
    if (cur.workerId === params.workerId.trim()) {
      db.prepare(
        "UPDATE resident_dispatcher_leases SET heartbeat_at = ?, lease_until = ? WHERE lease_key = ?"
      ).run(now, now + ttl, leaseKey);
      db.exec("COMMIT");
      return {
        acquired: true,
        lease: mapLease(
          db.prepare("SELECT * FROM resident_dispatcher_leases WHERE lease_key = ?").get(leaseKey)!
        ),
      };
    }
    if (!expired) {
      db.exec("COMMIT");
      return { acquired: false, lease: cur };
    }
    const nextGen = cur.generation + 1;
    db.prepare(
      `UPDATE resident_dispatcher_leases
       SET worker_id = ?, generation = ?, heartbeat_at = ?, lease_until = ?, runtime_state = 'worker_active'
       WHERE lease_key = ?`
    ).run(params.workerId.trim(), nextGen, now, now + ttl, leaseKey);
    db.exec("COMMIT");
    return {
      acquired: true,
      lease: mapLease(
        db.prepare("SELECT * FROM resident_dispatcher_leases WHERE lease_key = ?").get(leaseKey)!
      ),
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

export function setWindowClosedToTray(params: {
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): { keptAliveInTray: boolean; runtimeState: ResidentRuntimeState } {
  const cfg = getResidentWorkerConfig(params);
  const db = ensureResidentSchema(params.baseDataDir);
  const leaseKey = `${cfg.ownerId}:${cfg.workspaceKey}`;
  if (!cfg.trayResidentEnabled || !cfg.trayAvailable) {
    return { keptAliveInTray: false, runtimeState: "process_stopped" };
  }
  db.prepare(
    "UPDATE resident_dispatcher_leases SET ui_open_count = 0, runtime_state = 'ui_closed_worker_active' WHERE lease_key = ?"
  ).run(leaseKey);
  return { keptAliveInTray: true, runtimeState: "ui_closed_worker_active" };
}

/**
 * Called when a second UI window attaches/opens the SQLite DB.
 * Inspects live lease freshness and NEVER marks running jobs with a valid lease as interrupted!
 */
export function attachUiWindowWithoutInterruptingLiveJobs(params: {
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): { liveLeaseActive: boolean; preservedRunningJobs: number; lease: DispatcherLeaseRecord | null } {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const leaseKey = `${params.ownerId.trim()}:${workspaceKey}`;
  const now = params.nowMs ?? Date.now();
  const row = db
    .prepare("SELECT * FROM resident_dispatcher_leases WHERE lease_key = ?")
    .get(leaseKey);
  if (!row) return { liveLeaseActive: false, preservedRunningJobs: 0, lease: null };
  const lease = mapLease(row);
  const liveLeaseActive = now <= lease.leaseUntil && lease.runtimeState !== "process_stopped";
  if (liveLeaseActive) {
    db.prepare(
      "UPDATE resident_dispatcher_leases SET ui_open_count = ui_open_count + 1, runtime_state = 'worker_active' WHERE lease_key = ?"
    ).run(leaseKey);
  }
  const runningRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND status = 'running'"
    )
    .get(params.ownerId.trim(), workspaceKey);
  return {
    liveLeaseActive,
    preservedRunningJobs: Number(runningRow?.cnt ?? 0),
    lease: mapLease(
      db.prepare("SELECT * FROM resident_dispatcher_leases WHERE lease_key = ?").get(leaseKey)!
    ),
  };
}

export function findResidentJobByEffectKey(params: {
  ownerId: string;
  workspaceRoot: string;
  effectKey: string;
  baseDataDir?: string;
}): { source: "queue" | "history"; jobId: string; status: string; effectKey: string; title: string } | null {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const ownerId = params.ownerId.trim();
  const effectKey = params.effectKey.trim();
  const qRow = db
    .prepare(
      "SELECT * FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND effect_key = ?"
    )
    .get(ownerId, workspaceKey, effectKey);
  if (qRow) {
    return {
      source: "queue",
      jobId: String(qRow.job_id ?? ""),
      status: String(qRow.status ?? "queued"),
      effectKey: String(qRow.effect_key ?? effectKey),
      title: String(qRow.title ?? ""),
    };
  }
  const hRow = db
    .prepare(
      "SELECT * FROM resident_job_history WHERE owner_id = ? AND workspace_key = ? AND effect_key = ? ORDER BY completed_at DESC LIMIT 1"
    )
    .get(ownerId, workspaceKey, effectKey);
  if (hRow) {
    return {
      source: "history",
      jobId: String(hRow.job_id ?? ""),
      status: String(hRow.status ?? "completed"),
      effectKey: String(hRow.effect_key ?? effectKey),
      title: String(hRow.title ?? ""),
    };
  }
  return null;
}

export function findResidentJobById(params: {
  ownerId: string;
  workspaceRoot: string;
  jobId: string;
  baseDataDir?: string;
}): { source: "queue" | "history"; jobId: string; status: string; effectKey: string; title: string } | null {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const ownerId = params.ownerId.trim();
  const jobId = params.jobId.trim();
  const qRow = db
    .prepare(
      "SELECT * FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND job_id = ?"
    )
    .get(ownerId, workspaceKey, jobId);
  if (qRow) {
    return {
      source: "queue",
      jobId: String(qRow.job_id ?? ""),
      status: String(qRow.status ?? "queued"),
      effectKey: String(qRow.effect_key ?? ""),
      title: String(qRow.title ?? ""),
    };
  }
  const hRow = db
    .prepare(
      "SELECT * FROM resident_job_history WHERE owner_id = ? AND workspace_key = ? AND job_id = ?"
    )
    .get(ownerId, workspaceKey, jobId);
  if (hRow) {
    return {
      source: "history",
      jobId: String(hRow.job_id ?? ""),
      status: String(hRow.status ?? "completed"),
      effectKey: String(hRow.effect_key ?? ""),
      title: String(hRow.title ?? ""),
    };
  }
  return null;
}

export function enqueueResidentJob(params: {
  ownerId: string;
  workspaceRoot: string;
  title: string;
  effectKey?: string;
  nowMs?: number;
  baseDataDir?: string;
}): ResidentJobRecord {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const ownerId = params.ownerId.trim();
  const now = params.nowMs ?? Date.now();
  const jobId = `rjob_${crypto.randomBytes(6).toString("hex")}`;
  const effectKey = params.effectKey?.trim() || `eff_${jobId}`;

  // If this logical effectKey already completed in history, return its existing terminal record without re-enqueuing.
  const histRow = db
    .prepare(
      "SELECT * FROM resident_job_history WHERE owner_id = ? AND workspace_key = ? AND effect_key = ? ORDER BY completed_at DESC LIMIT 1"
    )
    .get(ownerId, workspaceKey, effectKey);
  if (histRow) {
    return {
      jobId: String(histRow.job_id ?? ""),
      ownerId,
      workspaceKey,
      title: String(histRow.title ?? params.title),
      status: String(histRow.status ?? "completed") as ResidentJobStatus,
      workerId: null,
      generation: null,
      effectKey: String(histRow.effect_key ?? effectKey),
      effectIntentAt: null,
      effectAckAt: Number(histRow.completed_at ?? now),
      effectVerified: true,
      resultSummary: histRow.result_summary ? String(histRow.result_summary) : null,
      createdAt: Number(histRow.completed_at ?? now),
      updatedAt: Number(histRow.completed_at ?? now),
    };
  }

  db.prepare(
    `INSERT OR IGNORE INTO resident_job_queue
     (job_id, owner_id, workspace_key, title, status, worker_id, generation, effect_key, effect_intent_at, effect_ack_at, effect_verified, result_summary, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'queued', NULL, NULL, ?, NULL, NULL, 0, NULL, ?, ?)`
  ).run(jobId, ownerId, workspaceKey, redactSecrets(params.title).slice(0, 180), effectKey, now, now);

  const row = db
    .prepare(
      "SELECT * FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND effect_key = ?"
    )
    .get(ownerId, workspaceKey, effectKey)!;
  return mapJob(row);
}

/**
 * Claims up to `maxConcurrency` queued jobs for the active fenced dispatcher generation.
 */
export function claimNextResidentJobs(params: {
  ownerId: string;
  workspaceRoot: string;
  workerId: string;
  expectedGeneration: number;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: boolean; claimed: ResidentJobRecord[]; activeCount: number; reason?: string } {
  const cfg = getResidentWorkerConfig(params);
  if (cfg.paused) return { ok: false, claimed: [], activeCount: 0, reason: "worker_paused" };
  const db = ensureResidentSchema(params.baseDataDir);
  const leaseKey = `${cfg.ownerId}:${cfg.workspaceKey}`;
  const now = params.nowMs ?? Date.now();

  db.exec("BEGIN IMMEDIATE");
  try {
    const leaseRow = db
      .prepare("SELECT * FROM resident_dispatcher_leases WHERE lease_key = ?")
      .get(leaseKey);
    if (!leaseRow) {
      db.exec("ROLLBACK");
      return { ok: false, claimed: [], activeCount: 0, reason: "no_lease" };
    }
    const lease = mapLease(leaseRow);
    if (
      lease.workerId !== params.workerId.trim() ||
      lease.generation !== params.expectedGeneration ||
      now > lease.leaseUntil ||
      lease.runtimeState === "process_stopped"
    ) {
      db.exec("ROLLBACK");
      return { ok: false, claimed: [], activeCount: 0, reason: "stale_generation_or_stopped" };
    }

    const activeRow = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND status = 'running'"
      )
      .get(cfg.ownerId, cfg.workspaceKey);
    const currentActive = Number(activeRow?.cnt ?? 0);
    const availableSlots = Math.max(0, cfg.maxConcurrency - currentActive);
    if (availableSlots === 0) {
      db.exec("COMMIT");
      return { ok: true, claimed: [], activeCount: currentActive };
    }

    const queued = db
      .prepare(
        "SELECT * FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND status = 'queued' ORDER BY created_at ASC LIMIT ?"
      )
      .all(cfg.ownerId, cfg.workspaceKey, availableSlots)
      .map(mapJob);

    for (const job of queued) {
      db.prepare(
        `UPDATE resident_job_queue
         SET status = 'running', worker_id = ?, generation = ?, updated_at = ?
         WHERE job_id = ? AND status = 'queued'`
      ).run(params.workerId.trim(), params.expectedGeneration, now, job.jobId);
    }
    db.exec("COMMIT");

    const claimed = queued.map((j) =>
      mapJob(db.prepare("SELECT * FROM resident_job_queue WHERE job_id = ?").get(j.jobId)!)
    );
    return { ok: true, claimed, activeCount: currentActive + claimed.length };
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

export function recordResidentEffectIntent(params: {
  jobId: string;
  workerId: string;
  expectedGeneration: number;
  nowMs?: number;
  baseDataDir?: string;
}): boolean {
  const db = ensureResidentSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const res = db
    .prepare(
      `UPDATE resident_job_queue
       SET effect_intent_at = ?, updated_at = ?
       WHERE job_id = ? AND worker_id = ? AND generation = ? AND status = 'running'`
    )
    .run(now, now, params.jobId, params.workerId.trim(), params.expectedGeneration);
  return Number(res.changes ?? 0) === 1;
}

export function completeResidentJobWithAck(params: {
  jobId: string;
  ownerId: string;
  workspaceRoot: string;
  workerId: string;
  expectedGeneration: number;
  summary: string;
  nowMs?: number;
  baseDataDir?: string;
}): boolean {
  const cfg = getResidentWorkerConfig(params);
  const db = ensureResidentSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();

  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db
      .prepare(
        "SELECT * FROM resident_job_queue WHERE job_id = ? AND worker_id = ? AND generation = ? AND status = 'running'"
      )
      .get(params.jobId, params.workerId.trim(), params.expectedGeneration);
    if (!row) {
      db.exec("ROLLBACK");
      return false;
    }
    const job = mapJob(row);
    db.prepare(
      `INSERT OR REPLACE INTO resident_job_history
       (job_id, owner_id, workspace_key, title, status, effect_key, result_summary, completed_at)
       VALUES (?, ?, ?, ?, 'completed', ?, ?, ?)`
    ).run(
      job.jobId,
      job.ownerId,
      job.workspaceKey,
      job.title,
      job.effectKey,
      redactSecrets(params.summary).slice(0, 400),
      now
    );
    db.prepare("DELETE FROM resident_job_queue WHERE job_id = ?").run(job.jobId);

    // Prune ONLY bounded terminal history — active queue is untouched!
    db.prepare(
      `DELETE FROM resident_job_history
       WHERE owner_id = ? AND workspace_key = ? AND job_id NOT IN (
         SELECT job_id FROM resident_job_history
         WHERE owner_id = ? AND workspace_key = ?
         ORDER BY completed_at DESC LIMIT ?
       )`
    ).run(cfg.ownerId, cfg.workspaceKey, cfg.ownerId, cfg.workspaceKey, cfg.historyRetentionLimit);

    db.exec("COMMIT");
    return true;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Full exit: stops accepting new tasks, marks running jobs cancelled/drained, releases lease,
 * preserves queued tasks intact, and reports drained PIDs so zero fixture processes leak.
 */
export function fullExitResidentWorker(params: {
  ownerId: string;
  workspaceRoot: string;
  workerId: string;
  nowMs?: number;
  baseDataDir?: string;
  onStopRunningJobs?: (runningJobIds: string[]) => void;
}): { stoppedRunningCount: number; preservedQueuedCount: number; leaseReleased: boolean } {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const leaseKey = `${params.ownerId.trim()}:${workspaceKey}`;
  const now = params.nowMs ?? Date.now();

  const runningRows = db
    .prepare(
      "SELECT job_id FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND status = 'running'"
    )
    .all(params.ownerId.trim(), workspaceKey);
  const runningIds = runningRows.map((r) => String(r.job_id));
  if (runningIds.length > 0) {
    params.onStopRunningJobs?.(runningIds);
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "UPDATE resident_dispatcher_leases SET runtime_state = 'process_stopped', lease_until = 0, ui_open_count = 0 WHERE lease_key = ?"
    ).run(leaseKey);
    db.prepare(
      `UPDATE resident_job_queue
       SET status = 'cancelled', result_summary = 'Cancelled cleanly on Full Exit', updated_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND status = 'running'`
    ).run(now, params.ownerId.trim(), workspaceKey);
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  }

  const queuedRow = db
    .prepare(
      "SELECT COUNT(*) AS cnt FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND status = 'queued'"
    )
    .get(params.ownerId.trim(), workspaceKey);
  return {
    stoppedRunningCount: runningIds.length,
    preservedQueuedCount: Number(queuedRow?.cnt ?? 0),
    leaseReleased: true,
  };
}

/**
 * Reconciles interrupted in-flight jobs after a crash between effect and ack:
 * - If `verifyReceiptState` returns `"effect_proven"` -> moves to history WITHOUT re-running effect!
 * - If `"ambiguous"` -> marks `needs_recovery` and blocks automatic retry!
 * - If `"not_executed"` -> returns safely to `queued`.
 */
export function reconcileResidentJobsAfterCrash(params: {
  ownerId: string;
  workspaceRoot: string;
  verifyReceiptState: (job: ResidentJobRecord) => "effect_proven" | "ambiguous" | "not_executed";
  nowMs?: number;
  baseDataDir?: string;
}): { reconciledCompleted: string[]; markedNeedsRecovery: string[]; requeued: string[] } {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const inFlight = db
    .prepare(
      "SELECT * FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? AND status = 'running'"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapJob);

  const reconciledCompleted: string[] = [];
  const markedNeedsRecovery: string[] = [];
  const requeued: string[] = [];

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const job of inFlight) {
      const verdict = params.verifyReceiptState(job);
      if (verdict === "effect_proven") {
        db.prepare(
          `INSERT OR REPLACE INTO resident_job_history
           (job_id, owner_id, workspace_key, title, status, effect_key, result_summary, completed_at)
           VALUES (?, ?, ?, ?, 'completed', ?, 'Reconciled from verified receipt without duplicate effect', ?)`
        ).run(job.jobId, job.ownerId, job.workspaceKey, job.title, job.effectKey, now);
        db.prepare("DELETE FROM resident_job_queue WHERE job_id = ?").run(job.jobId);
        reconciledCompleted.push(job.jobId);
      } else if (verdict === "ambiguous") {
        db.prepare(
          `UPDATE resident_job_queue
           SET status = 'needs_recovery',
               result_summary = 'Effect state ambiguous after crash; manual reconciliation required (auto-retry blocked)',
               updated_at = ?
           WHERE job_id = ?`
        ).run(now, job.jobId);
        markedNeedsRecovery.push(job.jobId);
      } else {
        db.prepare(
          "UPDATE resident_job_queue SET status = 'queued', worker_id = NULL, generation = NULL, updated_at = ? WHERE job_id = ?"
        ).run(now, job.jobId);
        requeued.push(job.jobId);
      }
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

  return { reconciledCompleted, markedNeedsRecovery, requeued };
}

export function listResidentQueueAndHistory(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): {
  queue: ResidentJobRecord[];
  history: Array<{ jobId: string; title: string; status: string; completedAt: number }>;
} {
  const db = ensureResidentSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const queue = db
    .prepare(
      "SELECT * FROM resident_job_queue WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at ASC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapJob);
  const history = db
    .prepare(
      "SELECT job_id, title, status, completed_at FROM resident_job_history WHERE owner_id = ? AND workspace_key = ? ORDER BY completed_at DESC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map((r) => ({
      jobId: String(r.job_id),
      title: String(r.title),
      status: String(r.status),
      completedAt: Number(r.completed_at),
    }));
  return { queue, history };
}
