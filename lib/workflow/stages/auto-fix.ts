import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runSingleSubagent } from "@/lib/subagents";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export async function runAutoFixStage(
  ctx: MutatingExecutionContext,
  params: {
    fixIdx: number;
    autoFixRounds: number;
    agentRole: string;
    prompt: string;
    fallbackError: string;
  }
): Promise<boolean> {
  const { runId, gitRoot, workCwd, models, emptyFileMap, signal } = ctx;
  const tFix = Date.now();

  updateWorkflowRun(runId, { currentStage: "autofix", autoFixRounds: params.autoFixRounds });
  upsertWorkflowStageRun({
    runId,
    stageIndex: params.fixIdx,
    stageKey: "autofix",
    role: "Auto-Fix",
    status: "running",
    startedAt: tFix,
  });

  const fixRes = await runSingleSubagent({
    spec: {
      role: params.agentRole,
      preset: "coder",
      allowWrite: true,
      prompt: params.prompt,
    },
    modelChain: models.effectiveSmart,
    pinnedModel: models.isExplicitCustomModel ? (models.effectiveSmart[0] ?? null) : null,
    teamBudget: ctx.teamBudget,
    canUseLocalFs: true,
    localCwd: workCwd,
    allowMutations: true,
    fileMap: emptyFileMap,
    signal,
    maxSteps: 10,
  });
  if (signal.aborted) return false;

  if (fixRes.status !== "done") {
    const fixErr = fixRes.error || fixRes.summary || params.fallbackError;
    upsertWorkflowStageRun({
      runId,
      stageIndex: params.fixIdx,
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

  const diffAfterFix = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) return false;
  upsertWorkflowStageRun({
    runId,
    stageIndex: params.fixIdx,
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
