import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runParallelSubagents, runSingleSubagent } from "@/lib/subagents";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { parseParallelSliceSpecs } from "@/lib/workflow/parsers/slice-parser";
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

  if (isParallel) {
    const slices = parseParallelSliceSpecs(planContext, run.prompt);
    const sliceResults = await runParallelSubagents({
      tasks: slices.map((s) => ({
        role: s.role,
        preset: "coder" as const,
        allowWrite: true,
        workspace: "worktree" as const,
        ...(models.isExplicitCustomModel ? { modelChainOverride: models.effectiveSmart } : {}),
        prompt: s.prompt,
      })),
      modelChain: models.effectiveSmart,
      liveModels: models.liveModels,
      smartModelChain: models.effectiveSmart,
      canUseLocalFs: true,
      localCwd: workCwd,
      allowMutations: true,
      fileMap: emptyFileMap,
      signal,
      maxSteps: 10,
      maxConcurrency: 3,
      perStepTimeoutMs: 75_000,
    });
    if (signal.aborted) return false;
    const doneSlices = sliceResults.filter((r) => r.status === "done");
    if (doneSlices.length === 0) {
      implFailedErr = sliceResults[0]?.error || "All parallel slice coders failed.";
    }
    implSummary = sliceResults
      .map((r) => `### ${r.role} (${r.status})\n${r.summary}`)
      .join("\n\n");
    implSteps = sliceResults.reduce((acc, r) => acc + r.stepsCount, 0);
    implModel = sliceResults[0]?.modelUsed;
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
    });
    throw new Error(implFailedErr);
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
