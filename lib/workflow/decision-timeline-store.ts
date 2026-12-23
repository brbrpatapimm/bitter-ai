import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  applyTimelineGapSync,
  filterTimelineCommand,
  maskTimelineSensitiveText,
  type DecisionTimelineEvent,
  type DecisionTimelineSnapshot,
  type TimelineEventKind,
  type TimelineEventSource,
  type TimelineEvidenceRef,
} from "@/lib/workflow/decision-timeline";

function ensureTimelineSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS decision_timeline_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      run_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      task_id TEXT,
      attempt INTEGER NOT NULL DEFAULT 1,
      server_seq INTEGER NOT NULL,
      cause_id TEXT,
      kind TEXT NOT NULL,
      stage TEXT NOT NULL,
      reason_code TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      model_actual TEXT,
      summary TEXT NOT NULL,
      command_filtered TEXT,
      changed_files_json TEXT NOT NULL DEFAULT '[]',
      evidence_refs_json TEXT NOT NULL DEFAULT '[]',
      UNIQUE(owner_id, workspace_key, run_id, event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_timeline_lookup
      ON decision_timeline_events (owner_id, workspace_key, run_id, server_seq ASC);
  `);
  const cols = new Set(
    (db.prepare("PRAGMA table_info(decision_timeline_events)").all() as Array<{ name?: string }>).map(
      (c) => String(c.name ?? "")
    )
  );
  if (!cols.has("parent_task_id")) {
    db.exec("ALTER TABLE decision_timeline_events ADD COLUMN parent_task_id TEXT");
  }
  if (!cols.has("generation")) {
    db.exec("ALTER TABLE decision_timeline_events ADD COLUMN generation INTEGER NOT NULL DEFAULT 1");
  }
  if (!cols.has("source")) {
    db.exec("ALTER TABLE decision_timeline_events ADD COLUMN source TEXT NOT NULL DEFAULT 'server_producer'");
  }
  return db;
}

function mapRow(row: Record<string, unknown>, workspaceKey: string): DecisionTimelineEvent {
  return {
    eventId: String(row.event_id ?? ""),
    runId: String(row.run_id ?? ""),
    taskId: row.task_id == null ? null : String(row.task_id),
    parentTaskId: row.parent_task_id == null ? null : String(row.parent_task_id),
    workspaceId: workspaceKey,
    attempt: Number(row.attempt ?? 1),
    generation: Number(row.generation ?? 1),
    serverSeq: Number(row.server_seq ?? 1),
    causeId: row.cause_id == null ? null : String(row.cause_id),
    kind: String(row.kind ?? "progress") as TimelineEventKind,
    stage: String(row.stage ?? "general"),
    reasonCode: String(row.reason_code ?? "event"),
    timestamp: Number(row.timestamp_ms ?? 0),
    modelActual: row.model_actual == null ? null : String(row.model_actual),
    summary: String(row.summary ?? ""),
    commandFiltered: row.command_filtered == null ? null : String(row.command_filtered),
    changedFiles: JSON.parse(String(row.changed_files_json ?? "[]")) as string[],
    evidenceRefs: JSON.parse(String(row.evidence_refs_json ?? "[]")) as TimelineEvidenceRef[],
    source: row.source === "api_ingestion" ? "api_ingestion" : "server_producer",
  };
}

export function appendDecisionTimelineEvent(params: {
  ownerId: string;
  workspaceRoot: string;
  runId: string;
  eventId?: string;
  taskId?: string | null;
  parentTaskId?: string | null;
  attempt?: number;
  generation?: number;
  causeId?: string | null;
  kind: TimelineEventKind;
  stage: string;
  reasonCode: string;
  timestampMs?: number;
  modelActual?: string | null;
  summary: string;
  commandRaw?: string | null;
  changedFiles?: string[];
  evidenceRefs?: Array<Omit<TimelineEvidenceRef, "workspaceId" | "runId">>;
  source?: TimelineEventSource;
  baseDataDir?: string;
}): { ok: boolean; duplicate: boolean; rejectedTerminal?: boolean; event: DecisionTimelineEvent | null } {
  const db = ensureTimelineSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const runId = params.runId.trim();
  const eventId = params.eventId?.trim() || `evt_${crypto.randomBytes(6).toString("hex")}`;
  const attempt = Math.max(1, Math.floor(params.attempt ?? 1));
  const generation = Math.max(1, Math.floor(params.generation ?? 1));
  const source: TimelineEventSource = params.source === "api_ingestion" ? "api_ingestion" : "server_producer";
  const now = params.timestampMs ?? Date.now();

  const existing = db
    .prepare(
      "SELECT * FROM decision_timeline_events WHERE owner_id = ? AND workspace_key = ? AND run_id = ? AND event_id = ?"
    )
    .get(ownerId, workspaceKey, runId, eventId);
  if (existing) {
    return { ok: true, duplicate: true, event: mapRow(existing, workspaceKey) };
  }

  // Block stale non-terminal progress from reviving a terminal attempt
  const terminalKinds = new Set(["failed", "stopped", "completed"]);
  if (!terminalKinds.has(params.kind)) {
    const termRow = db
      .prepare(
        `SELECT MAX(attempt) AS max_term FROM decision_timeline_events
         WHERE owner_id = ? AND workspace_key = ? AND run_id = ? AND kind IN ('failed', 'stopped', 'completed')`
      )
      .get(ownerId, workspaceKey, runId);
    const maxTerm = termRow?.max_term == null ? null : Number(termRow.max_term);
    if (maxTerm !== null && attempt <= maxTerm) {
      return { ok: false, duplicate: false, rejectedTerminal: true, event: null };
    }
  }

  const seqRow = db
    .prepare(
      "SELECT COALESCE(MAX(server_seq), 0) AS max_seq FROM decision_timeline_events WHERE owner_id = ? AND workspace_key = ? AND run_id = ?"
    )
    .get(ownerId, workspaceKey, runId);
  const nextSeq = Number(seqRow?.max_seq ?? 0) + 1;

  const summary = maskTimelineSensitiveText(params.summary).slice(0, 260);
  const cmd = filterTimelineCommand(params.commandRaw);
  const changedFiles = (params.changedFiles ?? []).map((f) => maskTimelineSensitiveText(f).slice(0, 200));
  const evidenceRefs: TimelineEvidenceRef[] = (params.evidenceRefs ?? []).map((ev) => ({
    ...ev,
    label: maskTimelineSensitiveText(ev.label).slice(0, 100),
    workspaceId: workspaceKey,
    runId,
  }));

  db.prepare(
    `INSERT INTO decision_timeline_events
      (owner_id, workspace_key, run_id, event_id, task_id, parent_task_id, attempt, generation, server_seq, cause_id, kind, stage,
       reason_code, timestamp_ms, model_actual, summary, command_filtered, changed_files_json, evidence_refs_json, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ownerId,
    workspaceKey,
    runId,
    eventId,
    params.taskId ?? null,
    params.parentTaskId ?? null,
    attempt,
    generation,
    nextSeq,
    params.causeId ?? null,
    params.kind,
    maskTimelineSensitiveText(params.stage).slice(0, 48),
    params.reasonCode.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 64),
    now,
    params.modelActual ? maskTimelineSensitiveText(params.modelActual).slice(0, 96) : null,
    summary,
    cmd,
    JSON.stringify(changedFiles),
    JSON.stringify(evidenceRefs),
    source
  );

  const inserted = db
    .prepare(
      "SELECT * FROM decision_timeline_events WHERE owner_id = ? AND workspace_key = ? AND run_id = ? AND event_id = ?"
    )
    .get(ownerId, workspaceKey, runId, eventId)!;
  return { ok: true, duplicate: false, event: mapRow(inserted, workspaceKey) };
}

