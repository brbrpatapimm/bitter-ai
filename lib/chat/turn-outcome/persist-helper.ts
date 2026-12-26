import "server-only";

import { randomUUID } from "crypto";
import { evaluateTurnOutcome, type TurnCompletionOutcome } from "@/lib/prompt-queue";
import { classifyTurnTaskKind, validateVerificationEvidenceScope } from "@/lib/chat/turn-outcome/decision";
import { inspectTurnPatchEvidence } from "@/lib/chat/turn-outcome/evidence";
import { analyzeTestIntegrity } from "@/lib/chat/turn-outcome/verifier";
import type { TurnEvidenceManifest, TurnPartialDetails, VerificationEvidence } from "@/lib/chat/turn-outcome/types";
import type { AgentToolItem } from "@/lib/types";
import type { ToolTurnState } from "@/lib/chat/tools/context";
import type { TurnRunProgress } from "@/lib/chat/turn-progress";

const ALREADY_SATISFIED_RE =
  /\b(already\s+(?:satisfied|implemented|present|fixed|up\s+to\s+date|matches|meets)|no\s+changes?\s+(?:needed|required)|no\s+(?:failing\s+tests?\s+(?:or\s+)?|code\s+)?(?:fix(?:es)?|edits?|patches?|modifications?)\s+(?:were\s+|are\s+)?(?:needed|required)|sudah\s+(?:sesuai|terpenuhi|benar|ada|diperbaiki)|tidak\s+(?:perlu\s+perubahan|ada\s+(?:perbaikan|bug|error))|semua\s+(?:tes|test)\s+(?:sudah\s+)?lulus)\b/i;

const CONDITIONAL_FIX_PROMPT_RE =
  /\b(fix\s+any|if\s+(?:any|needed|failing)|perbaiki\s+(?:jika|kalau|yang\s+gagal))\b/i;

function resolveVerificationEvidence(
  toolTurn: ToolTurnState,
  currentFingerprint: string | null,
  expectedRunId?: string | null
): VerificationEvidence {
  const base = toolTurn.verificationEvidence;
  const fallbackStatus = toolTurn.verification.status;
  const fallbackReason = "reason" in toolTurn.verification ? toolTurn.verification.reason : null;
  if (!base) {
    return {
      status: fallbackStatus, command: null, exitCode: null, ranAt: null,
      kind: null, reason: fallbackReason, currentFingerprint, stale: false,
    };
  }
  const scoped = validateVerificationEvidenceScope(base, {
    runId: expectedRunId ?? null,
    currentFingerprint,
  }) ?? base;
  return {
    ...scoped,
    status: fallbackStatus === "pending" && scoped.status === "passed" ? "pending" : scoped.status,
    currentFingerprint,
    stale: Boolean(scoped.stale),
  };
}

function summarizeToolCounts(
  collectedToolItems: AgentToolItem[],
  failedEditAttempts: number
): { total: number; succeeded: number; failed: number } {
  let total = 0;
  let failed = failedEditAttempts;
  for (const item of collectedToolItems) {
    if (item.kind === "write_file") {
      total += 1;
      if (item.status === "rejected" || item.status === "denied") failed += 1;
    } else if (item.kind === "run_command") {
      total += 1;
      if (item.status === "denied" || (typeof item.exitCode === "number" && item.exitCode !== 0)) {
        failed += 1;
      }
    }
  }
  return { total: Math.max(total, failed), succeeded: Math.max(0, total - failed), failed };
}

function hasAwaitingApprovalItem(items: AgentToolItem[]): boolean {
  return items.some(
    (i) =>
      (i.kind === "ask_user" && !i.id.startsWith("ask_auto_")) ||
      i.kind === "plan_approval" ||
      (i.kind === "write_file" && i.status === "pending") ||
      (i.kind === "run_command" && i.status === "pending")
  );
}

function buildPartialDetails(
  toolTurn: ToolTurnState,
  turnProgress: TurnRunProgress,
  appliedCount: number
): TurnPartialDetails | null {
  if (!turnProgress.exitedByLimit || appliedCount === 0) return null;
  const remaining = toolTurn.currentPlanSteps
    .filter((s) => s.status !== "done" && s.status !== "skipped")
    .map((s) => s.title);
  return {
    completedCount: toolTurn.currentPlanSteps.filter((s) => s.status === "done").length,
    totalCount: toolTurn.currentPlanSteps.length || undefined,
    remainingItems: remaining.length > 0 ? remaining : ["Step limit reached before completion."],
  };
}

function resolveTurnGuardFlags(
  toolTurn: ToolTurnState,
  turnProgress: TurnRunProgress,
  appliedCount: number,
  collectedToolItems: AgentToolItem[],
  overrides?: {
    hasAwaitingApproval?: boolean;
    effectiveLoopBreakerTriggered?: boolean;
    effectiveStuckDetected?: boolean;
  }
) {
  const hasAnswer = toolTurn.assistantText.trim().length > 0;
  return {
    awaitingApproval: overrides?.hasAwaitingApproval ?? hasAwaitingApprovalItem(collectedToolItems),
    effectiveLoopBreaker:
      overrides?.effectiveLoopBreakerTriggered ??
      (turnProgress.exitedByLoopBreaker || (toolTurn.unrecoveredLoopBreaker && !hasAnswer)),
    effectiveStuck:
      overrides?.effectiveStuckDetected ??
      ((turnProgress.exitedByLimit && !turnProgress.exitedByLoopBreaker && appliedCount === 0) ||
        toolTurn.unrecoveredTestStuckDetector ||
        (toolTurn.unrecoveredStuckDetector && !hasAnswer)),
  };
}

