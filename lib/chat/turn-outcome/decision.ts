import type {
  CanonicalTurnStatus,
  LegacyPauseReason,
  NoChangesReason,
  TestIntegrityReport,
  TurnEvidenceManifest,
  TurnOutcomeDecisionInput,
  TurnOutcomeItem,
  TurnTaskKind,
  UnifiedTurnOutcome,
  VerificationEvidence,
} from "./types";

export type { LegacyPauseReason, TurnOutcomeDecisionInput, UnifiedTurnOutcome };

const EDIT_REQUEST_RE =
  /\b(fix|edit|modify|update|change|refactor|implement|create|add|remove|delete|patch|rewrite|rename|migrate|build|perbaiki|ubah|editkan|buatkan|tambahkan|hapus|migrasi|implementasikan)\b/i;

const VERIFY_ONLY_RE =
  /^\s*(?:run\s+(?:tests?|verification|lint|typecheck|build)|verify|check\s+(?:tests?|types?|build)|jalankan\s+(?:tes|test|verifikasi|lint|build))\b/i;

const ANALYSIS_RE =
  /\b(explain|analyze|analyse|audit|review|inspect|compare|summarize|summarise|what\s+is|why\s+does|how\s+does|jelaskan|analisa|analisis|tinjau|periksa|apa\s+itu|mengapa|kenapa|bagaimana)\b/i;

