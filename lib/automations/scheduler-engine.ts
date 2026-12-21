import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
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

export type MissedRunPolicy = "skip" | "catch_up_one";

export type ScheduleOccurrenceState =
  | "claimed"
  | "running"
  | "awaiting_approval"
  | "completed"
  | "failed"
  | "stopped";

export interface SchedulePermissionSnapshot {
  allowedTools: string[];
  workspaceCwd: string | null;
  requiresApproval: boolean;
  maxCostUsd: number | null;
}

export interface ScheduleConfigLike {
  id: string;
  ownerId?: string;
  intervalMinutes: number;
  timezone?: string;
  enabled: boolean;
  paused?: boolean;
  createdAt: string;
  lastRunAt: string | null;
  missedRunPolicy?: MissedRunPolicy;
  requiresApproval?: boolean;
  workspaceCwd?: string;
  allowedTools?: string[];
  maxCostUsd?: number | null;
}

export interface ScheduleOccurrenceRecord {
  occurrenceKey: string;
  scheduleId: string;
  ownerId: string;
  scheduledForIso: string;
  timezone: string;
  jobId: string;
  state: ScheduleOccurrenceState;
  permissionSnapshot: SchedulePermissionSnapshot;
  claimedAt: number;
  finishedAt: number | null;
  error: string | null;
}

export const SCHEDULE_RUNTIME_SCOPE = "while_app_open" as const;

const gSchedDb = globalThis as unknown as {
  __bitterSchedulerDbs?: Map<string, SqliteDatabaseLike>;
};
if (!gSchedDb.__bitterSchedulerDbs) {
  gSchedDb.__bitterSchedulerDbs = new Map();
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
    // Fallback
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

function getSchedulerDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "automations");
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "scheduler.db");
}

