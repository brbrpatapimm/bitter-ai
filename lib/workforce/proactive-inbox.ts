import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";

export type ProactiveSignalKind =
  | "ci_failed_active_sha"
  | "handoff_expired"
  | "heartbeat_stalled";

export type ProactiveSuggestionState =
  | "active"
  | "snoozed"
  | "dismissed"
  | "accepted"
  | "stale_closed";

export interface ProactiveSignalInput {
  signalKind: ProactiveSignalKind;
  targetRef: string;
  activeSha: string;
  evidenceSummary: string;
  impactSummary: string;
  proposedAction: string;
  requiredPermission: string;
  estimatedCostUsd?: number | null;
  jobStatus?: "running" | "awaiting_approval" | "failed" | "completed";
}

export interface ProactiveSuggestionRecord {
  suggestionId: string;
  ownerId: string;
  workspaceKey: string;
  coordinatorId: string;
  reasonCode: ProactiveSignalKind;
  dedupeKey: string;
  targetRef: string;
  activeSha: string;
  evidenceSummary: string;
  impactSummary: string;
  proposedAction: string;
  requiredPermission: string;
  estimatedCostUsd: number | null;
  occurrenceCount: number;
  state: ProactiveSuggestionState;
  snoozedUntil: number | null;
  firstSeenAt: number;
  lastSeenAt: number;
  updatedAt: number;
}

export interface ProactivePreferences {
  ownerId: string;
  workspaceKey: string;
  enabledAll: boolean;
  osNotificationsEnabled: boolean;
  disabledCategories: ProactiveSignalKind[];
  quietHoursStartHour: number | null;
  quietHoursEndHour: number | null;
  timezone: string;
  cooldownMs: number;
}

function ensureProactiveSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS proactive_preferences (
      pref_key TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      enabled_all INTEGER NOT NULL DEFAULT 1,
      os_notifications_enabled INTEGER NOT NULL DEFAULT 0,
      disabled_categories_json TEXT NOT NULL DEFAULT '[]',
      quiet_start_hour INTEGER,
      quiet_end_hour INTEGER,
      timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
      cooldown_ms INTEGER NOT NULL DEFAULT 300000,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS proactive_suggestions (
      suggestion_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      coordinator_id TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      dedupe_key TEXT NOT NULL UNIQUE,
      target_ref TEXT NOT NULL,
      active_sha TEXT NOT NULL,
      evidence_summary TEXT NOT NULL,
      impact_summary TEXT NOT NULL,
      proposed_action TEXT NOT NULL,
      required_permission TEXT NOT NULL,
      estimated_cost_usd REAL,
      occurrence_count INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'active',
      snoozed_until INTEGER,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_proactive_suggestions_scope
      ON proactive_suggestions(owner_id, workspace_key, state, updated_at DESC);
  `);
  return db;
}

function mapSuggestion(row: Record<string, unknown>): ProactiveSuggestionRecord {
  return {
    suggestionId: String(row.suggestion_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    coordinatorId: String(row.coordinator_id ?? "lead-coordinator"),
    reasonCode: String(row.reason_code ?? "ci_failed_active_sha") as ProactiveSignalKind,
    dedupeKey: String(row.dedupe_key ?? ""),
    targetRef: String(row.target_ref ?? ""),
    activeSha: String(row.active_sha ?? ""),
    evidenceSummary: String(row.evidence_summary ?? ""),
    impactSummary: String(row.impact_summary ?? ""),
    proposedAction: String(row.proposed_action ?? ""),
    requiredPermission: String(row.required_permission ?? ""),
    estimatedCostUsd:
      row.estimated_cost_usd !== null && row.estimated_cost_usd !== undefined
        ? Number(row.estimated_cost_usd)
        : null,
    occurrenceCount: Number(row.occurrence_count ?? 1),
    state: String(row.state ?? "active") as ProactiveSuggestionState,
    snoozedUntil:
      row.snoozed_until !== null && row.snoozed_until !== undefined
        ? Number(row.snoozed_until)
        : null,
    firstSeenAt: Number(row.first_seen_at ?? 0),
    lastSeenAt: Number(row.last_seen_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function getProactivePreferences(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): ProactivePreferences {
  const db = ensureProactiveSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const prefKey = `${params.ownerId.trim()}:${workspaceKey}`;
  const row = db
    .prepare("SELECT * FROM proactive_preferences WHERE pref_key = ?")
    .get(prefKey);
  if (!row) {
    return {
      ownerId: params.ownerId.trim(),
      workspaceKey,
      enabledAll: true,
      osNotificationsEnabled: false,
      disabledCategories: [],
      quietHoursStartHour: null,
      quietHoursEndHour: null,
      timezone: "Asia/Jakarta",
      cooldownMs: 5 * 60_000,
    };
  }
  return {
    ownerId: String(row.owner_id),
    workspaceKey: String(row.workspace_key),
    enabledAll: Number(row.enabled_all ?? 1) === 1,
    osNotificationsEnabled: Number(row.os_notifications_enabled ?? 0) === 1,
    disabledCategories: JSON.parse(String(row.disabled_categories_json ?? "[]")) as ProactiveSignalKind[],
    quietHoursStartHour:
      row.quiet_start_hour !== null && row.quiet_start_hour !== undefined
        ? Number(row.quiet_start_hour)
        : null,
    quietHoursEndHour:
      row.quiet_end_hour !== null && row.quiet_end_hour !== undefined
        ? Number(row.quiet_end_hour)
        : null,
    timezone: String(row.timezone ?? "Asia/Jakarta"),
    cooldownMs: Number(row.cooldown_ms ?? 300_000),
  };
}

export function updateProactivePreferences(params: {
  ownerId: string;
  workspaceRoot: string;
  patch: Partial<Omit<ProactivePreferences, "ownerId" | "workspaceKey">>;
  nowMs?: number;
  baseDataDir?: string;
}): ProactivePreferences {
  const current = getProactivePreferences(params);
  const next: ProactivePreferences = { ...current, ...params.patch };
  const db = ensureProactiveSchema(params.baseDataDir);
  const prefKey = `${next.ownerId}:${next.workspaceKey}`;
  db.prepare(
    `INSERT OR REPLACE INTO proactive_preferences
     (pref_key, owner_id, workspace_key, enabled_all, os_notifications_enabled, disabled_categories_json, quiet_start_hour, quiet_end_hour, timezone, cooldown_ms, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    prefKey,
    next.ownerId,
    next.workspaceKey,
    next.enabledAll ? 1 : 0,
    next.osNotificationsEnabled ? 1 : 0,
    JSON.stringify(Array.from(new Set(next.disabledCategories))),
    next.quietHoursStartHour,
    next.quietHoursEndHour,
    next.timezone,
    next.cooldownMs,
    params.nowMs ?? Date.now()
  );
  return next;
}

export function isInsideQuietHours(prefs: ProactivePreferences, nowMs: number): boolean {
  if (prefs.quietHoursStartHour === null || prefs.quietHoursEndHour === null) return false;
  const hourStr = new Intl.DateTimeFormat("en-US", {
    timeZone: prefs.timezone,
    hour: "2-digit",
    hour12: false,
  }).format(new Date(nowMs));
  const hour = Number(hourStr) % 24;
  const start = prefs.quietHoursStartHour;
  const end = prefs.quietHoursEndHour;
  if (start <= end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

/**
 * Evaluates a local verified signal via the single project coordinator.
 * - NEVER mislabels `awaiting_approval` jobs as `heartbeat_stalled`.
 * - Respects opt-out (`enabledAll`, `disabledCategories`) and quiet hours (suppressing notifications).
 * - Deduplicates repeated signals for the same `(owner, workspace, reasonCode, targetRef, activeSha)` into ONE card.
 * - NEVER creates a job or permission grant automatically!
 */
export function ingestProactiveSignal(params: {
  ownerId: string;
  workspaceRoot: string;
  coordinatorId?: string;
  signal: ProactiveSignalInput;
  nowMs?: number;
  baseDataDir?: string;
}):
  | {
      suppressed: false;
      notify: boolean;
      deduplicated: boolean;
      suggestion: ProactiveSuggestionRecord;
      autoExecutedJobs: 0;
    }
  | { suppressed: true; reason: string; autoExecutedJobs: 0 } {
  const now = params.nowMs ?? Date.now();
  const prefs = getProactivePreferences(params);

  // Distinguish awaiting_approval from stalled heartbeat!
  if (
    params.signal.signalKind === "heartbeat_stalled" &&
    params.signal.jobStatus === "awaiting_approval"
  ) {
    return { suppressed: true, reason: "awaiting_approval_not_stalled", autoExecutedJobs: 0 };
  }

  if (!prefs.enabledAll) {
    return { suppressed: true, reason: "proactive_disabled_all", autoExecutedJobs: 0 };
  }
  if (prefs.disabledCategories.includes(params.signal.signalKind)) {
    return { suppressed: true, reason: "category_disabled", autoExecutedJobs: 0 };
  }

  const db = ensureProactiveSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const dedupeKey = `${params.ownerId.trim()}:${workspaceKey}:${params.signal.signalKind}:${params.signal.targetRef.trim()}:${params.signal.activeSha.trim()}`;

  const existingRow = db
    .prepare("SELECT * FROM proactive_suggestions WHERE dedupe_key = ?")
    .get(dedupeKey);

  if (existingRow) {
    const existing = mapSuggestion(existingRow);
    // Respect user dismissal or active snooze window
    if (existing.state === "dismissed") {
      return { suppressed: true, reason: "already_dismissed", autoExecutedJobs: 0 };
    }
    if (existing.state === "snoozed" && existing.snoozedUntil && now < existing.snoozedUntil) {
      return { suppressed: true, reason: "snoozed", autoExecutedJobs: 0 };
    }
    db.prepare(
      `UPDATE proactive_suggestions
       SET occurrence_count = occurrence_count + 1,
           last_seen_at = ?,
           updated_at = ?
       WHERE suggestion_id = ?`
    ).run(now, now, existing.suggestionId);
    const updated = mapSuggestion(
      db
        .prepare("SELECT * FROM proactive_suggestions WHERE suggestion_id = ?")
        .get(existing.suggestionId)!
    );
    return {
      suppressed: false,
      notify: false,
      deduplicated: true,
      suggestion: updated,
      autoExecutedJobs: 0,
    };
  }

  const suggestionId = `sugg_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    `INSERT INTO proactive_suggestions
     (suggestion_id, owner_id, workspace_key, coordinator_id, reason_code, dedupe_key, target_ref, active_sha, evidence_summary, impact_summary, proposed_action, required_permission, estimated_cost_usd, occurrence_count, state, snoozed_until, first_seen_at, last_seen_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', NULL, ?, ?, ?)`
  ).run(
    suggestionId,
    params.ownerId.trim(),
    workspaceKey,
    (params.coordinatorId || "lead-coordinator").trim(),
    params.signal.signalKind,
    dedupeKey,
    params.signal.targetRef.trim(),
    params.signal.activeSha.trim(),
    redactSecrets(params.signal.evidenceSummary).slice(0, 400),
    redactSecrets(params.signal.impactSummary).slice(0, 300),
    redactSecrets(params.signal.proposedAction).slice(0, 240),
    params.signal.requiredPermission.trim(),
    params.signal.estimatedCostUsd ?? null,
    now,
    now,
    now
  );

  const created = mapSuggestion(
    db.prepare("SELECT * FROM proactive_suggestions WHERE suggestion_id = ?").get(suggestionId)!
  );
  const quiet = isInsideQuietHours(prefs, now);
  return {
    suppressed: false,
    notify: !quiet,
    deduplicated: false,
    suggestion: created,
    autoExecutedJobs: 0,
  };
}

export function snoozeSuggestion(params: {
  suggestionId: string;
  ownerId: string;
  workspaceRoot: string;
  snoozeUntilMs: number;
  nowMs?: number;
  baseDataDir?: string;
}): ProactiveSuggestionRecord | null {
  const db = ensureProactiveSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const res = db
    .prepare(
      `UPDATE proactive_suggestions
       SET state = 'snoozed', snoozed_until = ?, updated_at = ?
       WHERE suggestion_id = ? AND owner_id = ? AND workspace_key = ? AND state IN ('active', 'snoozed')`
    )
    .run(params.snoozeUntilMs, params.nowMs ?? Date.now(), params.suggestionId, params.ownerId.trim(), workspaceKey);
  if (Number(res.changes ?? 0) === 0) return null;
  return mapSuggestion(
    db.prepare("SELECT * FROM proactive_suggestions WHERE suggestion_id = ?").get(params.suggestionId)!
  );
}

export function dismissSuggestion(params: {
  suggestionId: string;
  ownerId: string;
  workspaceRoot: string;
  nowMs?: number;
  baseDataDir?: string;
}): ProactiveSuggestionRecord | null {
  const db = ensureProactiveSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const res = db
    .prepare(
      `UPDATE proactive_suggestions
       SET state = 'dismissed', updated_at = ?
       WHERE suggestion_id = ? AND owner_id = ? AND workspace_key = ?`
    )
    .run(params.nowMs ?? Date.now(), params.suggestionId, params.ownerId.trim(), workspaceKey);
  if (Number(res.changes ?? 0) === 0) return null;
  return mapSuggestion(
    db.prepare("SELECT * FROM proactive_suggestions WHERE suggestion_id = ?").get(params.suggestionId)!
  );
}

/** Auto-closes stale suggestions when live evidence is resolved (e.g. CI now green or SHA moved). */
export function closeStaleSuggestions(params: {
  ownerId: string;
  workspaceRoot: string;
  targetRef: string;
  resolvedReason: string;
  nowMs?: number;
  baseDataDir?: string;
}): number {
  const db = ensureProactiveSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const res = db
    .prepare(
      `UPDATE proactive_suggestions
       SET state = 'stale_closed', updated_at = ?
       WHERE owner_id = ? AND workspace_key = ? AND target_ref = ? AND state IN ('active', 'snoozed')`
    )
    .run(params.nowMs ?? Date.now(), params.ownerId.trim(), workspaceKey, params.targetRef.trim());
  return Number(res.changes ?? 0);
}

/**
 * Re-validates live facts & permissions when the user clicks "Run" on a suggestion card.
 * Rejects stale/closed/repaired evidence (e.g. click from an old browser tab) with 0 side effects!
 */
export function confirmAndRunSuggestion<T>(params: {
  suggestionId: string;
  ownerId: string;
  workspaceRoot: string;
  liveVerifyEvidenceStillValid: (s: ProactiveSuggestionRecord) => { valid: boolean; reason?: string };
  hasRequiredPermission: boolean;
  nowMs?: number;
  baseDataDir?: string;
  enqueueJobFn: (s: ProactiveSuggestionRecord) => T;
}):
  | { ok: true; suggestion: ProactiveSuggestionRecord; job: T }
  | { ok: false; status: number; code: string; error: string } {
  const db = ensureProactiveSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare(
      "SELECT * FROM proactive_suggestions WHERE suggestion_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .get(params.suggestionId, params.ownerId.trim(), workspaceKey);
  if (!row) return { ok: false, status: 404, code: "not_found", error: "Suggestion not found." };
  const suggestion = mapSuggestion(row);
  if (suggestion.state === "stale_closed" || suggestion.state === "dismissed" || suggestion.state === "accepted") {
    return {
      ok: false,
      status: 409,
      code: "suggestion_not_actionable",
      error: `Suggestion is already ${suggestion.state}.`,
    };
  }
  const liveCheck = params.liveVerifyEvidenceStillValid(suggestion);
  if (!liveCheck.valid) {
    db.prepare(
      "UPDATE proactive_suggestions SET state = 'stale_closed', updated_at = ? WHERE suggestion_id = ?"
    ).run(params.nowMs ?? Date.now(), suggestion.suggestionId);
    return {
      ok: false,
      status: 409,
      code: "stale_evidence_closed",
      error: liveCheck.reason || "Underlying evidence is no longer valid; suggestion closed.",
    };
  }
  if (!params.hasRequiredPermission) {
    return {
      ok: false,
      status: 403,
      code: "permission_required",
      error: `Missing required permission "${suggestion.requiredPermission}".`,
    };
  }

  // Atomic transition active/snoozed -> accepted so double-click only enqueues ONE job!
  const upd = db
    .prepare(
      `UPDATE proactive_suggestions
       SET state = 'accepted', updated_at = ?
       WHERE suggestion_id = ? AND state IN ('active', 'snoozed')`
    )
    .run(params.nowMs ?? Date.now(), suggestion.suggestionId);
  if (Number(upd.changes ?? 0) !== 1) {
    return { ok: false, status: 409, code: "already_accepted", error: "Suggestion already accepted." };
  }

  const job = params.enqueueJobFn(suggestion);
  const finalRow = db
    .prepare("SELECT * FROM proactive_suggestions WHERE suggestion_id = ?")
    .get(suggestion.suggestionId)!;
  return { ok: true, suggestion: mapSuggestion(finalRow), job };
}

export function listProactiveSuggestions(params: {
  ownerId: string;
  workspaceRoot: string;
  includeClosed?: boolean;
  baseDataDir?: string;
}): ProactiveSuggestionRecord[] {
  const db = ensureProactiveSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const sql = params.includeClosed
    ? "SELECT * FROM proactive_suggestions WHERE owner_id = ? AND workspace_key = ? ORDER BY updated_at DESC"
    : "SELECT * FROM proactive_suggestions WHERE owner_id = ? AND workspace_key = ? AND state IN ('active', 'snoozed') ORDER BY updated_at DESC";
  return db.prepare(sql).all(params.ownerId.trim(), workspaceKey).map(mapSuggestion);
}
