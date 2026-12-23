import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  createEngineeringTask,
  deleteEngineeringTask,
  deleteWorkflowRun,
  getEngineeringTask,
  getWorkflowRun,
  listEngineeringTasks,
  listWorkflowRuns,
  MAX_TASK_DESC_CHARS,
  MAX_TASK_TITLE_CHARS,
  MAX_WORKFLOW_PROMPT_CHARS,
  updateEngineeringTask,
  VALID_AUTONOMY_MODES,
  VALID_TASK_PRIORITIES,
  VALID_TASK_STATUSES,
  VALID_WORKFLOW_PRESETS,
} from "@/lib/engineering-store";
import {
  computeEngineeringMetrics,
  invalidateEngineeringMetricsCache,
} from "@/lib/engineering-metrics";
import {
  approveAndMergeWorkflowRun,
  convertAuditRunToTasks,
  discardWorkflowRun,
  enqueueWorkflowRun,
  pruneStaleWorkflowWorktrees,
  requestChangesOnWorkflowRun,
  stopWorkflowRun,
} from "@/lib/workflow-orchestrator";
import type {
  EngineeringTaskPriority,
  EngineeringTaskStatus,
  WorkflowAutonomy,
  WorkflowPreset,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sanitizeLocalCwd(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || /[\u0000-\u001f]/.test(trimmed)) return null;
  const resolved = path.resolve(trimmed);
  try {
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  try {
    const url = new URL(request.url);
    const workspaceId = url.searchParams.get("workspaceId")?.trim() || null;
    const localCwd = sanitizeLocalCwd(url.searchParams.get("localCwd"));
    const windowDaysRaw = Number(url.searchParams.get("windowDays") ?? "7");
    const windowDays = Number.isFinite(windowDaysRaw)
      ? Math.max(1, Math.min(30, Math.round(windowDaysRaw)))
      : 7;

    const tasks = listEngineeringTasks(workspaceId);
    const runs = listWorkflowRuns(workspaceId);
    const metrics = await computeEngineeringMetrics({
      workspaceId,
      localCwd,
      windowDays,
    });

    return NextResponse.json({ ok: true, tasks, runs, metrics });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load Agent Hub state";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const action = body.action.trim();
  const workspaceId =
    typeof body.workspaceId === "string" && body.workspaceId.trim()
      ? body.workspaceId.trim().slice(0, 120)
      : "default";
  const workspaceName =
    typeof body.workspaceName === "string" && body.workspaceName.trim()
      ? body.workspaceName.trim().slice(0, 120)
      : "Workspace";
  const localCwd = sanitizeLocalCwd(body.localCwd);

  const snapshot = async () => ({
    tasks: listEngineeringTasks(workspaceId),
    runs: listWorkflowRuns(workspaceId),
    metrics: await computeEngineeringMetrics({
      workspaceId,
      localCwd,
      windowDays: 7,
      bypassCache: true,
    }),
  });

  try {
    if (action === "create_task") {
      const title = String(body.title ?? "").trim();
      if (!title) {
        return NextResponse.json({ error: "Task title is required" }, { status: 400 });
      }
      if (title.length > MAX_TASK_TITLE_CHARS) {
        return NextResponse.json(
          { error: `Title exceeds max ${MAX_TASK_TITLE_CHARS} chars` },
          { status: 400 }
        );
      }
      const description = String(body.description ?? "").trim();
      if (description.length > MAX_TASK_DESC_CHARS) {
        return NextResponse.json(
          { error: `Description exceeds max ${MAX_TASK_DESC_CHARS} chars` },
          { status: 400 }
        );
      }
      const priority = VALID_TASK_PRIORITIES.has(body.priority as EngineeringTaskPriority)
        ? (body.priority as EngineeringTaskPriority)
        : "p1";
      const workflowPreset = VALID_WORKFLOW_PRESETS.has(body.workflowPreset as WorkflowPreset)
        ? (body.workflowPreset as WorkflowPreset)
        : "build_review_verify";
      const status = VALID_TASK_STATUSES.has(body.status as EngineeringTaskStatus)
        ? (body.status as EngineeringTaskStatus)
        : "backlog";
      const tags = Array.isArray(body.tags) ? body.tags.map((t) => String(t)) : [];

      const task = createEngineeringTask({
        workspaceId,
        title,
        description,
        priority,
        workflowPreset,
        status,
        linkedConversationId:
          typeof body.conversationId === "string" ? body.conversationId : null,
        tags,
      });
      invalidateEngineeringMetricsCache();
      return NextResponse.json({ ok: true, task, ...(await snapshot()) });
    }

    if (action === "update_task") {
      const id = String(body.id ?? "").trim();
      if (!id) return NextResponse.json({ error: "Task id is required" }, { status: 400 });
      const updated = updateEngineeringTask(id, {
        ...(typeof body.title === "string" ? { title: body.title } : {}),
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        ...(VALID_TASK_STATUSES.has(body.status as EngineeringTaskStatus)
          ? { status: body.status as EngineeringTaskStatus }
          : {}),
        ...(VALID_TASK_PRIORITIES.has(body.priority as EngineeringTaskPriority)
          ? { priority: body.priority as EngineeringTaskPriority }
          : {}),
        ...(VALID_WORKFLOW_PRESETS.has(body.workflowPreset as WorkflowPreset)
          ? { workflowPreset: body.workflowPreset as WorkflowPreset }
          : {}),
        ...(Array.isArray(body.tags) ? { tags: body.tags.map((t) => String(t)) } : {}),
      });
      if (!updated) return NextResponse.json({ error: "Task not found" }, { status: 404 });
      invalidateEngineeringMetricsCache();
      return NextResponse.json({ ok: true, task: updated, ...(await snapshot()) });
    }

    if (action === "delete_task") {
      const id = String(body.id ?? "").trim();
      if (!id) return NextResponse.json({ error: "Task id is required" }, { status: 400 });
      deleteEngineeringTask(id);
      invalidateEngineeringMetricsCache();
      return NextResponse.json({ ok: true, ...(await snapshot()) });
    }

    if (action === "run_workflow") {
      if (!localCwd) {
        return NextResponse.json(
          { error: "A valid local workspace folder is required to run an Agent Hub workflow." },
          { status: 400 }
        );
      }
      const taskId =
        typeof body.taskId === "string" && body.taskId.trim() ? body.taskId.trim() : null;
      const task = taskId ? getEngineeringTask(taskId) : null;
      if (taskId && !task) {
        return NextResponse.json({ error: "Task not found" }, { status: 404 });
      }
      if (task && workspaceId !== "default" && task.workspaceId !== workspaceId) {
        return NextResponse.json(
          { error: "Task does not belong to the active workspace" },
          { status: 403 }
        );
      }
      const rawPrompt = String(
        body.prompt ??
          (task ? `${task.title}${task.description ? `\n\n${task.description}` : ""}` : "")
      ).trim();
      if (!rawPrompt) {
        return NextResponse.json(
          { error: "Workflow prompt or valid taskId is required" },
          { status: 400 }
        );
      }
      if (rawPrompt.length > MAX_WORKFLOW_PROMPT_CHARS) {
        return NextResponse.json(
          { error: `Prompt exceeds max ${MAX_WORKFLOW_PROMPT_CHARS} chars` },
          { status: 400 }
        );
      }
      const preset: WorkflowPreset = VALID_WORKFLOW_PRESETS.has(body.preset as WorkflowPreset)
        ? (body.preset as WorkflowPreset)
        : task?.workflowPreset ?? "build_review_verify";
      const autonomy: WorkflowAutonomy = VALID_AUTONOMY_MODES.has(
        body.autonomy as WorkflowAutonomy
      )
        ? (body.autonomy as WorkflowAutonomy)
        : "semi_auto";

      const model =
        typeof body.model === "string" && body.model.trim()
          ? body.model.trim().slice(0, 180)
          : null;

      const run = enqueueWorkflowRun({
        taskId: task?.id ?? null,
        workspaceId: task?.workspaceId ?? workspaceId,
        workspaceName,
        workspaceCwd: localCwd,
        title: String(body.title ?? task?.title ?? rawPrompt.slice(0, 90)),
        prompt: rawPrompt,
        preset,
        autonomy,
        model,
      });
      return NextResponse.json({ ok: true, run, ...(await snapshot()) });
    }

    if (action === "stop_workflow") {
      const runId = String(body.runId ?? body.id ?? "").trim();
      if (!runId) return NextResponse.json({ error: "runId is required" }, { status: 400 });
      const res = stopWorkflowRun(runId);
      return NextResponse.json(
        { ...res, ...(await snapshot()) },
        { status: res.ok ? 200 : 409 }
      );
    }

    if (action === "approve_merge") {
      const runId = String(body.runId ?? body.id ?? "").trim();
      if (!runId) return NextResponse.json({ error: "runId is required" }, { status: 400 });
      const expectedPatchFingerprint =
        typeof body.expectedPatchFingerprint === "string" && body.expectedPatchFingerprint.trim()
          ? body.expectedPatchFingerprint.trim()
          : undefined;
      const expectedGeneration =
        typeof body.expectedGeneration === "number" && Number.isFinite(body.expectedGeneration)
          ? body.expectedGeneration
          : undefined;
      const res = await approveAndMergeWorkflowRun(runId, {
        ...(expectedPatchFingerprint ? { expectedPatchFingerprint } : {}),
        ...(expectedGeneration !== undefined ? { expectedGeneration } : {}),
      });
      return NextResponse.json(
        { ...res, ...(await snapshot()) },
        { status: res.ok ? 200 : 409 }
      );
    }

    if (action === "request_changes") {
      const runId = String(body.runId ?? body.id ?? "").trim();
      const feedback = String(body.feedback ?? "").trim();
      if (!runId || !feedback) {
        return NextResponse.json(
          { error: "runId and feedback are required" },
          { status: 400 }
        );
      }
      if (feedback.length > 8_000) {
        return NextResponse.json({ error: "Feedback exceeds max 8,000 chars" }, { status: 400 });
      }
      const res = requestChangesOnWorkflowRun(runId, feedback);
      return NextResponse.json(
        { ...res, ...(await snapshot()) },
        { status: res.ok ? 200 : 400 }
      );
    }

    if (action === "discard_workflow") {
      const runId = String(body.runId ?? body.id ?? "").trim();
      if (!runId) return NextResponse.json({ error: "runId is required" }, { status: 400 });
      const res = await discardWorkflowRun(runId);
      return NextResponse.json(
        { ...res, ...(await snapshot()) },
        { status: res.ok ? 200 : 404 }
      );
    }

    if (action === "delete_workflow") {
      const runId = String(body.runId ?? body.id ?? "").trim();
      if (!runId) return NextResponse.json({ error: "runId is required" }, { status: 400 });
      const existing = getWorkflowRun(runId);
      if (
        existing &&
        (existing.status === "running" ||
          existing.status === "queued" ||
          existing.worktreePath ||
          existing.worktreeBranch)
      ) {
        await discardWorkflowRun(runId);
      }
      deleteWorkflowRun(runId);
      invalidateEngineeringMetricsCache();
      return NextResponse.json({ ok: true, ...(await snapshot()) });
    }

    if (action === "convert_audit_to_tasks") {
      const runId = String(body.runId ?? body.id ?? "").trim();
      if (!runId) return NextResponse.json({ error: "runId is required" }, { status: 400 });
      const res = convertAuditRunToTasks(runId);
      return NextResponse.json(
        { ...res, ...(await snapshot()) },
        { status: res.ok ? 200 : 404 }
      );
    }

    if (action === "prune_worktrees") {
      if (!localCwd) {
        return NextResponse.json({ error: "Valid localCwd is required" }, { status: 400 });
      }
      const res = await pruneStaleWorkflowWorktrees(localCwd);
      return NextResponse.json(
        { ...res, ...(await snapshot()) },
        { status: res.ok ? 200 : 400 }
      );
    }

    return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Agent Hub request failed";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
