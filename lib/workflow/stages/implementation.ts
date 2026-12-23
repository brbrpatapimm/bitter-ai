import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runParallelSubagents, runSingleSubagent } from "@/lib/subagents";
import { scheduleDelegationWaves } from "@/lib/subagents/delegation";
import type { SubagentRunResult } from "@/lib/types";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { parseValidatedSliceSpecs, type ValidatedSliceSpec } from "@/lib/workflow/parsers/slice-parser";
import {
  completePlanTask,
  createTaskPlanGraph,
  getDispatchableTasks,
  startPlanTask,
} from "@/lib/workflow/task-plan";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export async function runImplementationStage(
  ctx: MutatingExecutionContext,
  planContext: string
): Promise<boolean> {
  const { run, runId, gitRoot, workCwd, models, emptyFileMap, signal, stageIdxOf } = ctx;
  const isParallel = run.preset === "parallel_slices";
  const sKey = isParallel ? "implement_slices" : "implement";
  const sRole = isParallel ? "Parallel Coders" : "Implement";
  const sIdx = stageIdxOf(sKey);
  const tImpl = Date.now();

  updateWorkflowRun(runId, { currentStage: sKey });
  upsertWorkflowStageRun({
    runId,
    stageIndex: sIdx,
    stageKey: sKey,
    role: sRole,
    status: "running",
    startedAt: tImpl,
  });

  let implSummary = "";
  let implSteps = 0;
  let implModel: string | undefined;
  let implFailedErr: string | null = null;
  const perSliceSummaries: string[] = [];

  if (isParallel) {
    const parsed = parseValidatedSliceSpecs(planContext, run.prompt);
    if (!parsed.ok) {
      const planErr = `Invalid slice dependency plan rejected before dispatch: ${parsed.errors.join("; ")}`;
      upsertWorkflowStageRun({
        runId,
        stageIndex: sIdx,
        stageKey: sKey,
        role: sRole,
        status: "failed",
        stepsCount: 0,
        durationMs: Date.now() - tImpl,
        finishedAt: Date.now(),
        error: planErr,
        handoff: {
          scopeFiles: [],
          summary: planErr,
          findings: [],
        },
      });
      updateWorkflowRun(runId, { error: planErr });
      return false;
    }

    const slices = parsed.slices;
    const createdPlan = createTaskPlanGraph({
      planId: `impl_${runId}`,
      mode: "complex_plan",
      items: slices.map((s) => ({
        id: s.id,
        goal: s.prompt,
        dependsOn: s.dependsOn,
        allowedTargets: s.files,
        role: "implementer",
      })),
      limits: { maxConcurrency: 3 },
    });
    if (!createdPlan.ok) {
      const planErr = `Invalid slice task graph rejected before dispatch: ${createdPlan.errors.join("; ")}`;
      upsertWorkflowStageRun({
        runId,
        stageIndex: sIdx,
        stageKey: sKey,
        role: sRole,
        status: "failed",
        stepsCount: 0,
        durationMs: Date.now() - tImpl,
        finishedAt: Date.now(),
        error: planErr,
        handoff: { scopeFiles: [], summary: planErr, findings: [] },
      });
      updateWorkflowRun(runId, { error: planErr });
      return false;
    }

    const plan = createdPlan.plan;
    const sliceById = new Map<string, ValidatedSliceSpec>(slices.map((s) => [s.id, s]));
    const completedIds = new Set<string>();
    const failedIds = new Set<string>();
    const allResults: Array<{ slice: ValidatedSliceSpec; result: SubagentRunResult }> = [];

    while (completedIds.size + failedIds.size < slices.length && !signal.aborted) {
      let markedBlocked = false;
      for (const s of slices) {
        if (completedIds.has(s.id) || failedIds.has(s.id)) continue;
        const failedDep = s.dependsOn.find((dep) => failedIds.has(dep));
        if (failedDep) {
          failedIds.add(s.id);
          markedBlocked = true;
          perSliceSummaries.push(
            `### ${s.role} [${s.id}] (blocked)\nHeld because dependency "${failedDep}" failed.`
          );
        }
      }

      const readySlices = getDispatchableTasks(plan)
        .map((item) => sliceById.get(item.id))
        .filter((s): s is ValidatedSliceSpec => {
          if (!s) return false;
          return !completedIds.has(s.id) && !failedIds.has(s.id);
        });

      if (readySlices.length === 0) {
        if (!markedBlocked) {
          implFailedErr = "No ready slices remaining due to unsatisfied dependencies.";
        }
        break;
      }

      // Schedule non-overlapping writers in parallel; serialize overlapping or unknown-scope writers
      const wavePlan = scheduleDelegationWaves(
        readySlices.map((s) => ({
          taskId: s.id,
          role: "implementer" as const,
          allowedTargets: s.files,
        })),
        3
      );
      const currentWave = (wavePlan.waves[0] ?? [])
        .map((w) => sliceById.get(w.taskId))
        .filter((s): s is ValidatedSliceSpec => Boolean(s));

      for (const s of currentWave) {
        startPlanTask(plan, s.id, plan.revision);
      }

      const waveResults = await runParallelSubagents({
        tasks: currentWave.map((s) => ({
          role: s.role,
          preset: "coder" as const,
          allowWrite: true,
          workspace: "worktree" as const,
          ...(s.files.length > 0 ? { allowedTargets: s.files } : {}),
          ...(models.isExplicitCustomModel ? { modelChainOverride: models.effectiveSmart } : {}),
          prompt: [
            s.prompt,
            s.files.length > 0
              ? `Owned files (do not touch other slices): ${s.files.join(", ")}`
              : "",
          ]
            .filter(Boolean)
            .join("\n"),
        })),
        modelChain: models.effectiveSmart,
        liveModels: models.liveModels,
        smartModelChain: models.effectiveSmart,
        pinnedModel: models.isExplicitCustomModel ? (models.effectiveSmart[0] ?? null) : null,
        teamBudget: ctx.teamBudget,
        canUseLocalFs: true,
        localCwd: workCwd,
        allowMutations: true,
        fileMap: emptyFileMap,
        signal,
        maxSteps: 10,
        maxConcurrency: Math.min(3, Math.max(1, currentWave.length)),
        perStepTimeoutMs: 75_000,
      });

      if (signal.aborted) return false;

      for (let i = 0; i < currentWave.length; i++) {
        const s = currentWave[i];
        const res = waveResults[i];
        allResults.push({ slice: s, result: res });
        perSliceSummaries.push(
          `### ${s.role} [${s.id}] (${res.status})\n${res.error ? `Error: ${res.error}\n` : ""}${res.summary}`
        );
        if (res.status === "done") {
          completedIds.add(s.id);
          completePlanTask({
            plan,
            taskId: s.id,
            expectedRevision: plan.revision,
            childReportedDone: true,
            evidence: { verified: true, summary: res.summary.slice(0, 200) },
          });
        } else {
          failedIds.add(s.id);
          completePlanTask({
            plan,
            taskId: s.id,
            expectedRevision: plan.revision,
            childReportedDone: false,
            evidence: { verified: false, summary: res.error || "Slice failed." },
          });
        }
      }
    }

    if (signal.aborted) return false;

    implSummary = perSliceSummaries.join("\n\n");
    implSteps = allResults.reduce((acc, item) => acc + item.result.stepsCount, 0);
    implModel = allResults[0]?.result.modelUsed;

    if (failedIds.size > 0 || completedIds.size < slices.length) {
      const failedList = Array.from(failedIds).join(", ");
      const firstErr = allResults.find((x) => x.result.status !== "done")?.result.error;
      implFailedErr =
        firstErr
          ? `Mandatory slice(s) failed (${failedList}): ${firstErr}`
          : `Mandatory slice(s) did not complete (${failedList || "incomplete"}).`;
    }
  } else {
    const implRes = await runSingleSubagent({
      spec: {
        role: "Implementer",
        preset: "coder",
        allowWrite: true,
        prompt: [
          `Implement this task cleanly and surgically in the workspace:`,
          run.prompt,
          planContext ? `\nArchitect Plan:\n${planContext.slice(0, 4000)}` : "",
          `\nApply minimal, well-typed edits with edit_file/write_file and report exact files changed.`,
        ]
          .filter(Boolean)
          .join("\n"),
      },
      modelChain: models.effectiveSmart,
      pinnedModel: models.isExplicitCustomModel ? (models.effectiveSmart[0] ?? null) : null,
      teamBudget: ctx.teamBudget,
      canUseLocalFs: true,
      localCwd: workCwd,
      allowMutations: true,
      fileMap: emptyFileMap,
      signal,
      maxSteps: 12,
    });
    if (signal.aborted) return false;
    if (implRes.status !== "done") {
      implFailedErr = implRes.error || implRes.summary || "Implementer sub-agent failed.";
    }
    implSummary = implRes.summary;
    implSteps = implRes.stepsCount;
    implModel = implRes.modelUsed;
  }

  const diffAfterImpl = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) return false;
  updateWorkflowRun(runId, {
    changedFiles: diffAfterImpl.changedFiles,
    diffPreview: diffAfterImpl.diffPreview,
  });

  if (implFailedErr) {
    upsertWorkflowStageRun({
      runId,
      stageIndex: sIdx,
      stageKey: sKey,
      role: sRole,
      status: "failed",
      modelUsed: implModel,
      stepsCount: implSteps,
      durationMs: Date.now() - tImpl,
      finishedAt: Date.now(),
      error: implFailedErr,
      handoff: {
        scopeFiles: diffAfterImpl.changedFiles,
        summary: (implSummary || implFailedErr).slice(0, 2500),
        findings: [],
      },
    });
    updateWorkflowRun(runId, { error: implFailedErr });
    return false;
  }

  upsertWorkflowStageRun({
    runId,
    stageIndex: sIdx,
    stageKey: sKey,
    role: sRole,
    status: "done",
    modelUsed: implModel,
    stepsCount: implSteps,
    durationMs: Date.now() - tImpl,
    finishedAt: Date.now(),
    handoff: {
      scopeFiles: diffAfterImpl.changedFiles,
      summary: implSummary.slice(0, 2500),
      findings: [],
      diffStats: {
        filesChanged: diffAfterImpl.changedFiles.length,
        insertions: diffAfterImpl.insertions,
        deletions: diffAfterImpl.deletions,
      },
    },
  });

  return true;
}