function openSchedulerDb(baseDataDir?: string): SqliteDatabaseLike {
  const sqlite = loadSqlite();
  if (!sqlite) {
    throw new Error("SQLite scheduler store unavailable in this runtime.");
  }
  const dbPath = getSchedulerDbPath(baseDataDir);
  const pool = gSchedDb.__bitterSchedulerDbs!;
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 2500;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS automation_occurrences (
      occurrence_key TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      scheduled_for_iso TEXT NOT NULL,
      timezone TEXT NOT NULL,
      job_id TEXT NOT NULL,
      state TEXT NOT NULL,
      permission_snapshot_json TEXT NOT NULL,
      claimed_at INTEGER NOT NULL,
      finished_at INTEGER,
      error TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_auto_occ_schedule
      ON automation_occurrences(schedule_id, claimed_at DESC);
  `);

  pool.set(dbPath, db);
  return db;
}

export function closeSchedulerDb(baseDataDir?: string): void {
  const pool = gSchedDb.__bitterSchedulerDbs;
  if (!pool) return;
  if (!baseDataDir) {
    for (const [k, db] of pool.entries()) {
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
      pool.delete(k);
    }
    return;
  }
  const dbPath = getSchedulerDbPath(baseDataDir);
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

export function normalizeTimezone(tz?: string | null): string {
  const candidate = (tz || "UTC").trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(0);
    return candidate;
  } catch {
    return "UTC";
  }
}

export function formatZonedTimestamp(ms: number, timeZone: string): string {
  const tz = normalizeTimezone(timeZone);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "shortOffset",
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")} (${tz} ${get("timeZoneName")})`;
}

export function buildOccurrenceKey(params: {
  ownerId: string;
  scheduleId: string;
  scheduledForIso: string;
}): string {
  const owner = params.ownerId.trim() || "local";
  return `${owner}::${params.scheduleId.trim()}::${params.scheduledForIso.trim()}`;
}

/**
 * Evaluates due occurrence(s) for a schedule with bounded missed-run policy:
 * - `"skip"` returns at most 1 current slot if exactly due, skipping older missed slots.
 * - `"catch_up_one"` returns at most 1 missed slot (never unbounded backlog).
 * Always computes `nextRunAt` strictly in the future relative to `nowMs`.
 */
export function evaluateScheduleDue(params: {
  schedule: ScheduleConfigLike;
  nowMs: number;
}): {
  dueOccurrenceIso: string | null;
  missedSlotsCount: number;
  nextRunAtMs: number;
  nextRunLocalPreview: string;
  timezone: string;
} {
  const { schedule, nowMs } = params;
  const tz = normalizeTimezone(schedule.timezone);
  const intervalMs = Math.max(5, Math.min(10080, Math.round(schedule.intervalMinutes || 60))) * 60_000;
  const anchorMs = Date.parse(schedule.lastRunAt || schedule.createdAt);
  const safeAnchor = Number.isFinite(anchorMs) ? anchorMs : nowMs;

  if (!schedule.enabled || schedule.paused) {
    const futureSlot = safeAnchor + intervalMs > nowMs ? safeAnchor + intervalMs : nowMs + intervalMs;
    return {
      dueOccurrenceIso: null,
      missedSlotsCount: 0,
      nextRunAtMs: futureSlot,
      nextRunLocalPreview: formatZonedTimestamp(futureSlot, tz),
      timezone: tz,
    };
  }

  const elapsed = nowMs - safeAnchor;
  if (elapsed < intervalMs) {
    const nextRunAtMs = safeAnchor + intervalMs;
    return {
      dueOccurrenceIso: null,
      missedSlotsCount: 0,
      nextRunAtMs,
      nextRunLocalPreview: formatZonedTimestamp(nextRunAtMs, tz),
      timezone: tz,
    };
  }

  const totalDueSlots = Math.floor(elapsed / intervalMs);
  const latestDueSlotMs = safeAnchor + totalDueSlots * intervalMs;
  const missedSlotsCount = Math.max(0, totalDueSlots - 1);
  const policy: MissedRunPolicy = schedule.missedRunPolicy ?? "skip";

  // Both 'skip' and 'catch_up_one' fire at most ONE occurrence (bounded; zero unbounded backlog)
  // 'skip' skips missed slots when > 1 slot has elapsed beyond the grace window, advancing to next slot
  const graceWindowMs = Math.min(intervalMs / 2, 5 * 60_000);
  let dueOccurrenceIso: string | null = null;
  if (policy === "catch_up_one") {
    dueOccurrenceIso = new Date(latestDueSlotMs).toISOString();
  } else {
    // policy === "skip": fire if we are on the current due slot within grace window, or if totalDueSlots === 1
    if (totalDueSlots === 1 || nowMs - latestDueSlotMs <= graceWindowMs) {
      dueOccurrenceIso = new Date(latestDueSlotMs).toISOString();
    }
  }

  const nextRunAtMs = latestDueSlotMs + intervalMs;
  return {
    dueOccurrenceIso,
    missedSlotsCount,
    nextRunAtMs,
    nextRunLocalPreview: formatZonedTimestamp(nextRunAtMs, tz),
    timezone: tz,
  };
}

export function previewUpcomingRuns(params: {
  schedule: ScheduleConfigLike;
  nowMs: number;
  count?: number;
}): Array<{ utcIso: string; localFormatted: string }> {
  const count = Math.max(1, Math.min(10, params.count ?? 3));
  const tz = normalizeTimezone(params.schedule.timezone);
  const intervalMs =
    Math.max(5, Math.min(10080, Math.round(params.schedule.intervalMinutes || 60))) * 60_000;
  const evalRes = evaluateScheduleDue({ schedule: params.schedule, nowMs: params.nowMs });
  const firstMs = evalRes.dueOccurrenceIso
    ? Date.parse(evalRes.dueOccurrenceIso)
    : evalRes.nextRunAtMs;

  const previews: Array<{ utcIso: string; localFormatted: string }> = [];
  for (let i = 0; i < count; i++) {
    const slotMs = firstMs + i * intervalMs;
    previews.push({
      utcIso: new Date(slotMs).toISOString(),
      localFormatted: formatZonedTimestamp(slotMs, tz),
    });
  }
  return previews;
}

function mapOccurrenceRow(row: Record<string, unknown>): ScheduleOccurrenceRecord {
  let snapshot: SchedulePermissionSnapshot = {
    allowedTools: [],
    workspaceCwd: null,
    requiresApproval: false,
    maxCostUsd: null,
  };
  try {
    const parsed = JSON.parse(String(row.permission_snapshot_json ?? "{}")) as Partial<SchedulePermissionSnapshot>;
    snapshot = {
      allowedTools: Array.isArray(parsed.allowedTools) ? parsed.allowedTools.map(String) : [],
      workspaceCwd: typeof parsed.workspaceCwd === "string" ? parsed.workspaceCwd : null,
      requiresApproval: Boolean(parsed.requiresApproval),
      maxCostUsd: typeof parsed.maxCostUsd === "number" ? parsed.maxCostUsd : null,
    };
  } catch {
    // keep default
  }
  return {
    occurrenceKey: String(row.occurrence_key ?? ""),
    scheduleId: String(row.schedule_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    scheduledForIso: String(row.scheduled_for_iso ?? ""),
    timezone: String(row.timezone ?? "UTC"),
    jobId: String(row.job_id ?? ""),
    state: String(row.state ?? "claimed") as ScheduleOccurrenceState,
    permissionSnapshot: snapshot,
    claimedAt: Number(row.claimed_at ?? 0),
    finishedAt: row.finished_at !== null && row.finished_at !== undefined ? Number(row.finished_at) : null,
    error: row.error ? String(row.error) : null,
  };
}

/**
 * Atomically claims a `(ownerId, scheduleId, scheduledForIso)` occurrence in SQLite
 * so two open tabs or two processes never launch duplicate jobs for the same slot.
 * Captures an immutable `permissionSnapshot` at claim time so later schedule edits
 * cannot silently alter an already-running job's permissions.
 */
export function claimScheduleOccurrence(params: {
  schedule: ScheduleConfigLike;
  ownerId: string;
  scheduledForIso: string;
  nowMs?: number;
  baseDataDir?: string;
}): {
  claimed: boolean;
  reason?: string;
  occurrence: ScheduleOccurrenceRecord;
} {
  const db = openSchedulerDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const tz = normalizeTimezone(params.schedule.timezone);
  const occurrenceKey = buildOccurrenceKey({
    ownerId: params.ownerId,
    scheduleId: params.schedule.id,
    scheduledForIso: params.scheduledForIso,
  });

  const snapshot: SchedulePermissionSnapshot = {
    allowedTools: [...(params.schedule.allowedTools ?? [])],
    workspaceCwd: params.schedule.workspaceCwd ?? null,
    requiresApproval: Boolean(params.schedule.requiresApproval),
    maxCostUsd:
      typeof params.schedule.maxCostUsd === "number" ? params.schedule.maxCostUsd : null,
  };
  const initialState: ScheduleOccurrenceState = snapshot.requiresApproval
    ? "awaiting_approval"
    : "running";
  const jobId = `schedjob_${crypto.randomBytes(6).toString("hex")}`;

  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db
      .prepare("SELECT * FROM automation_occurrences WHERE occurrence_key = ?")
      .get(occurrenceKey);
    if (existing) {
      db.exec("ROLLBACK");
      return {
        claimed: false,
        reason: "Occurrence already claimed by another tab or process.",
        occurrence: mapOccurrenceRow(existing),
      };
    }

    db.prepare(
      `INSERT INTO automation_occurrences
       (occurrence_key, schedule_id, owner_id, scheduled_for_iso, timezone, job_id, state, permission_snapshot_json, claimed_at, finished_at, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
    ).run(
      occurrenceKey,
      params.schedule.id,
      params.ownerId,
      params.scheduledForIso,
      tz,
      jobId,
      initialState,
      JSON.stringify(snapshot),
      now
    );
    db.exec("COMMIT");

    const inserted = db
      .prepare("SELECT * FROM automation_occurrences WHERE occurrence_key = ?")
      .get(occurrenceKey)!;
    return {
      claimed: true,
      occurrence: mapOccurrenceRow(inserted),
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

export function updateScheduleOccurrenceState(params: {
  occurrenceKey: string;
  state: ScheduleOccurrenceState;
  error?: string | null;
  nowMs?: number;
  baseDataDir?: string;
}): ScheduleOccurrenceRecord | null {
  const db = openSchedulerDb(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const isTerminal =
    params.state === "completed" || params.state === "failed" || params.state === "stopped";
  db.prepare(
    `UPDATE automation_occurrences
     SET state = ?,
         finished_at = CASE WHEN ? = 1 THEN COALESCE(finished_at, ?) ELSE finished_at END,
         error = ?
     WHERE occurrence_key = ?`
  ).run(params.state, isTerminal ? 1 : 0, now, params.error ?? null, params.occurrenceKey);
  const row = db
    .prepare("SELECT * FROM automation_occurrences WHERE occurrence_key = ?")
    .get(params.occurrenceKey);
  return row ? mapOccurrenceRow(row) : null;
}

export function listScheduleOccurrences(
  scheduleId: string,
  baseDataDir?: string,
  limit = 20
): ScheduleOccurrenceRecord[] {
  const db = openSchedulerDb(baseDataDir);
  const rows = db
    .prepare(
      "SELECT * FROM automation_occurrences WHERE schedule_id = ? ORDER BY claimed_at DESC LIMIT ?"
    )
    .all(scheduleId, Math.max(1, Math.min(100, limit)));
  return rows.map(mapOccurrenceRow);
}
