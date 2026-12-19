import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { getBitterDataDir } from "@/lib/mcp-store";
import type {
  EngineeringTaskData,
  EngineeringTaskPriority,
  EngineeringTaskStatus,
  WorkflowAutonomy,
  WorkflowPreset,
  WorkflowReviewFinding,
  WorkflowRunData,
  WorkflowRunStatus,
  WorkflowStageHandoff,
  WorkflowStageRun,
  WorkflowStageStatus,
} from "@/lib/types";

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

export const MAX_TASK_TITLE_CHARS = 180;
export const MAX_TASK_DESC_CHARS = 12_000;
export const MAX_WORKFLOW_PROMPT_CHARS = 16_000;
export const VALID_WORKFLOW_PRESETS = new Set<WorkflowPreset>([
  "build_review_verify",
  "plan_build_review",
  "parallel_slices",
  "deep_audit",
]);
export const VALID_TASK_STATUSES = new Set<EngineeringTaskStatus>([
  "backlog",
  "in_progress",
  "in_review",
  "done",
  "blocked",
]);
export const VALID_TASK_PRIORITIES = new Set<EngineeringTaskPriority>(["p0", "p1", "p2"]);
export const VALID_AUTONOMY_MODES = new Set<WorkflowAutonomy>([
  "semi_auto",
  "full_auto",
  "manual",
]);

const gEngDb = globalThis as unknown as {
  __bitterEngineeringDbs?: Map<string, SqliteDatabaseLike>;
  __bitterEngineeringRecovered?: Set<string>;
};
if (!gEngDb.__bitterEngineeringDbs) {
  gEngDb.__bitterEngineeringDbs = new Map();
}
if (!gEngDb.__bitterEngineeringRecovered) {
  gEngDb.__bitterEngineeringRecovered = new Set();
}

let cachedSqliteMod: SqliteModuleLike | null | undefined;

function loadNodeSqlite(): SqliteModuleLike | null {
  if (cachedSqliteMod !== undefined) return cachedSqliteMod;
  try {
    const getBuiltin = (
      process as unknown as { getBuiltinModule?: (id: string) => unknown }
    ).getBuiltinModule;
    if (typeof getBuiltin === "function") {
      const builtin = getBuiltin("node:sqlite") as SqliteModuleLike | undefined;
      if (builtin && typeof builtin.DatabaseSync === "function") {
        cachedSqliteMod = builtin;
        return cachedSqliteMod;
      }
    }
  } catch {
    // Fallback below
  }
  try {
    const req = createRequire(import.meta.url);
    const modName = ["node", "sqlite"].join(":");
    const mod = req(modName) as SqliteModuleLike;
    if (mod && typeof mod.DatabaseSync === "function") {
      cachedSqliteMod = mod;
      return cachedSqliteMod;
    }
  } catch {
    // Runtime without node:sqlite
  }
  cachedSqliteMod = null;
  return null;
}

function getEngineeringDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "engineering");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "agent-hub.db");
}

