import "server-only";

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { getBitterDataDir } from "@/lib/mcp-store";
import type {
  EngineeringTaskPriority,
  EngineeringTaskStatus,
  WorkflowAutonomy,
  WorkflowPreset,
} from "@/lib/types";

export interface SqliteStatementLike {
  run(...args: unknown[]): { lastInsertRowid?: number | bigint; changes?: number };
  get(...args: unknown[]): Record<string, unknown> | undefined;
  all(...args: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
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

const ENGINEERING_SCHEMA_SQL = `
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

  CREATE TABLE IF NOT EXISTS workflow_verification_evidence (
    evidence_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    task_id TEXT,
    attempt INTEGER NOT NULL DEFAULT 1,
    generation INTEGER NOT NULL DEFAULT 1,
    policy_version TEXT NOT NULL,
    fingerprint_version INTEGER NOT NULL DEFAULT 2,
    patch_fingerprint TEXT NOT NULL,
    oracle_hash TEXT,
    environment_id TEXT,
    kind TEXT NOT NULL,
    runner TEXT NOT NULL,
    status TEXT NOT NULL,
    exit_code INTEGER,
    assertions_executed INTEGER NOT NULL DEFAULT 0,
    assertions_skipped INTEGER NOT NULL DEFAULT 0,
    console_errors INTEGER NOT NULL DEFAULT 0,
    artifact_ids_json TEXT NOT NULL DEFAULT '[]',
    sequence INTEGER NOT NULL,
    finished_at TEXT NOT NULL,
    recorded_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wf_ev_scope_run
    ON workflow_verification_evidence(owner_id, workspace_id, run_id, generation, sequence);
`;

function getEngineeringDbPath(baseDataDir?: string): string {
  const dir = path.join(baseDataDir ?? getBitterDataDir(), "engineering");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return path.join(dir, "agent-hub.db");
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
  db.prepare(
    `UPDATE engineering_tasks
     SET status = 'backlog', updated_at = ?
     WHERE status = 'in_progress'
       AND active_run_id IN (SELECT id FROM workflow_runs WHERE status = 'stopped')`
  ).run(now);
  return Number(res.changes ?? 0);
}

export function openEngineeringDb(baseDataDir?: string): SqliteDatabaseLike | null {
  const sqlite = loadNodeSqlite();
  if (!sqlite) return null;
  const dbPath = getEngineeringDbPath(baseDataDir);
  const pool = gEngDb.__bitterEngineeringDbs!;
  const existing = pool.get(dbPath);
  if (existing) return existing;

  const db = new sqlite.DatabaseSync(dbPath);
  db.exec(ENGINEERING_SCHEMA_SQL);

  try {
    const cols = db.prepare("PRAGMA table_info(workflow_runs)").all();
    if (!cols.some((c) => String(c.name ?? "") === "model")) {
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

export function recoverInterruptedWorkflowRuns(
  baseDataDir?: string,
  options?: { hasLiveResidentLease?: boolean }
): number {
  if (options?.hasLiveResidentLease) {
    return 0;
  }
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

export function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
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
