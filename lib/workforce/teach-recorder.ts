import "server-only";

import crypto from "node:crypto";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { redactSecrets } from "@/lib/secret-mask";

export type TeachSessionState = "idle" | "recording" | "paused" | "cancelled" | "saved";

export type AllowedTeachEventTool =
  | "git_status"
  | "run_verification"
  | "review_diff"
  | "draft_patch"
  | "read_file";

const ALLOWED_TEACH_TOOLS = new Set<string>([
  "git_status",
  "run_verification",
  "review_diff",
  "draft_patch",
  "read_file",
]);

export interface TeachStepDraft {
  stepId: string;
  order: number;
  tool: AllowedTeachEventTool;
  title: string;
  params: Record<string, string>;
  precondition: string;
  passCondition: string;
  failureBranch: "stop_and_report" | "request_review";
  requiresApproval: boolean;
  reproducible: boolean;
  artifactRefId: string | null;
}

export interface TeachWorkflowDraftRecord {
  lessonId: string;
  ownerId: string;
  workspaceKey: string;
  title: string;
  state: "draft";
  activeInSkillMatcher: false;
  parameters: string[];
  steps: TeachStepDraft[];
  redactionCount: number;
  createdAt: number;
  updatedAt: number;
}

interface ActiveTeachSessionBuffer {
  sessionId: string;
  ownerId: string;
  workspaceKey: string;
  workspaceRoot: string;
  state: "recording" | "paused";
  extraSecrets: string[];
  steps: TeachStepDraft[];
  redactionCount: number;
  startedAt: number;
}

const gTeach = globalThis as unknown as {
  __bitterActiveTeachSessions?: Map<string, ActiveTeachSessionBuffer>;
};
if (!gTeach.__bitterActiveTeachSessions) {
  gTeach.__bitterActiveTeachSessions = new Map();
}

function ensureTeachSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS teach_workflow_drafts (
      lesson_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      title TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'draft',
      parameters_json TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      redaction_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_teach_drafts_scope
      ON teach_workflow_drafts(owner_id, workspace_key, updated_at DESC);
  `);
  return db;
}

function mapDraft(row: Record<string, unknown>): TeachWorkflowDraftRecord {
  return {
    lessonId: String(row.lesson_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    title: String(row.title ?? ""),
    state: "draft",
    activeInSkillMatcher: false,
    parameters: JSON.parse(String(row.parameters_json ?? "[]")) as string[],
    steps: JSON.parse(String(row.steps_json ?? "[]")) as TeachStepDraft[],
    redactionCount: Number(row.redaction_count ?? 0),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function sessionKey(ownerId: string): string {
  return ownerId.trim();
}

function parameterizeValue(
  key: string,
  val: string,
  workspaceRoot: string
): { value: string; paramName?: string } {
  const lower = key.toLowerCase();
  if (lower.includes("branch")) return { value: "{{branch}}", paramName: "branch" };
  if (
    lower === "pr" ||
    lower.includes("pr_number") ||
    lower.includes("prnumber") ||
    lower.includes("prid")
  ) {
    return { value: "{{prNumber}}", paramName: "prNumber" };
  }
  if (lower === "path" || lower.includes("file")) {
    const resolved = path.resolve(workspaceRoot);
    const normalized = val.replace(/\\/g, "/");
    const rootNorm = resolved.replace(/\\/g, "/");
    if (normalized.startsWith(rootNorm)) {
      return { value: "{{targetFile}}", paramName: "targetFile" };
    }
    return { value: "{{targetFile}}", paramName: "targetFile" };
  }
  return { value: val };
}

/**
 * Starts an explicit opt-in demonstration recording session (default is always OFF).
 * Never captures OS screen, keyboard, clipboard, or other applications.
 */
export function startTeachRecording(params: {
  ownerId: string;
  workspaceRoot: string;
  extraSecrets?: string[];
  nowMs?: number;
}): { sessionId: string; state: "recording"; workspaceKey: string } {
  const workspaceRoot = path.resolve(params.workspaceRoot);
  const workspaceKey = computeCanonicalWorkspaceKey(workspaceRoot);
  const sessionId = `teach_${crypto.randomBytes(6).toString("hex")}`;
  gTeach.__bitterActiveTeachSessions!.set(sessionKey(params.ownerId), {
    sessionId,
    ownerId: params.ownerId.trim(),
    workspaceKey,
    workspaceRoot,
    state: "recording",
    extraSecrets: params.extraSecrets ?? [],
    steps: [],
    redactionCount: 0,
    startedAt: params.nowMs ?? Date.now(),
  });
  return { sessionId, state: "recording", workspaceKey };
}

export function getTeachRecordingStatus(ownerId: string): {
  active: boolean;
  state: TeachSessionState;
  sessionId: string | null;
  workspaceKey: string | null;
  stepCount: number;
} {
  const buf = gTeach.__bitterActiveTeachSessions!.get(sessionKey(ownerId));
  if (!buf) {
    return { active: false, state: "idle", sessionId: null, workspaceKey: null, stepCount: 0 };
  }
  return {
    active: buf.state === "recording",
    state: buf.state,
    sessionId: buf.sessionId,
    workspaceKey: buf.workspaceKey,
    stepCount: buf.steps.length,
  };
}

export function pauseTeachRecording(ownerId: string): boolean {
  const buf = gTeach.__bitterActiveTeachSessions!.get(sessionKey(ownerId));
  if (!buf || buf.state !== "recording") return false;
  buf.state = "paused";
  return true;
}

export function resumeTeachRecording(ownerId: string): boolean {
  const buf = gTeach.__bitterActiveTeachSessions!.get(sessionKey(ownerId));
  if (!buf || buf.state !== "paused") return false;
  buf.state = "recording";
  return true;
}

/**
 * Cancels recording and wipes all ephemeral session buffer data immediately.
 */
export function cancelTeachRecording(ownerId: string): boolean {
  return gTeach.__bitterActiveTeachSessions!.delete(sessionKey(ownerId));
}

/**
 * Simulates process restart: all active in-memory listeners are cleared so recording starts OFF.
 */
export function resetTeachListenersOnRestart(): void {
  gTeach.__bitterActiveTeachSessions!.clear();
}

/**
 * Auto-stops and clears active recording whenever the user switches workspaces.
 */
export function notifyTeachWorkspaceSwitch(params: {
  ownerId: string;
  nextWorkspaceRoot: string;
}): { stoppedBySwitch: boolean } {
  const buf = gTeach.__bitterActiveTeachSessions!.get(sessionKey(params.ownerId));
  if (!buf) return { stoppedBySwitch: false };
  const nextKey = computeCanonicalWorkspaceKey(path.resolve(params.nextWorkspaceRoot));
  if (nextKey !== buf.workspaceKey) {
    gTeach.__bitterActiveTeachSessions!.delete(sessionKey(params.ownerId));
    return { stoppedBySwitch: true };
  }
  return { stoppedBySwitch: false };
}

/**
 * Records a structured Bitter tool event ONLY when recording is actively ON (never while paused),
 * enforcing tool allowlist, field allowlist, and secret redaction BEFORE buffering.
 */
export function recordTeachToolEvent(params: {
  ownerId: string;
  workspaceRoot: string;
  tool: string;
  title?: string;
  args?: Record<string, unknown>;
  outputPreview?: string;
  passCondition?: string;
  requiresApproval?: boolean;
  artifactRefId?: string | null;
}): { recorded: boolean; reason?: string; step?: TeachStepDraft } {
  const buf = gTeach.__bitterActiveTeachSessions!.get(sessionKey(params.ownerId));
  if (!buf) return { recorded: false, reason: "recording_off" };
  if (buf.state === "paused") return { recorded: false, reason: "recording_paused" };

  const wk = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  if (wk !== buf.workspaceKey) {
    // Workspace mismatch auto-stops recording!
    gTeach.__bitterActiveTeachSessions!.delete(sessionKey(params.ownerId));
    return { recorded: false, reason: "workspace_switched_auto_stop" };
  }

  if (!ALLOWED_TEACH_TOOLS.has(params.tool)) {
    return { recorded: false, reason: "tool_not_in_allowlist" };
  }

  const sanitizedParams: Record<string, string> = {};
  let redactions = 0;
  const allowKeys = new Set(["branch", "path", "file", "command", "kind", "pr", "prNumber", "mode"]);
  for (const [k, v] of Object.entries(params.args ?? {})) {
    if (!allowKeys.has(k)) continue;
    const raw = String(v ?? "");
    const redacted = redactSecrets(raw, buf.extraSecrets);
    if (redacted !== raw) redactions += 1;
    const param = parameterizeValue(k, redacted, buf.workspaceRoot);
    sanitizedParams[k] = param.value;
  }

  if (params.outputPreview) {
    const redactedOut = redactSecrets(params.outputPreview, buf.extraSecrets);
    if (redactedOut !== params.outputPreview) redactions += 1;
  }

  const rawTitle = params.title || `${params.tool} step`;
  const cleanTitle = redactSecrets(rawTitle, buf.extraSecrets).slice(0, 140);
  if (cleanTitle !== rawTitle) redactions += 1;

  const step: TeachStepDraft = {
    stepId: `tstep_${crypto.randomBytes(4).toString("hex")}`,
    order: buf.steps.length + 1,
    tool: params.tool as AllowedTeachEventTool,
    title: cleanTitle,
    params: sanitizedParams,
    precondition:
      params.tool === "draft_patch"
        ? "tests_must_pass_before_draft"
        : "workspace_scoped_read_or_verify",
    passCondition:
      params.passCondition ||
      (params.tool === "run_verification" ? "exit_code_zero_with_active_tests" : "step_completed"),
    failureBranch: "stop_and_report",
    requiresApproval: Boolean(params.requiresApproval || params.tool === "draft_patch"),
    reproducible: true,
    artifactRefId: params.artifactRefId ?? null,
  };

  buf.steps.push(step);
  buf.redactionCount += redactions;
  return { recorded: true, step };
}

/**
 * Finishes the session and saves a sanitized, parameterized DRAFT only (NEVER auto-enabled in skill matcher,
 * NEVER sends or applies any draft externally).
 */
export function finishAndSaveTeachDraft(params: {
  ownerId: string;
  title: string;
  orderedStepIds?: string[];
  stepEdits?: Record<string, Partial<Pick<TeachStepDraft, "passCondition" | "precondition" | "requiresApproval">>>;
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; draft: TeachWorkflowDraftRecord } | { ok: false; error: string } {
  const buf = gTeach.__bitterActiveTeachSessions!.get(sessionKey(params.ownerId));
  if (!buf) return { ok: false, error: "No active teach recording session." };
  if (buf.steps.length === 0) {
    gTeach.__bitterActiveTeachSessions!.delete(sessionKey(params.ownerId));
    return { ok: false, error: "Cannot save empty demonstration draft." };
  }

  let steps = [...buf.steps];
  if (Array.isArray(params.orderedStepIds) && params.orderedStepIds.length > 0) {
    const byId = new Map(steps.map((s) => [s.stepId, s]));
    const reordered: TeachStepDraft[] = [];
    for (const id of params.orderedStepIds) {
      const found = byId.get(id);
      if (found) reordered.push(found);
    }
    if (reordered.length > 0) steps = reordered;
  }

  steps = steps.map((s, idx) => {
    const edit = params.stepEdits?.[s.stepId];
    return {
      ...s,
      order: idx + 1,
      ...(edit?.passCondition ? { passCondition: redactSecrets(edit.passCondition, buf.extraSecrets) } : {}),
      ...(edit?.precondition ? { precondition: redactSecrets(edit.precondition, buf.extraSecrets) } : {}),
      ...(typeof edit?.requiresApproval === "boolean"
        ? { requiresApproval: edit.requiresApproval }
        : {}),
    };
  });

  const paramNames = new Set<string>();
  for (const s of steps) {
    for (const v of Object.values(s.params)) {
      const m = v.match(/\{\{([a-zA-Z0-9_]+)\}\}/);
      if (m) paramNames.add(m[1]);
    }
  }

  const db = ensureTeachSchema(params.baseDataDir);
  const now = params.nowMs ?? Date.now();
  const lessonId = `lesson_${crypto.randomBytes(6).toString("hex")}`;
  const cleanTitle = redactSecrets(params.title.trim() || "Recorded Workflow Draft", buf.extraSecrets).slice(0, 140);

  db.prepare(
    `INSERT INTO teach_workflow_drafts
     (lesson_id, owner_id, workspace_key, title, state, parameters_json, steps_json, redaction_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`
  ).run(
    lessonId,
    buf.ownerId,
    buf.workspaceKey,
    cleanTitle,
    JSON.stringify(Array.from(paramNames).sort()),
    JSON.stringify(steps),
    buf.redactionCount,
    now,
    now
  );

  // Clear live recording buffer once saved
  gTeach.__bitterActiveTeachSessions!.delete(sessionKey(params.ownerId));
  const row = db.prepare("SELECT * FROM teach_workflow_drafts WHERE lesson_id = ?").get(lessonId)!;
  return { ok: true, draft: mapDraft(row) };
}

export function listTeachDrafts(params: {
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): TeachWorkflowDraftRecord[] {
  const db = ensureTeachSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  return db
    .prepare(
      "SELECT * FROM teach_workflow_drafts WHERE owner_id = ? AND workspace_key = ? ORDER BY updated_at DESC"
    )
    .all(params.ownerId.trim(), workspaceKey)
    .map(mapDraft);
}

export function getTeachDraft(params: {
  lessonId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): TeachWorkflowDraftRecord | null {
  const db = ensureTeachSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare(
      "SELECT * FROM teach_workflow_drafts WHERE lesson_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .get(params.lessonId, params.ownerId.trim(), workspaceKey);
  return row ? mapDraft(row) : null;
}
