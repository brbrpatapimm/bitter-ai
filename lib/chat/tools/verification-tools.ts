import fs from "node:fs";
import path from "node:path";
import { isOneOf } from "@/lib/chat/tools/arguments";
import { shouldAutoEscalateToTournament } from "@/lib/adversarial-critic";
import { runProjectVerification, type ProjectVerificationResult } from "@/lib/project-intel";
import { listWorkspaceCheckpoints, rollbackToCheckpoint } from "@/lib/checkpoints";
import type { CommandRequest } from "@/lib/types";

import {
  invalidateTurnVerification,
  projectVerificationState,
  type ToolExecutionContext,
  type ToolExecutionResult,
} from "./context";
import { inspectTurnPatchEvidence } from "@/lib/chat/turn-diff";

export async function handleRunVerification(
  context: Pick<
    ToolExecutionContext,
    | "args" | "call" | "canUseLocalFs" | "chatMessages" | "collectedToolItems" | "send"
    | "toolTurn" | "toolsUsed" | "isPlanMode" | "isDesktopControlTurn"
  >,
): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    call,
    collectedToolItems,
    toolsUsed,
    send,
    chatMessages,
    toolTurn,
    isPlanMode,
    isDesktopControlTurn,
   } = context;
  const rawKind = String(args.kind ?? "auto");
  const kind: "auto" | "typecheck" | "lint" | "test" | "build" =
    isOneOf(rawKind, ["typecheck", "lint", "test", "build"])
      ? rawKind
      : "auto";
  const patchSnap = inspectTurnPatchEvidence(collectedToolItems, toolTurn.currentLocalCwd, canUseLocalFs);
  const touchedPaths =
    patchSnap.manifest.effectiveAppliedPaths.length > 0
      ? patchSnap.manifest.effectiveAppliedPaths
      : patchSnap.manifest.writtenPaths;
  const res: ProjectVerificationResult = canUseLocalFs
    ? await runProjectVerification(toolTurn.currentLocalCwd, kind, {
        ...(touchedPaths.length > 0 ? { touchedPaths } : {}),
      })
    : { status: "unavailable", ok: false, command: "", exitCode: 1, output: "Requires local desktop mode" };
  toolTurn.verification = projectVerificationState(res);
  toolTurn.verificationEvidence = {
    status: res.status,
    command: res.command || `verify:${kind}`,
    exitCode: res.exitCode,
    ranAt: new Date().toISOString(),
    kind,
    reason: res.status === "passed" ? null : res.output.slice(0, 300),
    testCounts: res.testCounts,
    zeroTestsDetected: res.zeroTestsDetected,
    allTestsSkipped: res.allTestsSkipped,
    verifiedFingerprint: patchSnap.manifest.contentFingerprint,
    currentFingerprint: patchSnap.manifest.contentFingerprint,
    stale: false,
    reproductionVerified: res.status === "passed" && toolTurn.hadPreEditVerificationFailure,
    regressionOnly: res.status === "passed" && !toolTurn.hadPreEditVerificationFailure,
  };
  if (res.status === "failed" && !toolTurn.hadFileEdits) {
    toolTurn.hadPreEditVerificationFailure = true;
  }
  toolsUsed.push("run_verification");
  send("tool_call", { name: "run_verification", path: res.command || kind });

  let tournamentEscalationHint: string | null = null;
  if (res.status === "passed" || res.status === "failed") {
    const verReq: CommandRequest = {
      id: call.id,
      kind: "run_command",
      command: res.command || `verify:${kind}`,
      allowed: true,
      output: res.output,
      exitCode: res.exitCode,
      status: "executed",
    };
    collectedToolItems.push(verReq);
    send("command_request", { ...verReq, cwd: toolTurn.currentLocalCwd });
    if (res.status === "passed") {
      toolTurn.consecutivePostEditTestFailures = 0;
      toolTurn.unrecoveredLoopBreaker = false;
      toolTurn.unrecoveredStuckDetector = false;
      toolTurn.unrecoveredTestStuckDetector = false;
    } else if (toolTurn.hadFileEdits) {
      toolTurn.consecutivePostEditTestFailures += 1;
      const isGitRepo =
        canUseLocalFs && fs.existsSync(path.join(toolTurn.currentLocalCwd, ".git"));
      if (
        shouldAutoEscalateToTournament({
          consecutiveVerifyFailures: toolTurn.consecutivePostEditTestFailures,
          alreadyEscalated: toolTurn.tournamentEscalationSuggested,
          isGitRepo,
          isLocalMode: canUseLocalFs,
          isPlanMode,
          isDesktopControlTurn,
          hadFileEdits: toolTurn.hadFileEdits,
        })
      ) {
        toolTurn.tournamentEscalationSuggested = true;
        tournamentEscalationHint =
          `[AUTO-ESCALATION] Verification failed ${toolTurn.consecutivePostEditTestFailures} consecutive times after edits. Call solve_with_tournament(problem="...", verify_command="${(res.command || "auto").slice(0, 120)}") to race 2 diverse model families in isolated Git worktrees.`;
      }
    }
  } else {
    send("status", { message: res.output });
  }
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      ...res,
      ...(tournamentEscalationHint ? { tournamentEscalationHint } : {}),
    }),
  });
}

export async function handleListCheckpoints(
  context: Pick<
    ToolExecutionContext,
    "call" | "canUseLocalFs" | "chatMessages" | "send" | "toolTurn"
  >,
): Promise<ToolExecutionResult> {
  const { send, canUseLocalFs, chatMessages, call, toolTurn } = context;
  send("tool_call", { name: "list_checkpoints", path: toolTurn.currentLocalCwd });
  const checkpoints = canUseLocalFs
    ? await listWorkspaceCheckpoints(toolTurn.currentLocalCwd)
    : [];
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify({
      ok: canUseLocalFs,
      cwd: toolTurn.currentLocalCwd,
      checkpoints,
    }),
  });
}

export async function handleRollbackCheckpoint(
  context: Pick<
    ToolExecutionContext,
    "args" | "call" | "canUseLocalFs" | "chatMessages" | "send" | "toolTurn" | "toolsUsed"
  >,
): Promise<ToolExecutionResult> {
  const {
    args,
    send,
    canUseLocalFs,
    toolsUsed,
    chatMessages,
    call,
    toolTurn,
   } = context;
  const requestedCpId =
    typeof args.checkpoint_id === "string" && args.checkpoint_id.trim()
      ? args.checkpoint_id.trim()
      : undefined;
  send("tool_call", {
    name: "rollback_checkpoint",
    path: requestedCpId || "latest",
  });
  try {
    if (!canUseLocalFs) {
      throw new Error("Checkpoints require local workspace mode.");
    }
    const rb = await rollbackToCheckpoint({
      cwd: toolTurn.currentLocalCwd,
      checkpointId: requestedCpId,
    });
    toolsUsed.push("rollback_checkpoint");
    if (rb.restored.length > 0 || rb.deleted.length > 0) {
      invalidateTurnVerification(toolTurn);
    }
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: rb.status === "completed" || rb.status === "unchanged" || (rb.skipped.length === 0 && (rb.restored.length > 0 || rb.deleted.length > 0)),
        ...rb,
      }),
    });
  } catch (rbErr) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: rbErr instanceof Error ? rbErr.message : String(rbErr),
      }),
    });
  }
}
