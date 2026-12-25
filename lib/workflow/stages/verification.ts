import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { updateWorkflowRun, upsertWorkflowStageRun } from "@/lib/engineering-store";
import { appendVerificationEvidenceRecord } from "@/lib/engineering/verification-evidence-store";
import { executeLocalShellCommand } from "@/lib/local-fs/shell-command";
import { runProjectVerification } from "@/lib/project-intel";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { extractVerifyErrorWindow } from "@/lib/swe-diagnostics";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { computePatchFingerprint } from "@/lib/workflow/review-loop-guard";
import {
  buildExplicitNegativeControlEvidence,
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

const TRIVIAL_NOOP_CMD_RE = /^(?:true|:|echo\b.*|exit\s+0)$/i;

/**
 * Normalizes a shell/npm command string for duplicate-check comparison so
 * trivial whitespace or casing differences cannot bypass independence checks.
 */
function normalizeCommandSignature(cmd: string): string {
  return cmd.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Resolves the effective underlying script body for an `npm test` or
 * `npm run <script>` command using package.json, falling back to the raw command.
 */
function resolveEffectiveCommandBody(
  cmd: string,
  scripts: Record<string, unknown>
): string {
  const normalized = normalizeCommandSignature(cmd);
  if (/^npm\s+test(?:\s+--.*)?$/.test(normalized) && typeof scripts.test === "string") {
    return normalizeCommandSignature(scripts.test);
  }
  const runMatch = normalized.match(/^npm\s+run(?:-script)?\s+([^\s]+)(?:\s+--.*)?$/);
  if (runMatch) {
    const scriptKey = Object.keys(scripts).find((k) => k.toLowerCase() === runMatch[1]);
    if (scriptKey && typeof scripts[scriptKey] === "string") {
      return normalizeCommandSignature(scripts[scriptKey] as string);
    }
  }
  return normalized;
}

/**
 * Resolves an explicit, runner-configured independent negative-control check.
 * Never infers negative controls from free-form test names in stdout, and rejects
 * commands whose invocation or underlying package.json script body duplicates the
 * primary verification command.
 */
function resolveExplicitNegativeControlSpec(
  workCwd: string,
  primaryVerifyCommand?: string | null
): {
  command: string;
  controlId: string;
} | null {
  let scripts: Record<string, unknown> = {};
  try {
    const pkgPath = path.join(workCwd, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8").replace(/^\uFEFF/, "")) as { scripts?: Record<string, unknown> };
      scripts = pkg.scripts ?? {};
    }
  } catch {
    scripts = {};
  }

  const primaryRaw = primaryVerifyCommand ? normalizeCommandSignature(primaryVerifyCommand) : "";
  const primaryBody = primaryVerifyCommand ? resolveEffectiveCommandBody(primaryVerifyCommand, scripts) : "";
  const isDuplicateOfPrimary = (candidateCmd: string, candidateBody?: string): boolean => {
    if (!primaryRaw) return false;
    const candRaw = normalizeCommandSignature(candidateCmd);
    const candBody = candidateBody
      ? normalizeCommandSignature(candidateBody)
      : resolveEffectiveCommandBody(candidateCmd, scripts);
    return (
      candRaw === primaryRaw ||
      (Boolean(candBody) && candBody === primaryBody) ||
      (Boolean(candBody) && candBody === primaryRaw) ||
      (Boolean(primaryBody) && candRaw === primaryBody)
    );
  };

  try {
    const manifestPath = path.join(workCwd, ".bitter", "verification.json");
    if (fs.existsSync(manifestPath)) {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
      const cmd = typeof parsed.negativeControlCommand === "string" ? parsed.negativeControlCommand.trim() : "";
      if (cmd && !TRIVIAL_NOOP_CMD_RE.test(cmd)) {
        if (isDuplicateOfPrimary(cmd)) return null;
        const declaredId =
          typeof parsed.negativeControlId === "string" && parsed.negativeControlId.trim()
            ? parsed.negativeControlId.trim()
            : `manifest_${crypto.createHash("sha256").update(cmd).digest("hex").slice(0, 10)}`;
        return { command: cmd, controlId: declaredId };
      }
    }
  } catch {
    // Malformed manifest fails closed (no negative_control evidence)
    return null;
  }

  for (const key of ["test:negative-control", "test:negative", "negative-control"]) {
    const scriptBody = typeof scripts[key] === "string" ? (scripts[key] as string).trim() : "";
    if (scriptBody && !TRIVIAL_NOOP_CMD_RE.test(scriptBody)) {
      const command = `npm run ${key}`;
      if (isDuplicateOfPrimary(command, scriptBody)) return null;
      return {
        command,
        controlId: `pkg_${key.replace(/[^a-z0-9_-]/gi, "_")}`,
      };
    }
  }

  return null;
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
  let negativeControlEvidence: TrustedVerificationEvidence | null = null;
  if (
    unitEvidence.kind === "unit" &&
    unitEvidence.status === "passed" &&
    unitEvidence.assertionsCountKnown !== false &&
    unitEvidence.assertionsExecuted > 0
  ) {
    const negSpec = resolveExplicitNegativeControlSpec(workCwd, verifyCommand);
    if (negSpec && !signal.aborted) {
      const negRes = await executeLocalShellCommand(negSpec.command, workCwd, {
        timeoutMs: 60_000,
        signal,
      });
      if (!signal.aborted) {
        const negParsed = parseVerificationOutput(negSpec.command, negRes.output || "", negRes.exitCode);
        negativeControlEvidence = buildExplicitNegativeControlEvidence({
          runId,
          patchFingerprint,
          generation,
          controlId: negSpec.controlId,
          command: negSpec.command,
          exitCode: negRes.exitCode,
          parsed: negParsed,
          rawOutput: negRes.output || "",
        });
      }
    }
  }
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
