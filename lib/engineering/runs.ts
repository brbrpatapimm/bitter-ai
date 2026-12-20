import "server-only";

import crypto from "node:crypto";
import type {
  WorkflowAutonomy,
  WorkflowPreset,
  WorkflowReviewFinding,
  WorkflowRunData,
  WorkflowRunStatus,
  WorkflowStageHandoff,
  WorkflowStageStatus,
} from "@/lib/types";
import {
  MAX_TASK_TITLE_CHARS,
  MAX_WORKFLOW_PROMPT_CHARS,
  VALID_AUTONOMY_MODES,
  VALID_WORKFLOW_PRESETS,
  normalizeWorktreePathKey,
  openEngineeringDb,
} from "@/lib/engineering/db";
import { hydrateRunsWithStages } from "@/lib/engineering/run-rows";

const pickNullable = <T>(patchVal: T | undefined, curVal: T): T =>
  patchVal !== undefined ? patchVal : curVal;

const pickBoundedStr = (
  patchVal: string | null | undefined,
  curVal: string | null,
  maxLen: number
): string | null => (patchVal !== undefined ? (patchVal?.slice(0, maxLen) ?? null) : curVal);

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
        .prepare("SELECT * FROM workflow_runs WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT ?")
        .all(workspaceId, boundedLimit)
    : db
        .prepare("SELECT * FROM workflow_runs ORDER BY updated_at DESC LIMIT ?")
        .all(boundedLimit);
  return hydrateRunsWithStages(db, rows);
}

export function getWorkflowRun(runId: string, baseDataDir?: string): WorkflowRunData | null {
  const db = openEngineeringDb(baseDataDir);
  if (!db || !runId.trim()) return null;
  const row = db.prepare("SELECT * FROM workflow_runs WHERE id = ?").get(runId.trim());
  if (!row) return null;
  return hydrateRunsWithStages(db, [row])[0] ?? null;
}

type CreateWorkflowRunInput = {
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
};

function normalizeCreateRunInput(input: CreateWorkflowRunInput) {
  return {
    id: input.id?.trim() || `wf_${crypto.randomBytes(5).toString("hex")}`,
    preset: (input.preset && VALID_WORKFLOW_PRESETS.has(input.preset)
      ? input.preset
      : "build_review_verify") as WorkflowPreset,
    autonomy: (input.autonomy && VALID_AUTONOMY_MODES.has(input.autonomy)
      ? input.autonomy
      : "semi_auto") as WorkflowAutonomy,
    cleanModel: typeof input.model === "string" && input.model.trim() ? input.model.trim().slice(0, 180) : null,
    cleanTitle: input.title.trim().slice(0, MAX_TASK_TITLE_CHARS) || "Agent Workflow",
    cleanPrompt: input.prompt.trim().slice(0, MAX_WORKFLOW_PROMPT_CHARS),
    workspaceName: (input.workspaceName || "Workspace").slice(0, 120),
    firstStageKey: input.initialStages?.[0]?.stageKey ?? null,
  };
}

export function createWorkflowRun(input: CreateWorkflowRunInput, baseDataDir?: string): WorkflowRunData {
  const db = openEngineeringDb(baseDataDir);
  if (!db) throw new Error("SQLite engineering store unavailable in this runtime.");
  const norm = normalizeCreateRunInput(input);
  const now = Date.now();

  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO workflow_runs
       (id, task_id, workspace_id, workspace_name, workspace_cwd, title, prompt, preset, autonomy, model, status, current_stage, started_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`
    ).run(
      norm.id, input.taskId ?? null, input.workspaceId, norm.workspaceName,
      input.workspaceCwd ?? null, norm.cleanTitle, norm.cleanPrompt, norm.preset,
      norm.autonomy, norm.cleanModel, norm.firstStageKey, now, now
    );

    if (input.initialStages && input.initialStages.length > 0) {
      const stmt = db.prepare(
        `INSERT INTO workflow_stage_runs (id, run_id, stage_index, stage_key, role, status, steps_count)
         VALUES (?, ?, ?, ?, ?, 'pending', 0)`
      );
      input.initialStages.forEach((st, idx) => {
        stmt.run(`${norm.id}_s${idx}`, norm.id, idx, st.stageKey, st.role);
      });
    }
    db.exec("COMMIT");
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }

  return getWorkflowRun(norm.id, baseDataDir)!;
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

  db.prepare(
    `UPDATE workflow_runs
     SET status = ?, current_stage = ?, worktree_path = ?, worktree_branch = ?, target_branch = ?,
         changed_files_json = ?, diff_preview = ?, review_summary = ?, review_findings_json = ?,
         auto_fix_rounds = ?, verify_status = ?, verify_command = ?, verify_output = ?,
         error = ?, updated_at = ?, finished_at = ?
     WHERE id = ?`
  ).run(
    patch.status ?? cur.status,
    pickNullable(patch.currentStage, cur.currentStage),
    pickNullable(patch.worktreePath, cur.worktreePath),
    pickNullable(patch.worktreeBranch, cur.worktreeBranch),
    pickNullable(patch.targetBranch, cur.targetBranch),
    JSON.stringify(patch.changedFiles ?? cur.changedFiles),
    pickBoundedStr(patch.diffPreview, cur.diffPreview, 24_000),
    pickBoundedStr(patch.reviewSummary, cur.reviewSummary, 4000),
    JSON.stringify((patch.reviewFindings ?? cur.reviewFindings).slice(0, 40)),
    patch.autoFixRounds ?? cur.autoFixRounds,
    patch.verifyStatus ?? cur.verifyStatus,
    pickNullable(patch.verifyCommand, cur.verifyCommand),
    pickBoundedStr(patch.verifyOutput, cur.verifyOutput, 8000),
    pickNullable(patch.error, cur.error),
    Date.now(),
    pickNullable(patch.finishedAt, cur.finishedAt),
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
  const restartFlag = input.status === "running" || input.status === "pending" ? 1 : 0;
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
    id, input.runId, input.stageIndex, input.stageKey, input.role, input.status,
    input.modelUsed ?? null, input.stepsCount ?? 0, input.durationMs ?? null,
    input.handoff ? JSON.stringify(input.handoff) : null, input.error ?? null,
    input.startedAt ?? null, input.finishedAt ?? null,
    restartFlag, restartFlag, restartFlag, restartFlag, restartFlag
  );
  db.prepare("UPDATE workflow_runs SET updated_at = ? WHERE id = ?").run(Date.now(), input.runId);
}

export function deleteWorkflowRun(runId: string, baseDataDir?: string): boolean {
  const db = openEngineeringDb(baseDataDir);
  if (!db || !runId.trim()) return false;
  const res = db.prepare("DELETE FROM workflow_runs WHERE id = ?").run(runId.trim());
  return Number(res.changes ?? 0) > 0;
}
