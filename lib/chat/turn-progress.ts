export interface TurnRunProgress {
  pendingUserInsert: Promise<void> | null;
  emittedLiveUpdateCount: number;
  fallbackFrom: string | null;
  activePlanSnapshotForInterrupt: import("@/lib/types").PlanStep[];
  autoVerifyTriggered: boolean;
  autoCriticTriggered: boolean;
  explorationCallsBeforeEdit: number;
  actionPacingStage: 0 | 1 | 2;
  computerUseTutorialNudged: boolean;
  hadActionToolCall: boolean;
  noToolGuardTriggered: boolean;
  webPacingNudged: boolean;
  lastSemanticCompactStep: number;
  groundingCheckTriggered: boolean;
  forceFinalWrapUp: boolean;
  exitedByLimit: boolean;
  exitedByLoopBreaker: boolean;
  passiveDeferralNudged: boolean;
  unfulfilledAnnouncementNudged: boolean;
  acpNativeToolRecoveries: number;
  consecutiveBlockedSteps: number;
  totalBlockedSteps: number;
  lastDraftSignature: string;
  stickyWorkingModel: string | null;
  forceFreshAcpSessionNextStep: boolean;
  lastStepHadToolError: boolean;
  lastVerificationClean: boolean;
  savedMsg: { id: string; conversation_id: string; role: string; content: string; tool_calls: unknown; model_used: string | null; created_at: string; } | null;
}

export interface TurnStepProgress {
  stepText: string;
  stepAcpNativeToolRejected: boolean;
  completionOk: boolean;
  lastErr: unknown;
  omitToolsForRetry: boolean;
  omitReasoningForRetry: boolean;
  coreToolsOnlyRetry: boolean;
  stepVerifyRan: boolean;
  stepVerifyFailed: boolean;
  stepVerifyErrText: string;
  stepVerifyTarget: string;
}

export function createTurnRunProgress(pendingUserInsert: Promise<void> | null): TurnRunProgress {
  return {
    pendingUserInsert,
    emittedLiveUpdateCount: 0,
    fallbackFrom: null,
    activePlanSnapshotForInterrupt: [],
    autoVerifyTriggered: false,
    autoCriticTriggered: false,
    explorationCallsBeforeEdit: 0,
    actionPacingStage: 0,
    computerUseTutorialNudged: false,
    hadActionToolCall: false,
    noToolGuardTriggered: false,
    webPacingNudged: false,
    lastSemanticCompactStep: -99,
    groundingCheckTriggered: false,
    forceFinalWrapUp: false,
    exitedByLimit: false,
    exitedByLoopBreaker: false,
    passiveDeferralNudged: false,
    unfulfilledAnnouncementNudged: false,
    acpNativeToolRecoveries: 0,
    consecutiveBlockedSteps: 0,
    totalBlockedSteps: 0,
    lastDraftSignature: "",
    stickyWorkingModel: null,
    forceFreshAcpSessionNextStep: false,
    lastStepHadToolError: false,
    lastVerificationClean: false,
    savedMsg: null,
  };
}

export function createTurnStepProgress(isFinalWrapUpStep: boolean): TurnStepProgress {
  return {
    stepText: "",
    stepAcpNativeToolRejected: false,
    completionOk: false,
    lastErr: null,
    omitToolsForRetry: isFinalWrapUpStep,
    omitReasoningForRetry: false,
    coreToolsOnlyRetry: false,
    stepVerifyRan: false,
    stepVerifyFailed: false,
    stepVerifyErrText: "",
    stepVerifyTarget: "",
  };
}