function openEngineeringDb(baseDataDir?: string): SqliteDatabaseLike | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;
  const dbPath = getEngineeringDbPath(baseDataDir);
  const pool = gEngDb.__bitterEngineeringDbs!;
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS engineering_tasks (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'backlog',
      priority TEXT NOT NULL DEFAULT 'p1',
      workflow_preset TEXT NOT NULL DEFAULT 'build_review_verify',
      active_run_id TEXT,
      linked_conversation_id TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      position INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_eng_tasks_ws_status
      ON engineering_tasks(workspace_id, status, position, updated_at);

    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT,
      workspace_id TEXT NOT NULL,
      workspace_name TEXT NOT NULL DEFAULT 'Workspace',
      workspace_cwd TEXT,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      preset TEXT NOT NULL DEFAULT 'build_review_verify',
      autonomy TEXT NOT NULL DEFAULT 'semi_auto',
      model TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      current_stage TEXT,
      worktree_path TEXT,
      worktree_branch TEXT,
      target_branch TEXT,
      changed_files_json TEXT NOT NULL DEFAULT '[]',
      diff_preview TEXT,
      review_summary TEXT,
      review_findings_json TEXT NOT NULL DEFAULT '[]',
      auto_fix_rounds INTEGER NOT NULL DEFAULT 0,
      verify_status TEXT NOT NULL DEFAULT 'pending',
      verify_command TEXT,
      verify_output TEXT,
      error TEXT,
      started_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_wf_runs_ws_status
      ON workflow_runs(workspace_id, status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS workflow_stage_runs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      stage_index INTEGER NOT NULL,
      stage_key TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      model_used TEXT,
      steps_count INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER,
      handoff_json TEXT,
      error TEXT,
      started_at INTEGER,
      finished_at INTEGER,
      FOREIGN KEY (run_id) REFERENCES workflow_runs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_wf_stages_run
      ON workflow_stage_runs(run_id, stage_index);
  `);

  // Additive migrations for existing SQLite databases.
  try {
    const cols = db.prepare("PRAGMA table_info(workflow_runs)").all();
    const hasModelCol = cols.some((c) => String(c.name ?? "") === "model");
    if (!hasModelCol) {
      db.exec("ALTER TABLE workflow_runs ADD COLUMN model TEXT");
    }
    if (!cols.some((c) => c.name === "target_branch")) {
      db.exec("ALTER TABLE workflow_runs ADD COLUMN target_branch TEXT");
    }
  } catch {
    // Ignore migration check error
  }

  pool.set(dbPath, db);
  if (!gEngDb.__bitterEngineeringRecovered!.has(dbPath)) {
    gEngDb.__bitterEngineeringRecovered!.add(dbPath);
    recoverInterruptedRunsInternal(db);
  }
  return db;
}

function recoverInterruptedRunsInternal(db: SqliteDatabaseLike): number {
  const now = Date.now();
  const res = db
    .prepare(
      `UPDATE workflow_runs
       SET status = 'stopped',
           error = COALESCE(error, 'Interrupted by app restart'),
           updated_at = ?,
           finished_at = COALESCE(finished_at, ?)
       WHERE status IN ('running', 'queued')`
    )
    .run(now, now);
  db.prepare(
    `UPDATE workflow_stage_runs
     SET status = 'failed',
         error = COALESCE(error, 'Interrupted by app restart'),
         finished_at = COALESCE(finished_at, ?)
     WHERE status = 'running'`
  ).run(now);
  // Move orphaned in_progress tasks back to backlog if their run was interrupted
  db.prepare(
    `UPDATE engineering_tasks
     SET status = 'backlog', updated_at = ?
     WHERE status = 'in_progress'
       AND active_run_id IN (SELECT id FROM workflow_runs WHERE status = 'stopped')`
  ).run(now);
  return Number(res.changes ?? 0);
}

export function recoverInterruptedWorkflowRuns(baseDataDir?: string): number {
  const db = openEngineeringDb(baseDataDir);
  if (!db) return 0;
  return recoverInterruptedRunsInternal(db);
}

export function closeEngineeringDb(baseDataDir?: string): void {
  const dbPath = getEngineeringDbPath(baseDataDir);
  const pool = gEngDb.__bitterEngineeringDbs!;
  const db = pool.get(dbPath);
  if (db) {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
    pool.delete(dbPath);
    gEngDb.__bitterEngineeringRecovered!.delete(dbPath);
  }
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToTask(row: Record<string, unknown>): EngineeringTaskData {
  const status = String(row.status ?? "backlog") as EngineeringTaskStatus;
  const priority = String(row.priority ?? "p1") as EngineeringTaskPriority;
  const preset = String(row.workflow_preset ?? "build_review_verify") as WorkflowPreset;
  return {
    id: String(row.id ?? ""),
    workspaceId: String(row.workspace_id ?? ""),
    title: String(row.title ?? ""),
    description: String(row.description ?? ""),
    status: VALID_TASK_STATUSES.has(status) ? status : "backlog",
    priority: VALID_TASK_PRIORITIES.has(priority) ? priority : "p1",
    workflowPreset: VALID_WORKFLOW_PRESETS.has(preset) ? preset : "build_review_verify",
    activeRunId: typeof row.active_run_id === "string" ? row.active_run_id : null,
    linkedConversationId:
      typeof row.linked_conversation_id === "string" ? row.linked_conversation_id : null,
    tags: safeParseJson<string[]>(row.tags_json, []),
    position: Number(row.position ?? 0),
    createdAt: Number(row.created_at ?? Date.now()),
    updatedAt: Number(row.updated_at ?? Date.now()),
  };
}

function rowToStage(row: Record<string, unknown>): WorkflowStageRun {
  return {
    id: String(row.id ?? ""),
    runId: String(row.run_id ?? ""),
    stageIndex: Number(row.stage_index ?? 0),
    stageKey: String(row.stage_key ?? ""),
    role: String(row.role ?? ""),
    status: String(row.status ?? "pending") as WorkflowStageStatus,
    modelUsed: typeof row.model_used === "string" ? row.model_used : null,
    stepsCount: Number(row.steps_count ?? 0),
    durationMs: typeof row.duration_ms === "number" ? row.duration_ms : null,
    handoff: safeParseJson<WorkflowStageHandoff | null>(row.handoff_json, null),
    error: typeof row.error === "string" ? row.error : null,
    startedAt: typeof row.started_at === "number" ? row.started_at : null,
    finishedAt: typeof row.finished_at === "number" ? row.finished_at : null,
  };
}

function hydrateRunsWithStages(
  db: SqliteDatabaseLike,
  rows: Array<Record<string, unknown>>
): WorkflowRunData[] {
  if (rows.length === 0) return [];
  const stageRows = db
    .prepare(
      `SELECT * FROM workflow_stage_runs
       WHERE run_id IN (${rows.map(() => "?").join(",")})
       ORDER BY stage_index ASC`
    )
    .all(...rows.map((r) => String(r.id)));
  const stagesByRun = new Map<string, WorkflowStageRun[]>();
  for (const sRow of stageRows) {
    const stage = rowToStage(sRow);
    const list = stagesByRun.get(stage.runId) ?? [];
    list.push(stage);
    stagesByRun.set(stage.runId, list);
  }

  return rows.map((row) => {
    const id = String(row.id ?? "");
    const preset = String(row.preset ?? "build_review_verify") as WorkflowPreset;
    const autonomy = String(row.autonomy ?? "semi_auto") as WorkflowAutonomy;
    const verifyStatusRaw = String(row.verify_status ?? "pending");
    const verifyStatus =
      verifyStatusRaw === "passed" ||
      verifyStatusRaw === "failed" ||
      verifyStatusRaw === "skipped"
        ? verifyStatusRaw
        : "pending";
    return {
      id,
      taskId: typeof row.task_id === "string" ? row.task_id : null,
      workspaceId: String(row.workspace_id ?? ""),
      workspaceName: String(row.workspace_name ?? "Workspace"),
      workspaceCwd: typeof row.workspace_cwd === "string" ? row.workspace_cwd : null,
      title: String(row.title ?? ""),
      prompt: String(row.prompt ?? ""),
      preset: VALID_WORKFLOW_PRESETS.has(preset) ? preset : "build_review_verify",
      autonomy: VALID_AUTONOMY_MODES.has(autonomy) ? autonomy : "semi_auto",
      model: typeof row.model === "string" && row.model.trim() ? row.model.trim() : null,
      status: String(row.status ?? "queued") as WorkflowRunStatus,
      currentStage: typeof row.current_stage === "string" ? row.current_stage : null,
      worktreePath: typeof row.worktree_path === "string" ? row.worktree_path : null,
      worktreeBranch: typeof row.worktree_branch === "string" ? row.worktree_branch : null,
      targetBranch: typeof row.target_branch === "string" ? row.target_branch : null,
      changedFiles: safeParseJson<string[]>(row.changed_files_json, []),
      diffPreview: typeof row.diff_preview === "string" ? row.diff_preview : null,
      reviewSummary: typeof row.review_summary === "string" ? row.review_summary : null,
      reviewFindings: safeParseJson<WorkflowReviewFinding[]>(row.review_findings_json, []),
      autoFixRounds: Number(row.auto_fix_rounds ?? 0),
      verifyStatus,
      verifyCommand: typeof row.verify_command === "string" ? row.verify_command : null,
      verifyOutput: typeof row.verify_output === "string" ? row.verify_output : null,
      error: typeof row.error === "string" ? row.error : null,
      startedAt: Number(row.started_at ?? Date.now()),
      updatedAt: Number(row.updated_at ?? Date.now()),
      finishedAt: typeof row.finished_at === "number" ? row.finished_at : null,
      stages: stagesByRun.get(id) ?? [],
    };
  });
}

// ---------- Task CRUD ----------

export function listEngineeringTasks(
  workspaceId?: string | null,
  baseDataDir?: string
): EngineeringTaskData[] {
  const db = openEngineeringDb(baseDataDir);
  if (!db) return [];
  const rows = workspaceId
    ? db
        .prepare(
          `SELECT * FROM engineering_tasks
           WHERE workspace_id = ?
           ORDER BY position ASC, updated_at DESC
           LIMIT 200`
        )
        .all(workspaceId)
    : db
        .prepare(
          `SELECT * FROM engineering_tasks
           ORDER BY updated_at DESC
           LIMIT 200`
        )
        .all();
  return rows.map(rowToTask);
}

export function getEngineeringTask(
  id: string,
  baseDataDir?: string
): EngineeringTaskData | null {
  const db = openEngineeringDb(baseDataDir);
  if (!db || !id.trim()) return null;
  const row = db
    .prepare("SELECT * FROM engineering_tasks WHERE id = ?")
    .get(id.trim());
  return row ? rowToTask(row) : null;
}

export function createEngineeringTask(
  input: {
    workspaceId: string;
    title: string;
    description?: string;
    priority?: EngineeringTaskPriority;
    workflowPreset?: WorkflowPreset;
    status?: EngineeringTaskStatus;
    linkedConversationId?: string | null;
    tags?: string[];
  },
  baseDataDir?: string
): EngineeringTaskData {
  const db = openEngineeringDb(baseDataDir);
  if (!db) {
    throw new Error("SQLite engineering store unavailable in this runtime.");
  }
  const cleanTitle = input.title.trim().slice(0, MAX_TASK_TITLE_CHARS);
  if (!cleanTitle) {
    throw new Error("Task title is required.");
  }
  const cleanDesc = (input.description ?? "").trim().slice(0, MAX_TASK_DESC_CHARS);
  const status: EngineeringTaskStatus =
    input.status && VALID_TASK_STATUSES.has(input.status) ? input.status : "backlog";
  const priority: EngineeringTaskPriority =
    input.priority && VALID_TASK_PRIORITIES.has(input.priority) ? input.priority : "p1";
  const workflowPreset: WorkflowPreset =
    input.workflowPreset && VALID_WORKFLOW_PRESETS.has(input.workflowPreset)
      ? input.workflowPreset
      : "build_review_verify";
  const cleanTags = Array.isArray(input.tags)
    ? input.tags
        .map((t) => String(t).trim().slice(0, 28))
        .filter(Boolean)
        .slice(0, 8)
    : [];

  const maxRow = db
    .prepare(
      "SELECT COALESCE(MAX(position), -1) AS max_pos FROM engineering_tasks WHERE workspace_id = ? AND status = ?"
    )
    .get(input.workspaceId, status);
  const nextPos = Number(maxRow?.max_pos ?? -1) + 1;
  const now = Date.now();
  const id = `tsk_${crypto.randomBytes(5).toString("hex")}`;

  db.prepare(
    `INSERT INTO engineering_tasks
     (id, workspace_id, title, description, status, priority, workflow_preset, active_run_id, linked_conversation_id, tags_json, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.workspaceId,
    cleanTitle,
    cleanDesc,
    status,
    priority,
    workflowPreset,
    input.linkedConversationId ?? null,
    JSON.stringify(cleanTags),
    nextPos,
    now,
    now
  );

  return getEngineeringTask(id, baseDataDir)!;
}

export function updateEngineeringTask(
  id: string,
  patch: Partial<{
    title: string;
    description: string;
    status: EngineeringTaskStatus;
    priority: EngineeringTaskPriority;
    workflowPreset: WorkflowPreset;
    activeRunId: string | null;
    tags: string[];
    position: number;
  }>,
  baseDataDir?: string
): EngineeringTaskData | null {
  const db = openEngineeringDb(baseDataDir);
  if (!db) return null;
  const existing = getEngineeringTask(id, baseDataDir);
  if (!existing) return null;

  const nextTitle =
    patch.title !== undefined
      ? patch.title.trim().slice(0, MAX_TASK_TITLE_CHARS) || existing.title
      : existing.title;
  const nextDesc =
    patch.description !== undefined
      ? patch.description.trim().slice(0, MAX_TASK_DESC_CHARS)
      : existing.description;
  const nextStatus =
    patch.status && VALID_TASK_STATUSES.has(patch.status) ? patch.status : existing.status;
  const nextPriority =
    patch.priority && VALID_TASK_PRIORITIES.has(patch.priority)
      ? patch.priority
      : existing.priority;
  const nextPreset =
    patch.workflowPreset && VALID_WORKFLOW_PRESETS.has(patch.workflowPreset)
      ? patch.workflowPreset
      : existing.workflowPreset;
  const nextRunId = patch.activeRunId !== undefined ? patch.activeRunId : existing.activeRunId;
  const nextTags = Array.isArray(patch.tags)
    ? patch.tags
        .map((t) => String(t).trim().slice(0, 28))
        .filter(Boolean)
        .slice(0, 8)
    : existing.tags;
  const nextPos =
    typeof patch.position === "number" && Number.isFinite(patch.position)
      ? Math.trunc(patch.position)
      : existing.position;
  const now = Date.now();

  db.prepare(
    `UPDATE engineering_tasks
     SET title = ?, description = ?, status = ?, priority = ?, workflow_preset = ?, active_run_id = ?, tags_json = ?, position = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    nextTitle,
    nextDesc,
    nextStatus,
    nextPriority,
    nextPreset,
    nextRunId,
    JSON.stringify(nextTags),
    nextPos,
    now,
    existing.id
  );

  return getEngineeringTask(existing.id, baseDataDir);
}

/** Canonicalize worktree paths (resolving Windows 8.3 short names & NTFS junctions) for safe set comparisons. */
export function normalizeWorktreePathKey(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  try {
    const real =
      typeof fs.realpathSync.native === "function"
        ? fs.realpathSync.native(trimmed)
        : fs.realpathSync(trimmed);
    return path.resolve(real).toLowerCase();
  } catch {
    return path.resolve(trimmed).toLowerCase();
  }
}

export function listAllActiveWorkflowWorktreePaths(baseDataDir?: string): Set<string> {
  const db = openEngineeringDb(baseDataDir);
  const paths = new Set<string>();
  if (!db) return paths;
  const rows = db
    .prepare(
      `SELECT worktree_path FROM workflow_runs
       WHERE worktree_path IS NOT NULL
         AND status IN ('queued', 'running', 'awaiting_approval')`
    )
    .all();
  for (const r of rows) {
    if (typeof r.worktree_path === "string" && r.worktree_path.trim()) {
      paths.add(normalizeWorktreePathKey(r.worktree_path));
    }
  }
  return paths;
}

export function deleteEngineeringTask(id: string, baseDataDir?: string): boolean {
  const db = openEngineeringDb(baseDataDir);
  if (!db || !id.trim()) return false;
  const res = db.prepare("DELETE FROM engineering_tasks WHERE id = ?").run(id.trim());
  return Number(res.changes ?? 0) > 0;
}

// ---------- Workflow Run CRUD ----------

export function listWorkflowRuns(
  workspaceId?: string | null,
  baseDataDir?: string,
  limit = 60
): WorkflowRunData[] {
  const db = openEngineeringDb(baseDataDir);
  if (!db) return [];
  const boundedLimit = Math.max(1, Math.min(100, limit));
  const rows = workspaceId
    ? db
        .prepare(
          `SELECT * FROM workflow_runs
           WHERE workspace_id = ?
           ORDER BY updated_at DESC
           LIMIT ?`
        )
        .all(workspaceId, boundedLimit)
    : db
        .prepare(
          `SELECT * FROM workflow_runs
           ORDER BY updated_at DESC
           LIMIT ?`
        )
        .all(boundedLimit);
  return hydrateRunsWithStages(db, rows);
}

export function getWorkflowRun(
  runId: string,
  baseDataDir?: string
): WorkflowRunData | null {
  const db = openEngineeringDb(baseDataDir);
  if (!db || !runId.trim()) return null;
  const row = db
    .prepare("SELECT * FROM workflow_runs WHERE id = ?")
    .get(runId.trim());
  if (!row) return null;
  return hydrateRunsWithStages(db, [row])[0] ?? null;
}

export function createWorkflowRun(
  input: {
    id?: string;
    taskId?: string | null;
    workspaceId: string;
    workspaceName?: string;
    workspaceCwd?: string | null;
    title: string;
    prompt: string;
    preset?: WorkflowPreset;
    autonomy?: WorkflowAutonomy;
    model?: string | null;
    initialStages?: Array<{ stageKey: string; role: string }>;
  },
  baseDataDir?: string
): WorkflowRunData {
  const db = openEngineeringDb(baseDataDir);
  if (!db) {
    throw new Error("SQLite engineering store unavailable in this runtime.");
  }
  const id = input.id?.trim() || `wf_${crypto.randomBytes(5).toString("hex")}`;
  const now = Date.now();
  const preset: WorkflowPreset =
    input.preset && VALID_WORKFLOW_PRESETS.has(input.preset)
      ? input.preset
      : "build_review_verify";
  const autonomy: WorkflowAutonomy =
    input.autonomy && VALID_AUTONOMY_MODES.has(input.autonomy) ? input.autonomy : "semi_auto";
  const cleanModel =
    typeof input.model === "string" && input.model.trim() ? input.model.trim().slice(0, 180) : null;
  const cleanTitle = input.title.trim().slice(0, MAX_TASK_TITLE_CHARS) || "Agent Workflow";
  const cleanPrompt = input.prompt.trim().slice(0, MAX_WORKFLOW_PROMPT_CHARS);

  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO workflow_runs
       (id, task_id, workspace_id, workspace_name, workspace_cwd, title, prompt, preset, autonomy, model, status, current_stage, started_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`
    ).run(
      id,
      input.taskId ?? null,
      input.workspaceId,
      (input.workspaceName || "Workspace").slice(0, 120),
      input.workspaceCwd ?? null,
      cleanTitle,
      cleanPrompt,
      preset,
      autonomy,
      cleanModel,
      input.initialStages?.[0]?.stageKey ?? null,
      now,
      now
    );

    if (input.initialStages && input.initialStages.length > 0) {
      const stmt = db.prepare(
        `INSERT INTO workflow_stage_runs (id, run_id, stage_index, stage_key, role, status, steps_count)
         VALUES (?, ?, ?, ?, ?, 'pending', 0)`
      );
      input.initialStages.forEach((st, idx) => {
        stmt.run(`${id}_s${idx}`, id, idx, st.stageKey, st.role);
      });
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore rollback error
    }
    throw err;
  }

  return getWorkflowRun(id, baseDataDir)!;
}

