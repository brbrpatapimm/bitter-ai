import "server-only";

import fs from "node:fs";
import { invalidateEngineeringMetricsCache } from "@/lib/engineering-metrics";
import {
  getWorkflowRun,
  updateEngineeringTask,
  updateWorkflowRun,
  upsertWorkflowStageRun,
} from "@/lib/engineering-store";
import { loadVerificationEvidenceForRun } from "@/lib/engineering/verification-evidence-store";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { resolveGitRoot, runGit } from "@/lib/workflow/git/git-exec";
import { withGitRootMergeLock } from "@/lib/workflow/git/merge-lock";
import { removeWorkflowWorktree } from "@/lib/workflow/git/worktree";
import { hasBlockingReviewFindings } from "@/lib/workflow/parsers/findings-parser";
import { getWorkflowRuntimeState } from "@/lib/workflow/registry";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import {
  evaluateWorkflowMergeDecision,
  normalizeStoredEvidence,
} from "@/lib/workflow/verification-decision";
import type { WorkflowActionResult } from "@/lib/workflow/types";

async function getMergeBranchError(gitRoot: string, targetBranch: string | null): Promise<string | null> {
  if (!targetBranch) {
    return "This workflow has no recorded target branch. Merge its worktree branch manually or start a new workflow.";
  }
  const currentBranch = await runGit(gitRoot, ["symbolic-ref", "--quiet", "HEAD"]);
  if (!currentBranch.ok || currentBranch.stdout !== targetBranch) {
    return `Check out '${targetBranch.replace(/^refs\/heads\//, "")}' in the workspace before approving this merge.`;
  }
  return null;
}

