import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { appendVerificationEvidenceRecord } from "@/lib/engineering/verification-evidence-store";
import { runProjectVerification } from "@/lib/project-intel";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { extractVerifyErrorWindow } from "@/lib/swe-diagnostics";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import {
  buildNegativeControlEvidenceFromStageResult,
  buildUnitEvidenceFromStageResult,
  classifyWorkflowChangeClasses,
} from "@/lib/workflow/verification-decision";
import {
  selectImpactVerificationPlan,
  verifyImpactPlanFreshness,
  type ImpactVerificationSelection,
} from "@/lib/testing/impact-verification";
import type { TrustedVerificationEvidence, VerificationChangeClass } from "@/lib/testing/verification-gate";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export interface VerificationStageOutcome {
  aborted: boolean;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  verifyCommand: string | null;
  verifyOutput: string | null;
  exitCode: number;
  patchFingerprint?: string;
  changeClasses?: VerificationChangeClass[];
  verificationEvidence?: TrustedVerificationEvidence[];
  impactSelection?: ImpactVerificationSelection;
  impactPlanRefreshed?: boolean;
}

export async function runVerificationGateStage(
  ctx: MutatingExecutionContext,
  verifyIdx: number,
  options?: { generation?: number; extraEvidence?: TrustedVerificationEvidence[] }
): Promise<VerificationStageOutcome> {
  const { runId, gitRoot, workCwd, signal } = ctx;
  const tVer = Date.now();

  updateWorkflowRun(runId, { currentStage: "verify" });
  upsertWorkflowStageRun({
    runId,
    stageIndex: verifyIdx,
    stageKey: "verify",
    role: "Verify Gate",
    status: "running",
    startedAt: tVer,
  });

  let latestDiffForVer = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) {
    return {
      aborted: true,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      exitCode: 0,
    };
  }

  let fullFiles = latestDiffForVer.fullChangedFiles ?? latestDiffForVer.changedFiles;
  let impactSelection = selectImpactVerificationPlan({
    cwd: workCwd,
    changedFiles: fullFiles,
  });
  let impactPlanRefreshed = false;

  let verRes = await runProjectVerification(workCwd, "auto", {
    touchedPaths: fullFiles,
  });
  if (signal.aborted) {
    return {
      aborted: true,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      exitCode: 0,
    };
  }

  // Re-check impact plan freshness before accepting verification output (N71C)
  const postDiff = await inspectWorktreeDiff(workCwd, gitRoot);
  if (!signal.aborted) {
    const postFiles = postDiff.fullChangedFiles ?? postDiff.changedFiles;
    const freshness = verifyImpactPlanFreshness({
      previous: impactSelection,
      cwd: workCwd,
      currentChangedFiles: postFiles,
    });
    if (freshness.stale && freshness.refreshed) {
      impactPlanRefreshed = true;
      latestDiffForVer = postDiff;
      fullFiles = postFiles;
      impactSelection = freshness.refreshed;
      verRes = await runProjectVerification(workCwd, "auto", {
        touchedPaths: fullFiles,
      });
    }
  }
  if (signal.aborted) {
    return {
      aborted: true,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      exitCode: 0,
    };
  }

  const noVerifier =
    verRes.status === "unavailable" ||
    verRes.status === "skipped" ||
    /no recognized package manager\/test runner/i.test(verRes.output || "");
  const verifyCommand = verRes.command || "verify:auto";
  const parsedOutput = parseVerificationOutput(verifyCommand, verRes.output || "", verRes.exitCode);
  const verifyOutput = extractVerifyErrorWindow({
    exitCode: verRes.exitCode,
    output: verRes.output,
  });
  const verifyStatus: "passed" | "failed" | "skipped" = noVerifier
    ? "skipped"
    : parsedOutput.effectiveStatus === "passed"
      ? "passed"
      : parsedOutput.effectiveStatus === "skipped"
        ? "skipped"
        : "failed";

  const generation = options?.generation ?? (ctx.run?.autoFixRounds ?? 0) + 1;
  const patchFingerprint =
    latestDiffForVer.patchFingerprint ??
    computePatchFingerprint({
      changedFiles: fullFiles,
      diffPreview: latestDiffForVer.diffPreview,
      baseSha: latestDiffForVer.baseSha,
      patchManifest: latestDiffForVer.patchManifest,
      manifestComplete: latestDiffForVer.manifestComplete,
    });
  const changeClasses = classifyWorkflowChangeClasses(fullFiles);
  const unitEvidence = buildUnitEvidenceFromStageResult({
    runId,
    patchFingerprint,
    generation,
    verifyCommand,
    verifyStatus,
    exitCode: verRes.exitCode,
    parsed: parsedOutput,
  });
  const negativeControlEvidence =
    unitEvidence.kind === "unit" &&
    unitEvidence.assertionsCountKnown !== false &&
    unitEvidence.assertionsExecuted > 0
      ? buildNegativeControlEvidenceFromStageResult({
          runId,
          patchFingerprint,
          generation,
          verifyCommand,
          rawOutput: verRes.output || "",
          exitCode: verRes.exitCode,
          verifyStatus,
        })
      : null;
  const verificationEvidence: TrustedVerificationEvidence[] = [
    unitEvidence,
    ...(negativeControlEvidence ? [negativeControlEvidence] : []),
    ...(options?.extraEvidence ?? []),
  ];
  const ownerId = ctx.run?.workspaceId ? `ws-owner:${ctx.run.workspaceId}` : "local";
  const workspaceId = ctx.run?.workspaceId ?? "default";
  try {
    for (const ev of verificationEvidence) {
      appendVerificationEvidenceRecord({
        ownerId,
        workspaceId,
        runId,
        taskId: ctx.run?.taskId ?? null,
        attempt: generation,
        evidence: ev,
      });
    }
  } catch {
    // Non-fatal in mocked unit-test environments without SQLite DB
  }

  upsertWorkflowStageRun({
    runId,
    stageIndex: verifyIdx,
    stageKey: "verify",
    role: "Verify Gate",
    status: verifyStatus === "failed" ? "failed" : "done",
    stepsCount: 1,
    durationMs: Date.now() - tVer,
    finishedAt: Date.now(),
    handoff: {
      scopeFiles: latestDiffForVer.changedFiles,
      summary:
        verifyStatus === "passed"
          ? `${verifyCommand} passed (exit 0).`
          : verifyStatus === "skipped"
            ? parsedOutput.zeroTestsDetected || parsedOutput.allTestsSkipped
              ? parsedOutput.reason || "Verification skipped (0 passing tests)."
              : "No automatic test runner detected."
            : `${verifyCommand} failed (exit ${verRes.exitCode}).`,
      findings: [],
      patchFingerprint,
      generation,
      changeClasses,
      verificationEvidence: verificationEvidence as unknown as Array<Record<string, unknown>>,
      verification: {
        command: verifyCommand,
        exitCode: verRes.exitCode,
        passed: verifyStatus === "passed",
        outputTail: (verifyOutput ?? "").slice(-1500),
      },
    },
  });

  updateWorkflowRun(runId, {
    changedFiles: latestDiffForVer.changedFiles,
    diffPreview: latestDiffForVer.diffPreview,
    verifyStatus,
    verifyCommand,
    verifyOutput,
  });

  return {
    aborted: false,
    verifyStatus,
    verifyCommand,
    verifyOutput,
    exitCode: verRes.exitCode,
    patchFingerprint,
    changeClasses,
    verificationEvidence,
    impactSelection,
    impactPlanRefreshed,
  };
}