export function updateWorkflowRun(
  runId: string,
  patch: Partial<{
    status: WorkflowRunStatus;
    currentStage: string | null;
    worktreePath: string | null;
    worktreeBranch: string | null;
    targetBranch: string | null;
    changedFiles: string[];
    diffPreview: string | null;
    reviewSummary: string | null;
    reviewFindings: WorkflowReviewFinding[];
    autoFixRounds: number;
    verifyStatus: "pending" | "passed" | "failed" | "skipped";
    verifyCommand: string | null;
    verifyOutput: string | null;
    error: string | null;
    finishedAt: number | null;
  }>,
  baseDataDir?: string
): WorkflowRunData | null {
  const db = openEngineeringDb(baseDataDir);
  if (!db) return null;
  const cur = getWorkflowRun(runId, baseDataDir);
  if (!cur) return null;

  const now = Date.now();
  db.prepare(
    `UPDATE workflow_runs
     SET status = ?,
         current_stage = ?,
         worktree_path = ?,
         worktree_branch = ?,
         target_branch = ?,
         changed_files_json = ?,
         diff_preview = ?,
         review_summary = ?,
         review_findings_json = ?,
         auto_fix_rounds = ?,
         verify_status = ?,
         verify_command = ?,
         verify_output = ?,
         error = ?,
         updated_at = ?,
         finished_at = ?
     WHERE id = ?`
  ).run(
    patch.status ?? cur.status,
    patch.currentStage !== undefined ? patch.currentStage : cur.currentStage,
    patch.worktreePath !== undefined ? patch.worktreePath : cur.worktreePath,
    patch.worktreeBranch !== undefined ? patch.worktreeBranch : cur.worktreeBranch,
    patch.targetBranch !== undefined ? patch.targetBranch : cur.targetBranch,
    JSON.stringify(patch.changedFiles ?? cur.changedFiles),
    patch.diffPreview !== undefined
      ? patch.diffPreview?.slice(0, 24_000) ?? null
      : cur.diffPreview,
    patch.reviewSummary !== undefined
      ? patch.reviewSummary?.slice(0, 4000) ?? null
      : cur.reviewSummary,
    JSON.stringify((patch.reviewFindings ?? cur.reviewFindings).slice(0, 40)),
    patch.autoFixRounds ?? cur.autoFixRounds,
    patch.verifyStatus ?? cur.verifyStatus,
    patch.verifyCommand !== undefined ? patch.verifyCommand : cur.verifyCommand,
    patch.verifyOutput !== undefined
      ? patch.verifyOutput?.slice(0, 8000) ?? null
      : cur.verifyOutput,
    patch.error !== undefined ? patch.error : cur.error,
    now,
    patch.finishedAt !== undefined ? patch.finishedAt : cur.finishedAt,
    cur.id
  );

  return getWorkflowRun(cur.id, baseDataDir);
}