export async function approveAndMergeWorkflowRun(
  runId: string,
  options?: {
    allowFromInternalAutoMerge?: boolean;
    expectedPatchFingerprint?: string | null;
    expectedGeneration?: number | null;
    artifactScope?: { ownerId: string; workspaceRoot: string; baseDataDir?: string };
  }
): Promise<WorkflowActionResult> {
  const orchState = getWorkflowRuntimeState();
  const run = getWorkflowRun(runId);
  if (!run) return { ok: false, message: "Workflow run not found." };
  if (run.status !== "awaiting_approval") {
    return {
      ok: false,
      message: `Cannot merge workflow in '${run.status}' state (must be awaiting_approval).`,
      run,
    };
  }
  if (!options?.allowFromInternalAutoMerge && orchState.runningIds.has(run.id)) {
    return { ok: false, message: "Workflow is still running; wait until it finishes.", run };
  }

  if (run.preset === "deep_audit") {
    const updated = updateWorkflowRun(run.id, {
      status: "merged",
      finishedAt: Date.now(),
    });
    if (run.taskId) updateEngineeringTask(run.taskId, { status: "done" });
    invalidateEngineeringMetricsCache();
    return { ok: true, message: "Audit marked complete.", run: updated };
  }

  const gitRoot = run.workspaceCwd ? await resolveGitRoot(run.workspaceCwd) : null;
  if (!gitRoot || !run.worktreePath || !run.worktreeBranch || !fs.existsSync(run.worktreePath)) {
    return { ok: false, message: "No active isolated Git worktree found for this run." };
  }

  return withGitRootMergeLock(gitRoot, async () => {
    const freshRun = getWorkflowRun(runId);
    if (
      !freshRun ||
      freshRun.status !== "awaiting_approval" ||
      !freshRun.worktreePath ||
      !freshRun.worktreeBranch
    ) {
      return { ok: false, message: "Workflow state changed before merge started.", run: freshRun };
    }

    const mergeStage = freshRun.stages.find((s) => s.stageKey === "merge_gate");
    const verifyStage = freshRun.stages.find((s) => s.stageKey === "verify");
    if (mergeStage?.handoff?.reviewIncomplete) {
      return {
        ok: false,
        message: "Cannot merge: independent review is incomplete. Re-run review before approving.",
        run: freshRun,
      };
    }

    const liveDiff = await inspectWorktreeDiff(freshRun.worktreePath, gitRoot);
    if (liveDiff.manifestComplete === false) {
      return {
        ok: false,
        message: "Cannot merge: patch manifest is incomplete or mutated while hashing. Re-verify before merging.",
        run: freshRun,
      };
    }
    const fullLiveFiles = liveDiff.fullChangedFiles ?? liveDiff.changedFiles;
    const liveFingerprint =
      liveDiff.patchFingerprint ??
      computePatchFingerprint({
        changedFiles: fullLiveFiles,
        diffPreview: liveDiff.diffPreview,
        baseSha: liveDiff.baseSha,
        patchManifest: liveDiff.patchManifest,
        manifestComplete: liveDiff.manifestComplete,
      });
    const expectedFingerprint =
      options?.expectedPatchFingerprint ?? mergeStage?.handoff?.patchFingerprint ?? null;
    if (expectedFingerprint && liveFingerprint !== expectedFingerprint) {
      return {
        ok: false,
        message:
          "Approval is stale: worktree patch changed after review/verification. Re-run review and verification before merging.",
        run: freshRun,
      };
    }

    const storedGeneration =
      typeof mergeStage?.handoff?.generation === "number"
        ? mergeStage.handoff.generation
        : typeof verifyStage?.handoff?.generation === "number"
          ? verifyStage.handoff.generation
          : freshRun.autoFixRounds + 1;
    const effectiveArtifactScope = options?.artifactScope ?? {
      ownerId: `ws-owner:${freshRun.workspaceId}`,
      workspaceRoot: gitRoot,
    };
    const persisted = loadVerificationEvidenceForRun({
      ownerId: `ws-owner:${freshRun.workspaceId}`,
      workspaceId: freshRun.workspaceId,
      runId: freshRun.id,
      activePatchFingerprint: liveFingerprint,
      activeGeneration: storedGeneration,
      artifactScope: effectiveArtifactScope,
    });
    const storedEvidence = [
      ...persisted.fresh,
      ...normalizeStoredEvidence(mergeStage?.handoff?.verificationEvidence),
      ...normalizeStoredEvidence(verifyStage?.handoff?.verificationEvidence),
    ];
    const dedupedEvidence = Array.from(
      new Map(storedEvidence.map((ev) => [ev.evidenceId, ev])).values()
    );

    const hasArtifactsToCheck = dedupedEvidence.some((ev) => (ev.artifactIds?.length ?? 0) > 0);
    const storedEvidenceReview = mergeStage?.handoff?.evidenceReview ?? null;
    const liveDecision = evaluateWorkflowMergeDecision({
      runId: freshRun.id,
      changedFiles: fullLiveFiles,
      currentPatchFingerprint: liveFingerprint,
      currentGeneration: storedGeneration,
      expectedGeneration: options?.expectedGeneration,
      evidence: dedupedEvidence,
      reviewSucceeded: !mergeStage?.handoff?.reviewIncomplete,
      reviewIncomplete: Boolean(mergeStage?.handoff?.reviewIncomplete),
      hasBlockingFindings: hasBlockingReviewFindings(freshRun.reviewFindings ?? []),
      reviewedPatchFingerprint: mergeStage?.handoff?.patchFingerprint ?? null,
      verifiedPatchFingerprint: expectedFingerprint ?? mergeStage?.handoff?.patchFingerprint ?? null,
      oracleHash: storedEvidenceReview?.oracleHash ?? null,
      reviewedOracleHash: storedEvidenceReview?.reviewedOracleHash ?? null,
      hasUnknownMandatoryClaims: storedEvidenceReview
        ? storedEvidenceReview.unknownMandatoryClaimIds.length > 0
        : undefined,
      contradictedClaimIds: storedEvidenceReview?.contradictedClaimIds,
      echoedAuthorClaimIds: storedEvidenceReview?.echoedAuthorClaimIds,
      evidenceReviewApproved: storedEvidenceReview ? storedEvidenceReview.approved : undefined,
      evidenceReviewReasons: storedEvidenceReview?.reasons,
      artifactScope: options?.artifactScope ?? (hasArtifactsToCheck ? effectiveArtifactScope : undefined),
    });

    if (!liveDecision.allowMerge) {
      const detail = liveDecision.reasons.join(" ");
      return {
        ok: false,
        message: `Cannot merge (${liveDecision.status}): ${detail || "Required verification evidence is missing or invalid."}`,
        run: freshRun,
        decisionId: liveDecision.decisionId,
        patchFingerprint: liveDecision.patchFingerprint,
        decisionStatus: liveDecision.status,
        reasons: liveDecision.reasons,
      };
    }

    const branchError = await getMergeBranchError(gitRoot, freshRun.targetBranch);
    if (branchError) return { ok: false, message: branchError, run: freshRun };

    // Protect user's pre-existing merge state in main repository
    const existingMergeHead = await runGit(gitRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    if (existingMergeHead.ok && existingMergeHead.stdout) {
      return {
        ok: false,
        message:
          "Main repository already has an unresolved Git merge in progress. Resolve it before merging.",
        run: freshRun,
      };
    }

    const addRes = await runGit(freshRun.worktreePath, ["add", "-A"]);
    if (!addRes.ok) {
      return {
        ok: false,
        message: `Failed to stage worktree changes: ${addRes.stderr}`,
        run: freshRun,
      };
    }

    const commitMsg = `Bitter Agent Hub (${freshRun.preset}): ${freshRun.title.replace(/"/g, "'")}`;
    const commitRes = await runGit(freshRun.worktreePath, [
      "-c",
      "user.name=Bitter AI",
      "-c",
      "user.email=agent@bitter.local",
      "commit",
      "-m",
      commitMsg,
    ]);
    if (!commitRes.ok && !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)) {
      return {
        ok: false,
        message: `Failed to commit worktree changes: ${commitRes.stderr}`,
        run: freshRun,
      };
    }

    const latestBranchError = await getMergeBranchError(gitRoot, freshRun.targetBranch);
    if (latestBranchError) return { ok: false, message: latestBranchError, run: freshRun };

    const mergeRes = await runGit(gitRoot, [
      "-c",
      "user.name=Bitter AI",
      "-c",
      "user.email=agent@bitter.local",
      "merge",
      "--no-edit",
      freshRun.worktreeBranch,
    ]);
    if (!mergeRes.ok) {
      const ourMergeHead = await runGit(gitRoot, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
      if (ourMergeHead.ok && ourMergeHead.stdout) {
        await runGit(gitRoot, ["merge", "--abort"]);
      }
      const errMsg = `Merge conflict detected (aborted cleanly to protect main workspace): ${mergeRes.stderr || mergeRes.stdout}`;
      const refreshedDiff = await inspectWorktreeDiff(freshRun.worktreePath, gitRoot);
      const updatedErr = updateWorkflowRun(freshRun.id, {
        error: errMsg,
        changedFiles: refreshedDiff.changedFiles,
        diffPreview: refreshedDiff.diffPreview,
      });
      return { ok: false, message: errMsg, run: updatedErr };
    }

    await removeWorkflowWorktree(gitRoot, freshRun.worktreePath, freshRun.worktreeBranch);

    const stageIdx = freshRun.stages.findIndex((s) => s.stageKey === "merge_gate");
    if (stageIdx >= 0) {
      upsertWorkflowStageRun({
        runId: freshRun.id,
        stageIndex: stageIdx,
        stageKey: "merge_gate",
        role: "Approve & Merge",
        status: "done",
        stepsCount: 1,
        finishedAt: Date.now(),
        handoff: {
          scopeFiles: freshRun.changedFiles,
          summary: `Merged ${freshRun.changedFiles.length} file(s) cleanly into main workspace.`,
          findings: [],
          patchFingerprint: liveDecision.patchFingerprint,
          generation: liveDecision.generation,
          changeClasses: liveDecision.changeClasses,
          verificationDecision: {
            decisionId: liveDecision.decisionId,
            status: liveDecision.status,
            allowMerge: liveDecision.allowMerge,
            patchFingerprint: liveDecision.patchFingerprint,
            generation: liveDecision.generation,
            reasons: liveDecision.reasons,
            missingEvidence: liveDecision.missingEvidence,
            evidenceIds: liveDecision.evidenceIds,
          },
        },
      });
    }

    const updated = updateWorkflowRun(freshRun.id, {
      status: "merged",
      currentStage: "merge_gate",
      worktreePath: null,
      worktreeBranch: null,
      error: null,
      finishedAt: Date.now(),
    });
    if (freshRun.taskId) {
      updateEngineeringTask(freshRun.taskId, { status: "done" });
    }
    invalidateEngineeringMetricsCache();
    return {
      ok: true,
      message: `Merged ${freshRun.changedFiles.length} file(s) into workspace and cleaned up worktree.`,
      run: updated,
      decisionId: liveDecision.decisionId,
      patchFingerprint: liveDecision.patchFingerprint,
      decisionStatus: liveDecision.status,
      reasons: liveDecision.reasons,
    };
  });
}

export async function discardWorkflowRun(runId: string): Promise<WorkflowActionResult> {
  const orchState = getWorkflowRuntimeState();
  const run = getWorkflowRun(runId);
  if (!run) return { ok: false, message: "Workflow run not found." };
  if (run.status === "merged") {
    return {
      ok: false,
      message: "Cannot discard a workflow that has already been merged.",
      run,
    };
  }

  orchState.pendingQueue = orchState.pendingQueue.filter((q) => q.runId !== run.id);
  const ac = orchState.controllers.get(run.id);
  if (ac) ac.abort(new Error("Discarded by user"));

  const inFlight = orchState.runningPromises.get(run.id);
  if (inFlight) {
    await Promise.race([
      inFlight.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 4_000)),
    ]);
  }

  const latestRun = getWorkflowRun(runId) ?? run;
  if (latestRun.status === "merged") {
    return {
      ok: false,
      message: "Cannot discard a workflow that has already been merged.",
      run: latestRun,
    };
  }
  if (latestRun.workspaceCwd && (latestRun.worktreePath || latestRun.worktreeBranch)) {
    const gitRoot = await resolveGitRoot(latestRun.workspaceCwd);
    if (gitRoot) {
      await removeWorkflowWorktree(gitRoot, latestRun.worktreePath, latestRun.worktreeBranch);
    }
  }

  const now = Date.now();
  for (const st of latestRun.stages) {
    if (st.status === "running" || st.status === "waiting") {
      upsertWorkflowStageRun({
        runId: latestRun.id,
        stageIndex: st.stageIndex,
        stageKey: st.stageKey,
        role: st.role,
        status: "skipped",
        stepsCount: st.stepsCount,
        durationMs: st.startedAt ? Math.max(0, now - st.startedAt) : st.durationMs,
        finishedAt: now,
      });
    }
  }

  const updated = updateWorkflowRun(latestRun.id, {
    status: "discarded",
    worktreePath: null,
    worktreeBranch: null,
    finishedAt: now,
  });
  if (latestRun.taskId) {
    updateEngineeringTask(latestRun.taskId, { status: "backlog", activeRunId: null });
  }
  invalidateEngineeringMetricsCache();
  return { ok: true, message: "Workflow worktree discarded cleanly.", run: updated };
}