const PLAN_OR_NO_WRITE_RE =
  /\b(?:plan\s+only|read[\s-]only|do\s+not\s+(?:create|edit|modify|write|change)|don'?t\s+(?:create|edit|modify|write|change)|without\s+(?:editing|modifying|writing|creating)|jangan\s+(?:ubah|edit|buat|tulis|modifikasi))\b/i;

const QUESTION_LEAD_RE =
  /^\s*(?:what|why|how|which|should|would|could|can|is|are|do|does|explain|compare|apa|apakah|kenapa|mengapa|bagaimana|jelaskan|mending|lebih\s+baik|manakah|mana\s+yang|sebaiknya|haruskah|bandingkan)\b/i;

const FALSE_ALL_PASSED_RE =
  /\b(all\s+tests?\s+passed|everything\s+passed|fully\s+verified|verified\s+cleanly|semua\s+tes\s+lulus|semuanya\s+lulus|berhasil\s+diverifikasi|terverifikasi\s+penuh)\b/i;

const PAUSE_LABELS: Record<LegacyPauseReason, string> = {
  error: "Previous turn ended with an error.",
  aborted: "Previous turn was stopped by user.",
  stuck: "Stuck detector triggered on previous turn.",
  loop_breaker: "Loop breaker triggered on previous turn.",
  awaiting_approval: "Agent is waiting for your approval or reply.",
  verification_failed: "Verification failed on previous turn.",
  restored: "Queue restored after restart.",
  partial: "Previous turn completed only partially and requires review.",
  conflict: "Conflict detected on target files; review required.",
  no_changes: "No patch was produced for the requested edit.",
  blocked: "Previous turn is blocked on an unmet prerequisite.",
};

const STATUS_LABELS: Record<CanonicalTurnStatus, string> = {
  verified: "Verified",
  completed_unverified: "Unverified",
  partial: "Partial",
  blocked: "Blocked",
  failed: "Failed",
  cancelled: "Cancelled",
  no_changes: "No changes",
};

interface OutcomeBaseMeta {
  taskKind: TurnTaskKind;
  checkpointId?: string | null;
  evidence?: TurnEvidenceManifest;
}

export function classifyTurnTaskKind(input: {
  message?: string;
  isPlanMode?: boolean;
  turnMode?: string;
  hadFileEdits?: boolean;
  hadEditAttempt?: boolean;
  hadVerification?: boolean;
}): TurnTaskKind {
  if (input.isPlanMode || input.turnMode === "plan") return "plan";
  if (input.hadFileEdits || input.hadEditAttempt) return "edit";
  const msg = (input.message || "").trim();
  if (PLAN_OR_NO_WRITE_RE.test(msg)) return "plan";
  if (VERIFY_ONLY_RE.test(msg)) return "verify";
  const msgForEditIntent = msg.replace(/\bjson\s+patch\b/gi, "");
  if (EDIT_REQUEST_RE.test(msgForEditIntent) && !QUESTION_LEAD_RE.test(msg)) return "edit";
  if (input.hadVerification && !msg) return "verify";
  return ANALYSIS_RE.test(msg) ? "analysis" : "question";
}

export function getCanonicalPauseLabel(reason: LegacyPauseReason | null, detail?: string | null): string {
  return detail && detail.trim() ? detail.trim() : reason ? PAUSE_LABELS[reason] : "Queue paused.";
}

function makeOutcome(
  meta: OutcomeBaseMeta,
  fields: Omit<UnifiedTurnOutcome, "taskKind" | "checkpointId" | "evidence">
): UnifiedTurnOutcome {
  return {
    taskKind: meta.taskKind,
    ...fields,
    ...(meta.checkpointId !== undefined ? { checkpointId: meta.checkpointId } : {}),
    ...(meta.evidence ? { evidence: meta.evidence } : {}),
  };
}

function isFreshVerificationPass(v?: VerificationEvidence | null): boolean {
  return Boolean(
    v &&
      v.status === "passed" &&
      !v.stale &&
      !v.modifiedDuringRun &&
      !v.zeroTestsDetected &&
      !v.allTestsSkipped &&
      !v.helpOrMetaOutputDetected &&
      !v.unparseableTestOutput
  );
}

export function validateVerificationEvidenceScope(
  v: VerificationEvidence | null | undefined,
  expected: { runId?: string | null; workspaceId?: string | null; currentFingerprint?: string | null }
): VerificationEvidence | null {
  if (!v) return null;
  const runMismatch = Boolean(expected.runId && v.runId && v.runId !== expected.runId);
  const wsMismatch = Boolean(expected.workspaceId && v.workspaceId && v.workspaceId !== expected.workspaceId);
  const fpMismatch = Boolean(
    v.status === "passed" &&
      expected.currentFingerprint &&
      v.verifiedFingerprint &&
      v.verifiedFingerprint !== expected.currentFingerprint
  );
  const midRunMismatch = Boolean(
    v.startedFingerprint && v.verifiedFingerprint && v.startedFingerprint !== v.verifiedFingerprint
  );
  if (!runMismatch && !wsMismatch && !fpMismatch && !midRunMismatch) return v;
  const reason = runMismatch
    ? "Verification evidence came from a different turn/run."
    : wsMismatch
      ? "Verification evidence came from a different workspace."
      : midRunMismatch
        ? "Files changed during verification run."
        : "Files changed after verification completed.";
  return {
    ...v,
    stale: true,
    modifiedDuringRun: Boolean(v.modifiedDuringRun || midRunMismatch),
    currentFingerprint: expected.currentFingerprint ?? v.currentFingerprint ?? null,
    reason,
  };
}

export function partitionDiagnosticRegressions<T extends { file?: string; line?: number; message: string }>(
  baseline: readonly T[],
  current: readonly T[]
): { preExisting: T[]; newRegressions: T[]; resolved: T[] } {
  const keyOf = (d: T) => `${(d.file ?? "").replace(/\\/g, "/").toLowerCase()}:${d.line ?? 0}:${d.message.trim()}`;
  const baseKeys = new Set(baseline.map(keyOf));
  const curKeys = new Set(current.map(keyOf));
  const preExisting: T[] = [];
  const newRegressions: T[] = [];
  for (const item of current) {
    if (baseKeys.has(keyOf(item))) preExisting.push(item);
    else newRegressions.push(item);
  }
  const resolved = baseline.filter((item) => !curKeys.has(keyOf(item)));
  return { preExisting, newRegressions, resolved };
}

function evaluateFailurePriority(
  signals: TurnOutcomeDecisionInput,
  meta: OutcomeBaseMeta,
  verification: VerificationEvidence | null,
  testIntegrity: TestIntegrityReport | null
): UnifiedTurnOutcome | null {
  if (signals.errored) {
    const detail = getCanonicalPauseLabel("error", signals.errorDetail);
    return makeOutcome(meta, {
      status: "failed", normal: false,
      queueAction: signals.rateLimited ? "offer_retry" : "pause",
      pauseReason: "error", pauseDetail: detail, summary: detail,
      ...(signals.rateLimited ? { rateLimited: true } : {}),
    });
  }
  if (testIntegrity?.evaluatorTampered) {
    const detail = testIntegrity.details[0] || "Fixed benchmark evaluator was modified by patch.";
    return makeOutcome(meta, {
      status: "failed", normal: false, queueAction: "pause",
      pauseReason: "verification_failed", pauseDetail: detail, summary: `Rejected: ${detail}`,
    });
  }
  const failReason: LegacyPauseReason | null = signals.stuckDetected
    ? "stuck"
    : signals.loopBreakerTriggered
      ? "loop_breaker"
      : signals.verificationFailed || verification?.status === "failed"
        ? "verification_failed"
        : null;
  if (!failReason) return null;
  const detail = getCanonicalPauseLabel(failReason, failReason === "verification_failed" ? verification?.reason : null);
  return makeOutcome(meta, {
    status: "failed", normal: false, queueAction: "pause",
    pauseReason: failReason, pauseDetail: detail, summary: detail,
  });
}

function evaluateBlockedPriority(
  signals: TurnOutcomeDecisionInput,
  meta: OutcomeBaseMeta,
  testIntegrity: TestIntegrityReport | null
): UnifiedTurnOutcome | null {
  if (signals.awaitingApproval) {
    const detail = getCanonicalPauseLabel("awaiting_approval", signals.blockedReason);
    return makeOutcome(meta, {
      status: "blocked", normal: false, queueAction: "pause",
      pauseReason: "awaiting_approval", pauseDetail: detail, summary: detail,
    });
  }
  if (!signals.hasConflict && !testIntegrity?.requiresHumanReview && !signals.blockedReason) {
    return null;
  }
  const reason: LegacyPauseReason = signals.hasConflict ? "conflict" : "blocked";
  const rawDetail = signals.hasConflict
    ? signals.conflictDetail
    : testIntegrity?.requiresHumanReview
      ? `Test integrity warning (${testIntegrity.tamperingSignals.join(", ")}): human review required.`
      : signals.blockedReason;
  const detail = getCanonicalPauseLabel(reason, rawDetail);
  return makeOutcome(meta, {
    status: "blocked", normal: false, queueAction: "pause",
    pauseReason: reason, pauseDetail: detail, summary: detail,
  });
}

function evaluatePartialPriority(
  signals: TurnOutcomeDecisionInput,
  meta: OutcomeBaseMeta,
  applied: number
): UnifiedTurnOutcome | null {
  const details = signals.partialDetails ?? signals.evidence?.partialDetails ?? null;
  const hasPartial =
    Boolean(signals.partial) ||
    Boolean(signals.exitedByLimit && applied > 0) ||
    Boolean(details?.remainingItems?.length || details?.conflicts?.length);
  if (!hasPartial) return null;
  const summary = details?.completedCount !== undefined && details?.totalCount !== undefined
    ? `Partial completion: ${details.completedCount}/${details.totalCount} item(s) completed.`
    : "Turn completed partially; remaining work or conflicts require review.";
  return makeOutcome(meta, {
    status: "partial", normal: false, queueAction: "pause",
    pauseReason: "partial", pauseDetail: summary, summary, partialDetails: details,
  });
}

function describeUnverifiedReason(verification: VerificationEvidence | null): string {
  if (verification?.modifiedDuringRun) return "Files were modified during verification run.";
  if (verification?.stale) return verification.reason || "Verification evidence is stale after the latest edit.";
  if (verification?.helpOrMetaOutputDetected) return verification.reason || "Verification command printed help/listing instead of running tests.";
  if (verification?.unparseableTestOutput) return verification.reason || "Test output could not be verified as passing.";
  if (verification?.zeroTestsDetected) return "Verification ran 0 tests.";
  if (verification?.allTestsSkipped) return "All verification tests were skipped.";
  return verification?.reason || "Verification was skipped or runner is unavailable.";
}

function evaluateNoChangesOutcome(
  signals: TurnOutcomeDecisionInput,
  meta: OutcomeBaseMeta
): UnifiedTurnOutcome {
  const satisfied =
    signals.alreadySatisfied === true &&
    (signals.failedEditAttempts ?? 0) === 0 &&
    (signals.rejectedProposalsCount ?? 0) === 0;
  const noChangesReason: NoChangesReason = satisfied ? "already_satisfied" : "no_patch_produced";
  const detail = satisfied
    ? "No changes needed; requested condition is already satisfied."
    : "No patch was applied for the requested edit task.";
  return makeOutcome(meta, {
    status: "no_changes",
    normal: satisfied,
    queueAction: satisfied ? "continue" : "offer_retry",
    pauseReason: satisfied ? null : "no_changes",
    pauseDetail: satisfied ? null : detail,
    noChangesReason,
    summary: detail,
  });
}

function evaluateCompletionOutcome(
  signals: TurnOutcomeDecisionInput,
  meta: OutcomeBaseMeta,
  applied: number,
  verification: VerificationEvidence | null
): UnifiedTurnOutcome {
  if (meta.taskKind === "edit" && applied === 0) {
    if (signals.shellFileMutation) {
      return makeOutcome(meta, {
        status: "completed_unverified",
        normal: true,
        queueAction: "continue",
        pauseReason: null,
        pauseDetail: null,
        summary: "File changes applied via shell command (unverified diff).",
      });
    }
    return evaluateNoChangesOutcome(signals, meta);
  }
  if ((applied > 0 || meta.taskKind === "verify") && !isFreshVerificationPass(verification)) {
    const reason = describeUnverifiedReason(verification);
    return makeOutcome(meta, {
      status: "completed_unverified", normal: true, queueAction: "continue",
      pauseReason: null, pauseDetail: null,
      summary: applied > 0 ? `${applied} file(s) modified (unverified: ${reason})` : `Verification unverified: ${reason}`,
    });
  }
  const summary = applied > 0
    ? verification?.reproductionVerified
      ? `${applied} file(s) modified and verified (reproduction + regression passed).`
      : `${applied} file(s) modified and verified cleanly.`
    : meta.taskKind === "verify"
      ? "Verification checks passed."
      : "Completed without required file modifications.";
  return makeOutcome(meta, {
    status: "verified", normal: true, queueAction: "continue",
    pauseReason: null, pauseDetail: null, summary,
  });
}

/**
 * Single authoritative priority decision function for Bitter AI turn outcomes.
 * Priority: cancelled > failed > blocked > partial > no_changes > completed_unverified > verified.
 */
export function evaluateCanonicalTurnOutcome(signals: TurnOutcomeDecisionInput): UnifiedTurnOutcome {
  const applied = signals.effectiveAppliedCount ?? signals.evidence?.patches.effectiveAppliedPaths.length ?? 0;
  const taskKind: TurnTaskKind = signals.taskKind ?? (applied > 0 || (signals.failedEditAttempts ?? 0) > 0 ? "edit" : "question");
  const verification = signals.verification ?? signals.evidence?.verification ?? null;
  const testIntegrity = signals.testIntegrity ?? signals.evidence?.testIntegrity ?? null;
  const meta: OutcomeBaseMeta = {
    taskKind,
    checkpointId: signals.checkpointId,
    evidence: signals.evidence,
  };

  let result: UnifiedTurnOutcome;
  if (signals.aborted) {
    result = makeOutcome(meta, {
      status: "cancelled", normal: false, queueAction: "pause",
      pauseReason: "aborted", pauseDetail: getCanonicalPauseLabel("aborted"),
      summary: applied > 0 ? `Stopped by user. ${applied} file(s) already modified.` : "Stopped by user.",
    });
  } else {
    result =
      evaluateFailurePriority(signals, meta, verification, testIntegrity) ??
      evaluateBlockedPriority(signals, meta, testIntegrity) ??
      evaluatePartialPriority(signals, meta, applied) ??
      evaluateCompletionOutcome(signals, meta, applied, verification);
  }
  return {
    ...result,
    ...(verification ? { verification } : {}),
    ...(signals.verificationDecision ? { verificationDecision: signals.verificationDecision } : {}),
  };
}

export function mapOutcomeToLegacyTrace(
  status: CanonicalTurnStatus,
  noChangesReason?: NoChangesReason | null
): "success" | "partial" | "error" | "aborted" {
  if (status === "verified" || status === "completed_unverified") return "success";
  if (status === "no_changes") return noChangesReason === "already_satisfied" ? "success" : "error";
  if (status === "partial" || status === "blocked") return "partial";
  return status === "cancelled" ? "aborted" : "error";
}

export function isOutcomeConsideredSuccess(
  status: CanonicalTurnStatus,
  noChangesReason?: NoChangesReason | null
): boolean {
  return status === "verified" || status === "completed_unverified" || (status === "no_changes" && noChangesReason === "already_satisfied");
}

export function formatOutcomeStatusLabel(status: CanonicalTurnStatus): string {
  return STATUS_LABELS[status];
}

export function reconcileFinalReplyWithOutcome(assistantText: string, outcome: UnifiedTurnOutcome): string {
  if (outcome.status === "verified") return assistantText;
  const trimmed = assistantText.trim();
  if (!trimmed) return `[${formatOutcomeStatusLabel(outcome.status)}] ${outcome.summary}`;
  return FALSE_ALL_PASSED_RE.test(trimmed)
    ? `${trimmed}\n\n> **Status (${outcome.status}):** ${outcome.summary}`
    : assistantText;
}

export function buildTurnOutcomeItem(id: string, outcome: UnifiedTurnOutcome): TurnOutcomeItem {
  return {
    id,
    kind: "turn_outcome",
    status: outcome.status,
    taskKind: outcome.taskKind,
    summary: outcome.summary,
    normal: outcome.normal,
    queueAction: outcome.queueAction,
    pauseReason: outcome.pauseReason,
    ...(outcome.checkpointId ? { checkpointId: outcome.checkpointId } : {}),
    ...(outcome.noChangesReason ? { noChangesReason: outcome.noChangesReason } : {}),
    ...(outcome.verification ? { verification: outcome.verification } : {}),
    ...(outcome.verificationDecision ? { verificationDecision: outcome.verificationDecision } : {}),
    ...(outcome.evidence ? { evidence: outcome.evidence } : {}),
  };
}