export async function runRequestedChangesStage(
  ctx: MutatingExecutionContext,
  userFeedback: string,
  nextAutoFixRounds: number
): Promise<boolean> {
  const { run, runId, gitRoot, workCwd, models, emptyFileMap, signal, stageIdxOf } = ctx;
  const fixIdx = stageIdxOf("autofix");
  const tFix = Date.now();

  updateWorkflowRun(runId, { currentStage: "autofix", autoFixRounds: nextAutoFixRounds });
  upsertWorkflowStageRun({
    runId,
    stageIndex: fixIdx,
    stageKey: "autofix",
    role: "Auto-Fix",
    status: "running",
    startedAt: tFix,
  });

  const fixRes = await runSingleSubagent({
    spec: {
      role: "Auto-Fixer (Requested Changes)",
      preset: "coder",
      allowWrite: true,
      prompt: `Apply the user's requested changes inside this existing worktree.\nOriginal task: ${run.prompt}\nUser feedback:\n${userFeedback}\nMake clean, targeted edits and summarize what changed.`,
    },
    modelChain: models.effectiveSmart,
    canUseLocalFs: true,
    localCwd: workCwd,
    allowMutations: true,
    fileMap: emptyFileMap,
    signal,
    maxSteps: 10,
  });
  if (signal.aborted) return false;

  const diffAfterFix = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) return false;
  updateWorkflowRun(runId, {
    changedFiles: diffAfterFix.changedFiles,
    diffPreview: diffAfterFix.diffPreview,
  });

  if (fixRes.status !== "done") {
    const fixErr = fixRes.error || fixRes.summary || "Auto-Fixer failed on requested changes.";
    upsertWorkflowStageRun({
      runId,
      stageIndex: fixIdx,
      stageKey: "autofix",
      role: "Auto-Fix",
      status: "failed",
      modelUsed: fixRes.modelUsed,
      stepsCount: fixRes.stepsCount,
      durationMs: Date.now() - tFix,
      finishedAt: Date.now(),
      error: fixErr,
    });
    throw new Error(fixErr);
  }

  upsertWorkflowStageRun({
    runId,
    stageIndex: fixIdx,
    stageKey: "autofix",
    role: "Auto-Fix",
    status: "done",
    modelUsed: fixRes.modelUsed,
    stepsCount: fixRes.stepsCount,
    durationMs: Date.now() - tFix,
    finishedAt: Date.now(),
    handoff: {
      scopeFiles: diffAfterFix.changedFiles,
      summary: fixRes.summary.slice(0, 2500),
      findings: [],
    },
  });

  return true;
}
