import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runSingleSubagent } from "@/lib/subagents";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export async function runPlanningStage(ctx: MutatingExecutionContext): Promise<string | null> {
  const { run, runId, workCwd, models, emptyFileMap, signal, stageIdxOf } = ctx;
  const isSlice = run.preset === "parallel_slices";
  const sKey = isSlice ? "architect" : "plan";
  const sRole = isSlice ? "Slice Planner" : "Architect";
  const sIdx = stageIdxOf(sKey);
  const t0 = Date.now();

  updateWorkflowRun(runId, { currentStage: sKey });
  upsertWorkflowStageRun({
    runId,
    stageIndex: sIdx,
    stageKey: sKey,
    role: sRole,
    status: "running",
    startedAt: t0,
  });

  const planRes = await runSingleSubagent({
    spec: {
      role: sRole,
      preset: "planner",
      allowWrite: false,
      prompt: isSlice
        ? `Inspect the codebase and split this task into 2 to 4 disjoint, conflict-free implementation slices with explicit IDs, target files, and dependencies:\n${run.prompt}\nOutput a fenced \`\`\`json block: {"slices":[{"id":"slice-1","role":"...","files":["..."],"dependsOn":[],"prompt":"..."}]}`
        : `Inspect the codebase and produce a tight, surgical implementation plan (exact files to edit, edge cases, verification command) for:\n${run.prompt}`,
    },
    modelChain: models.effectiveSmart,
    canUseLocalFs: true,
    localCwd: workCwd,
    allowMutations: false,
    fileMap: emptyFileMap,
    signal,
    maxSteps: 6,
  });
  if (signal.aborted) return null;

  if (planRes.status !== "done") {
    const err = planRes.error || planRes.summary || `${sRole} stage failed`;
    upsertWorkflowStageRun({
      runId,
      stageIndex: sIdx,
      stageKey: sKey,
      role: sRole,
      status: "failed",
      modelUsed: planRes.modelUsed,
      stepsCount: planRes.stepsCount,
      durationMs: Date.now() - t0,
      finishedAt: Date.now(),
      error: err,
    });
    throw new Error(err);
  }

  upsertWorkflowStageRun({
    runId,
    stageIndex: sIdx,
    stageKey: sKey,
    role: sRole,
    status: "done",
    modelUsed: planRes.modelUsed,
    stepsCount: planRes.stepsCount,
    durationMs: Date.now() - t0,
    finishedAt: Date.now(),
    handoff: {
      scopeFiles: [],
      summary: planRes.summary.slice(0, 2500),
      findings: [],
    },
  });

  return planRes.summary;
}