export function getDecisionTimelineSnapshot(params: {
  ownerId: string;
  workspaceRoot: string;
  runId: string;
  afterSeq?: number;
  baseDataDir?: string;
}): DecisionTimelineSnapshot {
  const db = ensureTimelineSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const runId = params.runId.trim();
  const afterSeq = Math.max(0, Math.floor(params.afterSeq ?? 0));

  const rows = db
    .prepare(
      `SELECT * FROM decision_timeline_events
       WHERE owner_id = ? AND workspace_key = ? AND run_id = ? AND server_seq > ?
       ORDER BY server_seq ASC`
    )
    .all(ownerId, workspaceKey, runId, afterSeq);

  const events = rows.map((r) => mapRow(r, workspaceKey));
  return applyTimelineGapSync({
    runId,
    workspaceId: workspaceKey,
    existing: [],
    incoming: events,
  });
}

export function listTimelineRunIds(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): string[] {
  const db = ensureTimelineSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const rows = db
    .prepare(
      `SELECT run_id, MAX(timestamp_ms) AS latest_ts, MAX(server_seq) AS latest_seq FROM decision_timeline_events
       WHERE owner_id = ? AND workspace_key = ?
       GROUP BY run_id
       ORDER BY latest_ts DESC, latest_seq DESC
       LIMIT 30`
    )
    .all(params.ownerId.trim(), workspaceKey);
  return rows.map((r) => String(r.run_id ?? "")).filter(Boolean);
}
