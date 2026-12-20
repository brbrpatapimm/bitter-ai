import "server-only";

import crypto from "node:crypto";
import type {
  EngineeringTaskData,
  EngineeringTaskPriority,
  EngineeringTaskStatus,
  WorkflowPreset,
} from "@/lib/types";
import {
  MAX_TASK_DESC_CHARS,
  MAX_TASK_TITLE_CHARS,
  VALID_TASK_PRIORITIES,
  VALID_TASK_STATUSES,
  VALID_WORKFLOW_PRESETS,
  openEngineeringDb,
  safeParseJson,
} from "@/lib/engineering/db";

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

export function deleteEngineeringTask(id: string, baseDataDir?: string): boolean {
  const db = openEngineeringDb(baseDataDir);
  if (!db || !id.trim()) return false;
  const res = db.prepare("DELETE FROM engineering_tasks WHERE id = ?").run(id.trim());
  return Number(res.changes ?? 0) > 0;
}
