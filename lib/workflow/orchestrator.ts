import "server-only";

import fs from "node:fs";
import path from "node:path";
import { invalidateEngineeringMetricsCache } from "@/lib/engineering-metrics";
import {
  createWorkflowRun,
  getWorkflowRun,
  listWorkflowRuns,
  updateEngineeringTask,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import { fetchLiveModels } from "@/lib/llm";
import type { WorkflowPreset, WorkflowRunData } from "@/lib/types";
import {
  getPresetStageDefinitions,
  MAX_CONCURRENT_WORKFLOWS,
  MAX_PENDING_WORKFLOWS,
} from "@/lib/workflow/presets";
import { getWorkflowRuntimeState } from "@/lib/workflow/registry";
import { runDeepAuditWorkflow } from "@/lib/workflow/runners/deep-audit";
import { resolveWorkflowModelChains } from "@/lib/workflow/runners/model-routing";
import { runMutatingWorkflow } from "@/lib/workflow/runners/mutating-pipeline";
import type { EnqueueWorkflowInput, WorkflowActionResult } from "@/lib/workflow/types";

function assertValidDirectory(rawCwd?: string | null): string {
  const validCwd = rawCwd?.trim() || "";
  let isDir = false;
  if (validCwd) {
    try {
      isDir = fs.statSync(validCwd).isDirectory();
    } catch {
      isDir = false;
    }
  }
  if (!isDir) {
    throw new Error(
      "A valid local workspace folder is required to launch an Agent Hub workflow."
    );
  }
  return path.resolve(validCwd);
}

async function executeWorkflowRun(
  runId: string,
  signal: AbortSignal,
  userFeedback?: string
): Promise<void> {
  const run = getWorkflowRun(runId);
  if (!run || signal.aborted) return;

  const baseCwd = run.workspaceCwd?.trim() || "";
  let baseIsDir = false;
  if (baseCwd) {
    try {
      baseIsDir = fs.statSync(baseCwd).isDirectory();
    } catch {
      baseIsDir = false;
    }
  }
  if (!baseIsDir) {
    throw new Error("Workspace directory is missing or invalid; aborting workflow safely.");
  }

  updateWorkflowRun(runId, { status: "running", error: null });

  const liveCatalog = await fetchLiveModels();
  if (signal.aborted) return;

  const models = resolveWorkflowModelChains(run.model, liveCatalog.models);
  const emptyFileMap = new Map<string, string>();
  const stageIdxOf = (key: string) =>
    Math.max(0, run.stages.findIndex((s) => s.stageKey === key));

  if (run.preset === "deep_audit") {
    await runDeepAuditWorkflow({ run, runId, baseCwd, models, emptyFileMap, signal });
    return;
  }

  await runMutatingWorkflow({
    run,
    runId,
    baseCwd,
    models,
    emptyFileMap,
    signal,
    stageIdxOf,
    userFeedback,
  });
}

function pumpWorkflowQueue(): void {
  const orchState = getWorkflowRuntimeState();
  while (
    orchState.runningIds.size < MAX_CONCURRENT_WORKFLOWS &&
    orchState.pendingQueue.length > 0
  ) {
    const next = orchState.pendingQueue.shift();
    if (!next) break;
    if (orchState.runningIds.has(next.runId)) continue;
    const run = getWorkflowRun(next.runId);
    if (!run || run.status === "stopped" || run.status === "discarded") continue;

    orchState.runningIds.add(next.runId);
    const ac = new AbortController();
    orchState.controllers.set(next.runId, ac);

    const runPromise = executeWorkflowRun(next.runId, ac.signal, next.feedback)
      .catch((err) => {
        if (ac.signal.aborted) return;
        const msg = err instanceof Error ? err.message : "Workflow execution failed";
        updateWorkflowRun(next.runId, {
          status: "failed",
          error: msg,
          finishedAt: Date.now(),
        });
        const r = getWorkflowRun(next.runId);
        if (r?.taskId) {
          updateEngineeringTask(r.taskId, { status: "blocked" });
        }
      })
      .finally(() => {
        orchState.runningIds.delete(next.runId);
        orchState.controllers.delete(next.runId);
        orchState.runningPromises.delete(next.runId);
        invalidateEngineeringMetricsCache();
        pumpWorkflowQueue();
      });
    orchState.runningPromises.set(next.runId, runPromise);
  }
}

export function enqueueWorkflowRun(input: EnqueueWorkflowInput): WorkflowRunData {
  const orchState = getWorkflowRuntimeState();
  const resolvedCwd = assertValidDirectory(input.workspaceCwd);

  if (orchState.pendingQueue.length >= MAX_PENDING_WORKFLOWS) {
    throw new Error(`Workflow queue is full (max ${MAX_PENDING_WORKFLOWS} pending workflows).`);
  }
  if (input.taskId) {
    const activeForTask = listWorkflowRuns(input.workspaceId, undefined, 50).find(
      (r) =>
        r.taskId === input.taskId &&
        (r.status === "queued" || r.status === "running")
    );
    if (activeForTask) {
      throw new Error("A workflow is already running or queued for this task.");
    }
  }

  const preset: WorkflowPreset = input.preset ?? "build_review_verify";
  const stages = getPresetStageDefinitions(preset);
  const cleanTitle =
    (input.title || input.prompt).replace(/\s+/g, " ").trim().slice(0, 120) || "Agent Workflow";

  const run = createWorkflowRun({
    taskId: input.taskId ?? null,
    workspaceId: input.workspaceId,
    workspaceName: (input.workspaceName ?? "Workspace").slice(0, 120),
    workspaceCwd: resolvedCwd,
    title: cleanTitle,
    prompt: input.prompt,
    preset,
    autonomy: input.autonomy ?? "semi_auto",
    model:
      typeof input.model === "string" && input.model.trim()
        ? input.model.trim().slice(0, 180)
        : null,
    initialStages: stages,
  });

  if (input.taskId) {
    updateEngineeringTask(input.taskId, {
      status: "in_progress",
      activeRunId: run.id,
      workflowPreset: preset,
    });
  }

  invalidateEngineeringMetricsCache();
  orchState.pendingQueue.push({ runId: run.id });
  pumpWorkflowQueue();
  return getWorkflowRun(run.id) ?? run;
}

export function stopWorkflowRun(runId: string): {
  ok: boolean;
  message: string;
  run: WorkflowRunData | null;
} {
  const orchState = getWorkflowRuntimeState();
  const existing = getWorkflowRun(runId);
  if (!existing) return { ok: false, message: "Workflow run not found.", run: null };
  if (existing.status !== "running" && existing.status !== "queued") {
    return {
      ok: false,
      message: `Cannot stop workflow in '${existing.status}' state.`,
      run: existing,
    };
  }
  orchState.pendingQueue = orchState.pendingQueue.filter((q) => q.runId !== runId);
  const ac = orchState.controllers.get(runId);
  if (ac) ac.abort(new Error("Stopped by user"));
  const now = Date.now();
  for (const st of existing.stages) {
    if (st.status === "running" || st.status === "waiting") {
      upsertWorkflowStageRun({
        runId: existing.id,
        stageIndex: st.stageIndex,
        stageKey: st.stageKey,
        role: st.role,
        status: "failed",
        stepsCount: st.stepsCount,
        durationMs: st.startedAt ? Math.max(0, now - st.startedAt) : st.durationMs,
        finishedAt: now,
      });
    }
  }
  const updated = updateWorkflowRun(runId, {
    status: "stopped",
    error: "Stopped by user",
    finishedAt: now,
  });
  if (updated?.taskId) {
    updateEngineeringTask(updated.taskId, { status: "backlog" });
  }
  invalidateEngineeringMetricsCache();
  return { ok: true, message: "Workflow stopped.", run: updated };
}

export function requestChangesOnWorkflowRun(
  runId: string,
  feedback: string
): WorkflowActionResult {
  const orchState = getWorkflowRuntimeState();
  const cleanFeedback = feedback.trim();
  if (!cleanFeedback) {
    return { ok: false, message: "Feedback is required to request changes." };
  }
  const run = getWorkflowRun(runId);
  if (!run) {
    return { ok: false, message: "Workflow run not found." };
  }
  if (run.preset === "deep_audit") {
    return { ok: false, message: "Deep Audit runs are read-only and have no editable worktree." };
  }
  if (run.status !== "awaiting_approval" && run.status !== "stopped" && run.status !== "failed") {
    return { ok: false, message: `Cannot request changes in '${run.status}' state.` };
  }
  if (!run.worktreePath || !fs.existsSync(run.worktreePath)) {
    return { ok: false, message: "No active worktree available to resume fixes." };
  }
  if (
    orchState.runningIds.has(run.id) ||
    orchState.pendingQueue.some((q) => q.runId === run.id)
  ) {
    return { ok: false, message: "Workflow run is already active or queued." };
  }
  if (orchState.pendingQueue.length >= MAX_PENDING_WORKFLOWS) {
    return { ok: false, message: "Workflow queue is full." };
  }

  const mergeIdx = run.stages.findIndex((s) => s.stageKey === "merge_gate");
  if (mergeIdx >= 0) {
    upsertWorkflowStageRun({
      runId: run.id,
      stageIndex: mergeIdx,
      stageKey: "merge_gate",
      role: "Approve & Merge",
      status: "pending",
      stepsCount: 0,
    });
  }

  const updated = updateWorkflowRun(run.id, {
    status: "queued",
    error: null,
    finishedAt: null,
  });
  if (run.taskId) {
    updateEngineeringTask(run.taskId, { status: "in_progress", activeRunId: run.id });
  }
  invalidateEngineeringMetricsCache();
  orchState.pendingQueue.push({ runId: run.id, feedback: cleanFeedback });
  pumpWorkflowQueue();
  return {
    ok: true,
    message: "Feedback queued — Auto-Fixer is resuming in the isolated worktree.",
    run: updated,
  };
}
