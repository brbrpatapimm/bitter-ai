import "server-only";

import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { runProjectVerification } from "@/lib/project-intel";
import { extractVerifyErrorWindow } from "@/lib/swe-diagnostics";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import type { MutatingExecutionContext } from "@/lib/workflow/types";

export interface VerificationStageOutcome {
  aborted: boolean;
  verifyStatus: "pending" | "passed" | "failed" | "skipped";
  verifyCommand: string | null;
  verifyOutput: string | null;
  exitCode: number;
}

export async function runVerificationGateStage(
  ctx: MutatingExecutionContext,
  verifyIdx: number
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

  const noVerifier = /no recognized package manager\/test runner/i.test(verRes.output || "");
  const verifyCommand = verRes.command || "verify:auto";
  const verifyOutput = extractVerifyErrorWindow({
    exitCode: verRes.exitCode,
    output: verRes.output,
  });
  const verifyStatus: "passed" | "failed" | "skipped" = noVerifier
    ? "skipped"
    : verRes.exitCode === 0
      ? "passed"
      : "failed";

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
            ? "No automatic test runner detected."
            : `${verifyCommand} failed (exit ${verRes.exitCode}).`,
      findings: [],
      verification: {
        command: verifyCommand,
        exitCode: verRes.exitCode,
        passed: verifyStatus !== "failed",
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
  };
}
