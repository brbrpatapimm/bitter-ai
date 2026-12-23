import type OpenAI from "openai";

export type StartedStream = {
  model: string;
  role: "primary" | "backup";
  iterator: AsyncIterator<OpenAI.Chat.Completions.ChatCompletionChunk>;
  firstChunk: OpenAI.Chat.Completions.ChatCompletionChunk | null;
  abortController: AbortController;
  releaseSlot: () => void;
};

export interface ModelAttemptState {
  backupAbort: AbortController | null;
  timedOutBeforeFirstToken: boolean;
  backupTimedOut: boolean;
  backupErr: unknown;
  monologueLoopReason: string | null;
  nonAgentModelReason: string | null;
  rolledBackForToolCall: boolean;
  winningModel: string;
  primaryTimer: NodeJS.Timeout | null;
  hedgeTimer: NodeJS.Timeout | null;
  backupTimer: NodeJS.Timeout | null;
  activeWinner: StartedStream | null;
  winnerRole: "primary" | "backup";
  providerRequestId: string | null;
  providerUsage: import("@/lib/metrics/usage-producer").RawProviderUsagePayload | null;
}

export function createModelAttemptState(candidateModel: string): ModelAttemptState {
  return {
    backupAbort: null,
    timedOutBeforeFirstToken: false,
    backupTimedOut: false,
    backupErr: null,
    monologueLoopReason: null,
    nonAgentModelReason: null,
    rolledBackForToolCall: false,
    winningModel: candidateModel,
    primaryTimer: null,
    hedgeTimer: null,
    backupTimer: null,
    activeWinner: null,
    winnerRole: "primary",
    providerRequestId: null,
    providerUsage: null,
  };
}