export function isEditAlreadySatisfied(
  taskKind: string,
  appliedCount: number,
  failedEdits: number,
  rejectedCount: number,
  assistantText: string,
  opts?: { message?: string; verification?: VerificationEvidence | null }
): boolean {
  if (taskKind !== "edit" || appliedCount !== 0 || failedEdits !== 0 || rejectedCount !== 0) {
    return false;
  }
  if (ALREADY_SATISFIED_RE.test(assistantText)) return true;
  const v = opts?.verification;
  const verifiedCleanPass =
    Boolean(v) &&
    v!.status === "passed" &&
    v!.exitCode === 0 &&
    !v!.stale &&
    !v!.modifiedDuringRun;
  return verifiedCleanPass && CONDITIONAL_FIX_PROMPT_RE.test(opts?.message || "");
}

const SHELL_FILE_MUTATION_RE =
  /\b(?:Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|Remove-Item)\b|\[(?:System\.)?IO\.File\]::Write(?:AllText|AllLines|AllBytes)|\b(?:fs\.)?(?:writeFile|appendFile)(?:Sync)?\s*\(|\bwrite_(?:text|bytes)\s*\(|\bopen\s*\([^)]*['"][wa]\+?['"]|\bsed\s+-i\b/i;

function hasSuccessfulShellFileMutation(items: AgentToolItem[]): boolean {
  return items.some(
    (item) =>
      item.kind === "run_command" &&
      item.status === "executed" &&
      item.exitCode === 0 &&
      typeof item.command === "string" &&
      SHELL_FILE_MUTATION_RE.test(item.command)
  );
}

export function buildPersistedTurnOutcome(params: {
  aborted: boolean;
  message?: string;
  isPlanMode?: boolean;
  turnMode?: string;
  traceTurnId?: string;
  userMessageId: string | null;
  turnCheckpointId: string;
  canUseLocalFs: boolean;
  toolTurn: ToolTurnState;
  turnProgress: TurnRunProgress;
  collectedToolItems: AgentToolItem[];
  guardOverrides?: {
    hasAwaitingApproval?: boolean;
    effectiveLoopBreakerTriggered?: boolean;
    effectiveStuckDetected?: boolean;
  };
}): TurnCompletionOutcome {
  const {
    aborted, message, isPlanMode, turnMode, traceTurnId, userMessageId,
    turnCheckpointId, canUseLocalFs, toolTurn, turnProgress, collectedToolItems, guardOverrides,
  } = params;
  const patchInspect = inspectTurnPatchEvidence(collectedToolItems, toolTurn.currentLocalCwd, canUseLocalFs);
  const testIntegrity = analyzeTestIntegrity(patchInspect.effectiveDiffs);
  const verification = resolveVerificationEvidence(toolTurn, patchInspect.manifest.contentFingerprint, traceTurnId ?? null);
  const appliedCount = patchInspect.manifest.effectiveAppliedPaths.length;
  const failedEdits = toolTurn.failedEditAttempts ?? 0;
  const { awaitingApproval, effectiveLoopBreaker, effectiveStuck } = resolveTurnGuardFlags(
    toolTurn, turnProgress, appliedCount, collectedToolItems, guardOverrides
  );

  const taskKind = classifyTurnTaskKind({
    message,
    isPlanMode,
    turnMode,
    hadFileEdits: toolTurn.hadFileEdits || appliedCount > 0,
    hadEditAttempt: Boolean(toolTurn.hadEditAttempt) || patchInspect.manifest.proposedPaths.length > 0,
    hadVerification: verification.ranAt !== null,
  });
  const partialDetails = buildPartialDetails(toolTurn, turnProgress, appliedCount);

  const evidence: TurnEvidenceManifest = {
    runId: traceTurnId ?? `run_${randomUUID().slice(0, 12)}`,
    turnId: userMessageId ?? traceTurnId ?? turnCheckpointId,
    taskKind,
    checkpointId: turnCheckpointId,
    patches: patchInspect.manifest,
    verification,
    testIntegrity,
    toolSummary: summarizeToolCounts(collectedToolItems, failedEdits),
    partialDetails,
    terminalLockedAt: new Date().toISOString(),
  };

  const evaluated = evaluateTurnOutcome({
    aborted,
    errored: false,
    awaitingApproval,
    stuckDetected: effectiveStuck,
    loopBreakerTriggered: effectiveLoopBreaker,
    verificationFailed: toolTurn.verification.status === "failed",
    exitedByLimit: turnProgress.exitedByLimit,
    taskKind,
    effectiveAppliedCount: appliedCount,
    shellFileMutation: hasSuccessfulShellFileMutation(collectedToolItems),
    failedEditAttempts: failedEdits,
    rejectedProposalsCount: patchInspect.manifest.rejectedPaths.length,
    alreadySatisfied:
      Boolean(toolTurn.hadSessionDocWrite) ||
      isEditAlreadySatisfied(
        taskKind,
        appliedCount,
        failedEdits,
        patchInspect.manifest.rejectedPaths.length,
        toolTurn.assistantText,
        { message, verification }
      ),
    hasConflict: Boolean(toolTurn.hadCheckpointConflict),
    conflictDetail: toolTurn.lastConflictDetail ?? null,
    partialDetails,
    verification,
    testIntegrity,
    checkpointId: turnCheckpointId,
    evidence,
  });
  if (evaluated.evidence) evaluated.evidence.noChangesReason = evaluated.noChangesReason ?? null;
  return evaluated;
}
