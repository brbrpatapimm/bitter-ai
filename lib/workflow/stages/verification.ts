import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runProjectVerification } from "@/lib/project-intel";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { extractVerifyErrorWindow } from "@/lib/swe-diagnostics";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import {
  buildUnitEvidenceFromStageResult,
  classifyWorkflowChangeClasses,
} from "@/lib/workflow/verification-decision";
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

  const latestDiffForVer = await inspectWorktreeDiff(workCwd, gitRoot);
  if (signal.aborted) {
    return {
      aborted: true,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      exitCode: 0,
    };
  }

  const verRes = await runProjectVerification(workCwd, "auto", {
    touchedPaths: latestDiffForVer.changedFiles,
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
  const patchFingerprint = computePatchFingerprint({
    changedFiles: latestDiffForVer.changedFiles,
    diffPreview: latestDiffForVer.diffPreview,
  });
  const changeClasses = classifyWorkflowChangeClasses(latestDiffForVer.changedFiles);
  const unitEvidence = buildUnitEvidenceFromStageResult({
    runId,
    patchFingerprint,
    generation,
    verifyCommand,
    verifyStatus,
    exitCode: verRes.exitCode,
    parsed: parsedOutput,
  });
  const verificationEvidence: TrustedVerificationEvidence[] = [
    unitEvidence,
    ...(options?.extraEvidence ?? []),
  ];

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
  };
}
