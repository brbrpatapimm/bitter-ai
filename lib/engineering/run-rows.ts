import "server-only";

import type {
  WorkflowAutonomy,
  WorkflowPreset,
  WorkflowReviewFinding,
  WorkflowRunData,
  WorkflowRunStatus,
  WorkflowStageHandoff,
  WorkflowStageRun,
  WorkflowStageStatus,
} from "@/lib/types";
import {
  VALID_AUTONOMY_MODES,
  VALID_WORKFLOW_PRESETS,
  type SqliteDatabaseLike,
  safeParseJson,
} from "@/lib/engineering/db";

const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === "number" ? v : null);
const trimmedStrOrNull = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

const VALID_VERIFY_STATUSES = new Set(["passed", "failed", "skipped"] as const);

function parseVerifyStatus(raw: unknown): "pending" | "passed" | "failed" | "skipped" {
  const s = String(raw ?? "pending");
  return VALID_VERIFY_STATUSES.has(s as "passed" | "failed" | "skipped")
    ? (s as "passed" | "failed" | "skipped")
    : "pending";
}

export function rowToStage(row: Record<string, unknown>): WorkflowStageRun {
  return {
    id: String(row.id ?? ""),
    runId: String(row.run_id ?? ""),
    stageIndex: Number(row.stage_index ?? 0),
    stageKey: String(row.stage_key ?? ""),
    role: String(row.role ?? ""),
    status: String(row.status ?? "pending") as WorkflowStageStatus,
    modelUsed: strOrNull(row.model_used),
    stepsCount: Number(row.steps_count ?? 0),
    durationMs: numOrNull(row.duration_ms),
    handoff: safeParseJson<WorkflowStageHandoff | null>(row.handoff_json, null),
    error: strOrNull(row.error),
    startedAt: numOrNull(row.started_at),
    finishedAt: numOrNull(row.finished_at),
  };
}

export function rowToWorkflowRun(
  row: Record<string, unknown>,
  stages: WorkflowStageRun[]
): WorkflowRunData {
  const preset = String(row.preset ?? "build_review_verify") as WorkflowPreset;
  const autonomy = String(row.autonomy ?? "semi_auto") as WorkflowAutonomy;
  return {
    id: String(row.id ?? ""),
    taskId: strOrNull(row.task_id),
    workspaceId: String(row.workspace_id ?? ""),
    workspaceName: String(row.workspace_name ?? "Workspace"),
    workspaceCwd: strOrNull(row.workspace_cwd),
    title: String(row.title ?? ""),
    prompt: String(row.prompt ?? ""),
    preset: VALID_WORKFLOW_PRESETS.has(preset) ? preset : "build_review_verify",
    autonomy: VALID_AUTONOMY_MODES.has(autonomy) ? autonomy : "semi_auto",
    model: trimmedStrOrNull(row.model),
    status: String(row.status ?? "queued") as WorkflowRunStatus,
    currentStage: strOrNull(row.current_stage),
    worktreePath: strOrNull(row.worktree_path),
    worktreeBranch: strOrNull(row.worktree_branch),
    targetBranch: strOrNull(row.target_branch),
    changedFiles: safeParseJson<string[]>(row.changed_files_json, []),
    diffPreview: strOrNull(row.diff_preview),
    reviewSummary: strOrNull(row.review_summary),
    reviewFindings: safeParseJson<WorkflowReviewFinding[]>(row.review_findings_json, []),
    autoFixRounds: Number(row.auto_fix_rounds ?? 0),
    verifyStatus: parseVerifyStatus(row.verify_status),
    verifyCommand: strOrNull(row.verify_command),
    verifyOutput: strOrNull(row.verify_output),
    error: strOrNull(row.error),
    startedAt: Number(row.started_at ?? Date.now()),
    updatedAt: Number(row.updated_at ?? Date.now()),
    finishedAt: numOrNull(row.finished_at),
    stages,
  };
}

export function hydrateRunsWithStages(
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
  return rows.map((row) => rowToWorkflowRun(row, stagesByRun.get(String(row.id ?? "")) ?? []));
}
