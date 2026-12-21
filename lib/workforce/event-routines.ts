import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";

export type RoutineTriggerKind = "github_pr" | "internal_event" | "schedule";
export type MissedRunPolicy = "skip" | "catch_up_one";

export interface IncomingRoutineEvent {
  source: "github_readonly" | "internal";
  deliveryId: string;
  occurredAtMs: number;
  eventType: "pr.opened" | "pr.synchronize" | "run.failed";
  repo: string;
  baseBranch: string;
  prNumber?: number | null;
  headSha: string;
  actorIsBotSelf?: boolean;
  title?: string;
  body?: string;
  rootCauseId?: string;
  hopCount?: number;
}

export interface EventRoutineRecord {
  routineId: string;
  ownerId: string;
  workspaceKey: string;
  name: string;
  triggerKind: RoutineTriggerKind;
  repoFilter: string;
  baseBranchFilter: string;
  eventTypes: string[];
  skillId: string | null;
  skillVersion: number | null;
  timezone: string;
  missedRunPolicy: MissedRunPolicy;
  enabled: boolean;
  paused: boolean;
  maxHops: number;
  maxRetries: number;
  createdAt: number;
  updatedAt: number;
}

export interface RoutineRunRecord {
  runId: string;
  routineId: string;
  ownerId: string;
  workspaceKey: string;
  logicalKey: string;
  deliveryId: string;
  repo: string;
  prNumber: number | null;
  headSha: string;
  status: "queued" | "completed" | "invalidated_head_moved" | "failed_permanent";
  evidenceValidForHead: boolean;
  grantedPermissions: [];
  createdAt: number;
  updatedAt: number;
}

export interface AdapterPollResult {
  ok: boolean;
  rateLimited: boolean;
  retryAfterMs: number | null;
  cursor: string | null;
  events: IncomingRoutineEvent[];
  permanentFailure?: boolean;
  error?: string;
}

function ensureRoutineSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_routines (
      routine_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      name TEXT NOT NULL,
      trigger_kind TEXT NOT NULL,
      repo_filter TEXT NOT NULL,
      base_branch_filter TEXT NOT NULL,
      event_types_json TEXT NOT NULL,
      skill_id TEXT,
      skill_version INTEGER,
      timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
      missed_run_policy TEXT NOT NULL DEFAULT 'skip',
      enabled INTEGER NOT NULL DEFAULT 0,
      paused INTEGER NOT NULL DEFAULT 0,
      max_hops INTEGER NOT NULL DEFAULT 3,
      max_retries INTEGER NOT NULL DEFAULT 3,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routine_deliveries (
      delivery_key TEXT PRIMARY KEY,
      routine_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      delivery_id TEXT NOT NULL,
      received_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routine_runs (
      run_id TEXT PRIMARY KEY,
      routine_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      logical_key TEXT NOT NULL UNIQUE,
      delivery_id TEXT NOT NULL,
      repo TEXT NOT NULL,
      pr_number INTEGER,
      head_sha TEXT NOT NULL,
      status TEXT NOT NULL,
      evidence_valid_for_head INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS routine_cursors (
      cursor_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      adapter_name TEXT NOT NULL,
      cursor_value TEXT NOT NULL,
      retry_count INTEGER NOT NULL DEFAULT 0,
      retry_after_until_ms INTEGER,
      updated_at INTEGER NOT NULL
    );
  `);
  return db;
}

function mapRoutine(row: Record<string, unknown>): EventRoutineRecord {
  return {
    routineId: String(row.routine_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    name: String(row.name ?? ""),
    triggerKind: String(row.trigger_kind ?? "github_pr") as RoutineTriggerKind,
    repoFilter: String(row.repo_filter ?? ""),
    baseBranchFilter: String(row.base_branch_filter ?? "main"),
    eventTypes: JSON.parse(String(row.event_types_json ?? "[]")) as string[],
    skillId: row.skill_id ? String(row.skill_id) : null,
    skillVersion:
      row.skill_version !== null && row.skill_version !== undefined
        ? Number(row.skill_version)
        : null,
    timezone: String(row.timezone ?? "Asia/Jakarta"),
    missedRunPolicy: String(row.missed_run_policy ?? "skip") as MissedRunPolicy,
    enabled: Number(row.enabled ?? 0) === 1,
    paused: Number(row.paused ?? 0) === 1,
    maxHops: Number(row.max_hops ?? 3),
    maxRetries: Number(row.max_retries ?? 3),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function mapRun(row: Record<string, unknown>): RoutineRunRecord {
  return {
    runId: String(row.run_id ?? ""),
    routineId: String(row.routine_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    logicalKey: String(row.logical_key ?? ""),
    deliveryId: String(row.delivery_id ?? ""),
    repo: String(row.repo ?? ""),
    prNumber:
      row.pr_number !== null && row.pr_number !== undefined ? Number(row.pr_number) : null,
    headSha: String(row.head_sha ?? ""),
    status: String(row.status ?? "queued") as RoutineRunRecord["status"],
    evidenceValidForHead: Number(row.evidence_valid_for_head ?? 1) === 1,
    grantedPermissions: [],
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function createEventRoutine(params: {
  ownerId: string;
  workspaceRoot: string;
  name: string;
  triggerKind: RoutineTriggerKind;
  repoFilter: string;
  baseBranchFilter?: string;
  eventTypes: string[];
  skillId?: string | null;
  skillVersion?: number | null;
  timezone?: string;
  missedRunPolicy?: MissedRunPolicy;
  enabled?: boolean;
  maxHops?: number;
  maxRetries?: number;
  nowMs?: number;
  baseDataDir?: string;
}): EventRoutineRecord {
  const db = ensureRoutineSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  const routineId = `rout_${crypto.randomBytes(6).toString("hex")}`;

  db.prepare(
    `INSERT INTO event_routines
     (routine_id, owner_id, workspace_key, name, trigger_kind, repo_filter, base_branch_filter, event_types_json, skill_id, skill_version, timezone, missed_run_policy, enabled, paused, max_hops, max_retries, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
  ).run(
    routineId,
    params.ownerId.trim(),
    workspaceKey,
    redactSecrets(params.name).slice(0, 140),
    params.triggerKind,
    params.repoFilter.trim(),
    (params.baseBranchFilter ?? "main").trim(),
    JSON.stringify(params.eventTypes),
    params.skillId ?? null,
    params.skillVersion ?? null,
    params.timezone ?? "Asia/Jakarta",
    params.missedRunPolicy ?? "skip",
    params.enabled ? 1 : 0,
    params.maxHops ?? 3,
    params.maxRetries ?? 3,
    now,
    now
  );
  return mapRoutine(
    db.prepare("SELECT * FROM event_routines WHERE routine_id = ?").get(routineId)!
  );
}

/** Strictly read-only listing — NEVER creates jobs or ticks schedules. */
export function listEventRoutines(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): EventRoutineRecord[] {
  const db = ensureRoutineSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  return db
    .prepare(
      "SELECT * FROM event_routines WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at DESC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapRoutine);
}

export function listRoutineRuns(params: {
  ownerId: string;
  workspaceRoot: string;
  routineId?: string;
  baseDataDir?: string;
}): RoutineRunRecord[] {
  const db = ensureRoutineSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  if (params.routineId) {
    return db
      .prepare(
        "SELECT * FROM routine_runs WHERE owner_id = ? AND workspace_key = ? AND routine_id = ? ORDER BY created_at ASC"
      )
      .all(params.ownerId.trim(), workspaceKey, params.routineId)
      .map(mapRun);
  }
  return db
    .prepare(
      "SELECT * FROM routine_runs WHERE owner_id = ? AND workspace_key = ? ORDER BY created_at ASC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapRun);
}

export function evaluateRoutineFilter(
  routine: EventRoutineRecord,
  ev: IncomingRoutineEvent
): { matched: boolean; reason: string } {
  if (!ev.deliveryId?.trim() || !ev.repo?.trim() || !ev.headSha?.trim()) {
    return { matched: false, reason: "malformed_payload" };
  }
  if (ev.actorIsBotSelf) {
    return { matched: false, reason: "self_bot_event_ignored" };
  }
  if (ev.repo.trim().toLowerCase() !== routine.repoFilter.trim().toLowerCase()) {
    return { matched: false, reason: "repo_mismatch" };
  }
  if (
    routine.baseBranchFilter &&
    ev.baseBranch.trim() !== routine.baseBranchFilter.trim()
  ) {
    return { matched: false, reason: "base_branch_mismatch" };
  }
  if (!routine.eventTypes.includes(ev.eventType)) {
    return { matched: false, reason: "event_type_mismatch" };
  }
  if ((ev.hopCount ?? 0) >= routine.maxHops) {
    return { matched: false, reason: "max_hops_exceeded" };
  }
  return { matched: true, reason: "matched" };
}

/** Pre-enable dry-run simulation showing matched vs ignored events with zero DB writes. */
export function simulateRoutinePreEnable(
  routine: EventRoutineRecord,
  events: IncomingRoutineEvent[]
): {
  matched: Array<{ deliveryId: string; reason: string }>;
  ignored: Array<{ deliveryId: string; reason: string }>;
} {
  const matched: Array<{ deliveryId: string; reason: string }> = [];
  const ignored: Array<{ deliveryId: string; reason: string }> = [];
  for (const ev of events) {
    const check = evaluateRoutineFilter(routine, ev);
    if (check.matched) matched.push({ deliveryId: ev.deliveryId, reason: check.reason });
    else ignored.push({ deliveryId: ev.deliveryId, reason: check.reason });
  }
  return { matched, ignored };
}

/**
 * Ingests an incoming event with dual deduplication (deliveryId + logical key `(scope, routine, repo, pr, headSha)`),
 * invalidates stale head evidence when PR head moves, and treats title/body strictly as data (`grantedPermissions: []`).
 */
export function ingestRoutineEvent(params: {
  routineId: string;
  ownerId: string;
  workspaceRoot: string;
  event: IncomingRoutineEvent;
  nowMs?: number;
  baseDataDir?: string;
}):
  | { ok: true; created: boolean; deduplicated: boolean; run: RoutineRunRecord; invalidatedPriorHeadRuns: number; grantedPermissions: [] }
  | { ok: false; ignored: boolean; reason: string; grantedPermissions: [] } {
  const db = ensureRoutineSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare("SELECT * FROM event_routines WHERE routine_id = ? AND owner_id = ? AND workspace_key = ?")
    .get(params.routineId, params.ownerId.trim(), workspaceKey);
  if (!row) {
    return { ok: false, ignored: true, reason: "routine_not_found", grantedPermissions: [] };
  }
  const routine = mapRoutine(row);
  if (!routine.enabled || routine.paused) {
    return { ok: false, ignored: true, reason: "routine_disabled_or_paused", grantedPermissions: [] };
  }

  const filter = evaluateRoutineFilter(routine, params.event);
  if (!filter.matched) {
    return { ok: false, ignored: true, reason: filter.reason, grantedPermissions: [] };
  }

  const now = params.nowMs ?? Date.now();
  const deliveryKey = `${routine.ownerId}:${routine.workspaceKey}:${routine.routineId}:${params.event.deliveryId.trim()}`;
  const logicalKey = `${routine.ownerId}:${routine.workspaceKey}:${routine.routineId}:${params.event.repo.trim()}:pr${params.event.prNumber ?? 0}:${params.event.headSha.trim()}`;

  db.exec("BEGIN IMMEDIATE");
  try {
    // 1. Check delivery dedup
    const existingDeliv = db
      .prepare("SELECT 1 FROM routine_deliveries WHERE delivery_key = ?")
      .get(deliveryKey);
    const existingLogical = db
      .prepare("SELECT * FROM routine_runs WHERE logical_key = ?")
      .get(logicalKey);

    if (existingDeliv || existingLogical) {
      if (!existingDeliv) {
        db.prepare(
          "INSERT OR IGNORE INTO routine_deliveries (delivery_key, routine_id, owner_id, workspace_key, delivery_id, received_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(deliveryKey, routine.routineId, routine.ownerId, routine.workspaceKey, params.event.deliveryId.trim(), now);
      }
      db.exec("COMMIT");
      const existingRun = existingLogical
        ? mapRun(existingLogical)
        : mapRun(
            db
              .prepare("SELECT * FROM routine_runs WHERE delivery_id = ? AND routine_id = ?")
              .get(params.event.deliveryId.trim(), routine.routineId)!
          );
      return {
        ok: true,
        created: false,
        deduplicated: true,
        run: existingRun,
        invalidatedPriorHeadRuns: 0,
        grantedPermissions: [],
      };
    }

    // 2. When PR head SHA changes, invalidate older head runs so old evidence cannot unlock permissions on new head!
    let invalidatedPriorHeadRuns = 0;
    if (params.event.prNumber != null) {
      const inv = db
        .prepare(
          `UPDATE routine_runs
           SET status = 'invalidated_head_moved',
               evidence_valid_for_head = 0,
               updated_at = ?
           WHERE routine_id = ? AND owner_id = ? AND workspace_key = ? AND repo = ? AND pr_number = ? AND head_sha != ? AND evidence_valid_for_head = 1`
        )
        .run(
          now,
          routine.routineId,
          routine.ownerId,
          routine.workspaceKey,
          params.event.repo.trim(),
          params.event.prNumber,
          params.event.headSha.trim()
        );
      invalidatedPriorHeadRuns = Number(inv.changes ?? 0);
    }

    db.prepare(
      "INSERT INTO routine_deliveries (delivery_key, routine_id, owner_id, workspace_key, delivery_id, received_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(deliveryKey, routine.routineId, routine.ownerId, routine.workspaceKey, params.event.deliveryId.trim(), now);

    const runId = `rrun_${crypto.randomBytes(6).toString("hex")}`;
    db.prepare(
      `INSERT INTO routine_runs
       (run_id, routine_id, owner_id, workspace_key, logical_key, delivery_id, repo, pr_number, head_sha, status, evidence_valid_for_head, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 1, ?, ?)`
    ).run(
      runId,
      routine.routineId,
      routine.ownerId,
      routine.workspaceKey,
      logicalKey,
      params.event.deliveryId.trim(),
      params.event.repo.trim(),
      params.event.prNumber ?? null,
      params.event.headSha.trim(),
      now,
      now
    );
    db.exec("COMMIT");

    const runRow = db.prepare("SELECT * FROM routine_runs WHERE run_id = ?").get(runId)!;
    return {
      ok: true,
      created: true,
      deduplicated: false,
      run: mapRun(runRow),
      invalidatedPriorHeadRuns,
      grantedPermissions: [],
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

/**
 * Local read-only GitHub PR polling adapter (loopback HTTP safe) with persisted cursor,
 * HTTP 429 Retry-After handling, and bounded retry cap.
 */
export async function pollLocalReadOnlyPrAdapter(params: {
  endpointUrl: string;
  ownerId: string;
  workspaceRoot: string;
  adapterName?: string;
  maxRetries?: number;
  nowMs?: number;
  commitCursorAfterAck?: boolean;
  baseDataDir?: string;
}): Promise<AdapterPollResult> {
  const parsed = new URL(params.endpointUrl);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    return {
      ok: false,
      rateLimited: false,
      retryAfterMs: null,
      cursor: null,
      events: [],
      permanentFailure: true,
      error: "Non-loopback adapter endpoint blocked in local test mode.",
    };
  }

  const db = ensureRoutineSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const adapterName = params.adapterName ?? "github_pr_readonly";
  const cursorKey = `${params.ownerId.trim()}:${workspaceKey}:${adapterName}`;
  const now = params.nowMs ?? Date.now();
  const maxRetries = params.maxRetries ?? 3;

  const existing = db
    .prepare("SELECT * FROM routine_cursors WHERE cursor_key = ?")
    .get(cursorKey);
  const prevCursor = existing ? String(existing.cursor_value ?? "0") : "0";
  const prevRetries = existing ? Number(existing.retry_count ?? 0) : 0;

  if (prevRetries >= maxRetries) {
    return {
      ok: false,
      rateLimited: false,
      retryAfterMs: null,
      cursor: prevCursor,
      events: [],
      permanentFailure: true,
      error: `Retry limit (${maxRetries}) reached; stopped polling.`,
    };
  }

  parsed.searchParams.set("cursor", prevCursor);
  const resp = await fetch(parsed.toString(), { method: "GET" });
  if (resp.status === 429) {
    const retrySec = Number(resp.headers.get("retry-after") ?? "5") || 5;
    const retryAfterMs = retrySec * 1000;
    const nextRetries = prevRetries + 1;
    db.prepare(
      `INSERT OR REPLACE INTO routine_cursors
       (cursor_key, owner_id, workspace_key, adapter_name, cursor_value, retry_count, retry_after_until_ms, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(cursorKey, params.ownerId.trim(), workspaceKey, adapterName, prevCursor, nextRetries, now + retryAfterMs, now);
    return {
      ok: false,
      rateLimited: true,
      retryAfterMs,
      cursor: prevCursor,
      events: [],
      permanentFailure: nextRetries >= maxRetries,
      error: `Rate limited (429); retry after ${retrySec}s.`,
    };
  }

  if (!resp.ok) {
    return {
      ok: false,
      rateLimited: false,
      retryAfterMs: null,
      cursor: prevCursor,
      events: [],
      error: `Adapter HTTP ${resp.status}`,
    };
  }

  const data = (await resp.json()) as {
    nextCursor?: string;
    events?: IncomingRoutineEvent[];
  };
  const nextCursor = String(data.nextCursor ?? prevCursor);

  // If simulating crash-before-ack (`commitCursorAfterAck === false`), keep old cursor so restart recovers cleanly!
  if (params.commitCursorAfterAck !== false) {
    db.prepare(
      `INSERT OR REPLACE INTO routine_cursors
       (cursor_key, owner_id, workspace_key, adapter_name, cursor_value, retry_count, retry_after_until_ms, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, NULL, ?)`
    ).run(cursorKey, params.ownerId.trim(), workspaceKey, adapterName, nextCursor, now);
  }

  return {
    ok: true,
    rateLimited: false,
    retryAfterMs: null,
    cursor: params.commitCursorAfterAck === false ? prevCursor : nextCursor,
    events: Array.isArray(data.events) ? data.events : [],
  };
}

/**
 * Computes bounded missed scheduled slots (e.g. across DST fall-back repeated hour or long sleep).
 * Default `skip` yields 0 catch-up slots; `catch_up_one` yields at most 1 canonical slot even if 3+ missed.
 */
export function resolveMissedRoutineSlots(params: {
  missedCanonicalSlots: string[];
  policy: MissedRunPolicy;
}): string[] {
  const unique = Array.from(new Set(params.missedCanonicalSlots.filter(Boolean)));
  if (unique.length === 0) return [];
  if (params.policy === "skip") return [];
  return [unique[unique.length - 1]];
}
