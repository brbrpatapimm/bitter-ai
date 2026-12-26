export interface TurnRunProgress {
  pendingUserInsert: Promise<void> | null;
  emittedLiveUpdateCount: number;
  fallbackFrom: string | null;
  activePlanSnapshotForInterrupt: import("@/lib/types").PlanStep[];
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
  stepsExecutedInRound: number;
  toolCallsExecutedInRound: number;
  lastStepText: string;
  emittedInteractiveAskUser: boolean;
  emittedInteractivePlan: boolean;
  passiveDeferralNudged: boolean;
  unfulfilledAnnouncementNudged: boolean;
  emptyResponseRetries: number;
  acpNativeToolRecoveries: number;
  consecutiveBlockedSteps: number;
  totalBlockedSteps: number;
  lastDraftSignature: string;
  stickyWorkingModel: string | null;
  forceFreshAcpSessionNextStep: boolean;
  lastStepHadToolError: boolean;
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
    stepsExecutedInRound: 0,
    toolCallsExecutedInRound: 0,
    lastStepText: "",
    emittedInteractiveAskUser: false,
    emittedInteractivePlan: false,
    passiveDeferralNudged: false,
    unfulfilledAnnouncementNudged: false,
    emptyResponseRetries: 0,
    acpNativeToolRecoveries: 0,
    consecutiveBlockedSteps: 0,
    totalBlockedSteps: 0,
    lastDraftSignature: "",
    stickyWorkingModel: null,
    forceFreshAcpSessionNextStep: false,
    lastStepHadToolError: false,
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