export function upsertWorkflowStageRun(
  input: {
    runId: string;
    stageIndex: number;
    stageKey: string;
    role: string;
    status: WorkflowStageStatus;
    modelUsed?: string | null;
    stepsCount?: number;
    durationMs?: number | null;
    handoff?: WorkflowStageHandoff | null;
    error?: string | null;
    startedAt?: number | null;
    finishedAt?: number | null;
  },
  baseDataDir?: string
): void {
  const db = openEngineeringDb(baseDataDir);
  if (!db) return;
  const id = `${input.runId}_s${input.stageIndex}`;
  const isRestartingStage = input.status === "running" || input.status === "pending";
  db.prepare(
    `INSERT INTO workflow_stage_runs
     (id, run_id, stage_index, stage_key, role, status, model_used, steps_count, duration_ms, handoff_json, error, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       stage_key = excluded.stage_key,
       role = excluded.role,
       status = excluded.status,
       model_used = CASE WHEN ? THEN excluded.model_used ELSE COALESCE(excluded.model_used, workflow_stage_runs.model_used) END,
       steps_count = excluded.steps_count,
       duration_ms = CASE WHEN ? THEN NULL ELSE COALESCE(excluded.duration_ms, workflow_stage_runs.duration_ms) END,
       handoff_json = CASE WHEN ? THEN NULL ELSE COALESCE(excluded.handoff_json, workflow_stage_runs.handoff_json) END,
       error = excluded.error,
       started_at = CASE WHEN ? THEN excluded.started_at ELSE COALESCE(excluded.started_at, workflow_stage_runs.started_at) END,
       finished_at = CASE WHEN ? THEN NULL ELSE COALESCE(excluded.finished_at, workflow_stage_runs.finished_at) END`
  ).run(
    id,
    input.runId,
    input.stageIndex,
    input.stageKey,
    input.role,
    input.status,
    input.modelUsed ?? null,
    input.stepsCount ?? 0,
    input.durationMs ?? null,
    input.handoff ? JSON.stringify(input.handoff) : null,
    input.error ?? null,
    input.startedAt ?? null,
    input.finishedAt ?? null,
    isRestartingStage ? 1 : 0,
    isRestartingStage ? 1 : 0,
    isRestartingStage ? 1 : 0,
    isRestartingStage ? 1 : 0,
    isRestartingStage ? 1 : 0
  );
  db.prepare("UPDATE workflow_runs SET updated_at = ? WHERE id = ?").run(Date.now(), input.runId);
}

export function deleteWorkflowRun(runId: string, baseDataDir?: string): boolean {
  const db = openEngineeringDb(baseDataDir);
  if (!db || !runId.trim()) return false;
  const res = db.prepare("DELETE FROM workflow_runs WHERE id = ?").run(runId.trim());
  return Number(res.changes ?? 0) > 0;
}
