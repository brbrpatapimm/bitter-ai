export type CanonicalTurnStatus =
  | "verified"
  | "completed_unverified"
  | "partial"
  | "blocked"
  | "failed"
  | "cancelled"
  | "no_changes";

export type TurnTaskKind = "question" | "analysis" | "plan" | "edit" | "verify";

export type QueueDisposition = "continue" | "pause" | "offer_retry";

export type NoChangesReason = "already_satisfied" | "no_patch_produced";

export type VerificationStatusKind =
  | "pending"
  | "passed"
  | "failed"
  | "skipped"
  | "unavailable";

export type VerificationRunKind =
  | "auto"
  | "typecheck"
  | "lint"
  | "test"
  | "build"
  | "command"
  | "tournament";

export interface VerificationTestCounts {
  total: number | null;
  passed: number | null;
  failed: number | null;
  skipped: number | null;
}

export interface VerificationEvidence {
  status: VerificationStatusKind;
  command: string | null;
  exitCode: number | null;
  ranAt: string | null;
  kind: VerificationRunKind | null;
  reason?: string | null;
  runId?: string | null;
  workspaceId?: string | null;
  testCounts?: VerificationTestCounts;
  zeroTestsDetected?: boolean;
  allTestsSkipped?: boolean;
  helpOrMetaOutputDetected?: boolean;
  unparseableTestOutput?: boolean;
  verifiedFingerprint?: string | null;
  startedFingerprint?: string | null;
  currentFingerprint?: string | null;
  modifiedDuringRun?: boolean;
  stale?: boolean;
  reproductionVerified?: boolean;
  regressionOnly?: boolean;
  stepsPassed?: string[];
  stepsNotRun?: string[];
}

export interface PatchEvidenceManifest {
  proposedPaths: string[];
  rejectedPaths: string[];
  pendingPaths: string[];
  writtenPaths: string[];
  effectiveAppliedPaths: string[];
  changedLines: number;
  contentFingerprint: string | null;
}

export type TestIntegritySignal =
  | "assertion_removed"
  | "skip_added"
  | "assertion_weakened"
  | "test_deleted"
  | "evaluator_modified";

export interface TestIntegrityReport {
  checked: boolean;
  legitimateTestAdditions: string[];
  tamperingSignals: TestIntegritySignal[];
  requiresHumanReview: boolean;
  evaluatorTampered: boolean;
  evaluatorHashesBefore?: Record<string, string>;
  evaluatorHashesAfter?: Record<string, string>;
  details: string[];
}

export interface TurnPartialDetails {
  completedCount?: number;
  totalCount?: number;
  remainingItems?: string[];
  conflicts?: string[];
}

export interface TurnEvidenceManifest {
  runId: string;
  turnId: string;
  taskKind: TurnTaskKind;
  checkpointId?: string | null;
  patches: PatchEvidenceManifest;
  verification: VerificationEvidence;
  testIntegrity?: TestIntegrityReport;
  toolSummary: {
    total: number;
    succeeded: number;
    failed: number;
  };
  partialDetails?: TurnPartialDetails | null;
  noChangesReason?: NoChangesReason | null;
  terminalLockedAt?: string;
}

export type LegacyPauseReason =
  | "error"
  | "aborted"
  | "stuck"
  | "loop_breaker"
  | "awaiting_approval"
  | "verification_failed"
  | "restored"
  | "partial"
  | "conflict"
  | "no_changes"
  | "blocked";

export interface CanonicalVerificationDecisionRef {
  decisionId: string;
  patchFingerprint: string;
  generation: number;
  status: "untested" | "cancelled" | "failed" | "stale" | "blocked" | "verified";
  allowMerge: boolean;
  reasons: string[];
}

export interface TurnOutcomeDecisionInput {
  aborted?: boolean;
  errored?: boolean;
  errorDetail?: string | null;
  rateLimited?: boolean;
  awaitingApproval?: boolean;
  stuckDetected?: boolean;
  loopBreakerTriggered?: boolean;
  verificationFailed?: boolean;
  exitedByLimit?: boolean;
  taskKind?: TurnTaskKind;
  effectiveAppliedCount?: number;
  shellFileMutation?: boolean;
  failedEditAttempts?: number;
  rejectedProposalsCount?: number;
  alreadySatisfied?: boolean;
  hasConflict?: boolean;
  conflictDetail?: string | null;
  blockedReason?: string | null;
  partial?: boolean;
  partialDetails?: TurnPartialDetails | null;
  verification?: VerificationEvidence | null;
  testIntegrity?: TestIntegrityReport | null;
  checkpointId?: string | null;
  evidence?: TurnEvidenceManifest;
  verificationDecision?: CanonicalVerificationDecisionRef | null;
}

export interface UnifiedTurnOutcome {
  status: CanonicalTurnStatus;
  taskKind: TurnTaskKind;
  normal: boolean;
  queueAction: QueueDisposition;
  pauseReason: LegacyPauseReason | null;
  pauseDetail: string | null;
  summary: string;
  checkpointId?: string | null;
  rateLimited?: boolean;
  noChangesReason?: NoChangesReason | null;
  partialDetails?: TurnPartialDetails | null;
  verification?: VerificationEvidence | null;
  verificationDecision?: CanonicalVerificationDecisionRef | null;
  evidence?: TurnEvidenceManifest;
}

export interface TurnOutcomeItem {
  id: string;
  kind: "turn_outcome";
  status: CanonicalTurnStatus;
  taskKind: TurnTaskKind;
  summary: string;
  normal: boolean;
  queueAction: QueueDisposition;
  pauseReason: string | null;
  checkpointId?: string | null;
  noChangesReason?: NoChangesReason | null;
  verification?: VerificationEvidence | null;
  verificationDecision?: CanonicalVerificationDecisionRef | null;
  evidence?: TurnEvidenceManifest;
}
