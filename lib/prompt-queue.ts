import type { ChatAttachment } from "@/lib/types";

export const MAX_PROMPT_QUEUE_ITEMS = 10;
export const MAX_PROMPT_QUEUE_CHARS = 32_000;

export const QUEUED_PROMPT_INTERNAL_NOTE =
  "Ditulis sebelum hasil giliran sebelumnya terlihat; sesuaikan jika konteks berubah.";

export type PromptQueueItemStatus = "pending" | "sending" | "sent" | "cancelled";

export type PromptQueuePauseReason =
  | "error"
  | "aborted"
  | "stuck"
  | "loop_breaker"
  | "awaiting_approval"
  | "verification_failed"
  | "restored";

export type PromptQueueMode = "idle" | "active" | "paused";

export interface PromptQueueItem {
  id: string;
  conversationId: string;
  prompt: string;
  position: number;
  status: PromptQueueItemStatus;
  createdAt: number;
  attachments?: ChatAttachment[];
}

export interface PromptQueueState {
  mode: PromptQueueMode;
  pauseReason: PromptQueuePauseReason | null;
  pauseDetail: string | null;
  items: PromptQueueItem[];
}

export interface TurnOutcomeSignals {
  aborted?: boolean;
  errored?: boolean;
  errorDetail?: string | null;
  awaitingApproval?: boolean;
  stuckDetected?: boolean;
  loopBreakerTriggered?: boolean;
  verificationFailed?: boolean;
}

export interface TurnCompletionOutcome {
  normal: boolean;
  pauseReason: PromptQueuePauseReason | null;
  pauseDetail: string | null;
  checkpointId?: string | null;
}

export function createEmptyPromptQueueState(): PromptQueueState {
  return {
    mode: "idle",
    pauseReason: null,
    pauseDetail: null,
    items: [],
  };
}

export function getPauseReasonLabel(
  reason: PromptQueuePauseReason | null,
  detail?: string | null
): string {
  if (detail && detail.trim()) return detail.trim();
  switch (reason) {
    case "error":
      return "Previous turn ended with an error.";
    case "aborted":
      return "Previous turn was stopped by user.";
    case "stuck":
      return "Stuck detector triggered on previous turn.";
    case "loop_breaker":
      return "Loop breaker triggered on previous turn.";
    case "awaiting_approval":
      return "Agent is waiting for your approval or reply.";
    case "verification_failed":
      return "Verification failed on previous turn.";
    case "restored":
      return "Queue restored after restart.";
    default:
      return "Queue paused.";
  }
}

/**
 * Pure turn-outcome classifier:
 * Auto-dispatch is permitted ONLY when every safety gate is clean (`normal: true`).
 */
export function evaluateTurnOutcome(signals: TurnOutcomeSignals): TurnCompletionOutcome {
  if (signals.aborted) {
    return {
      normal: false,
      pauseReason: "aborted",
      pauseDetail: getPauseReasonLabel("aborted"),
    };
  }
  if (signals.errored) {
    return {
      normal: false,
      pauseReason: "error",
      pauseDetail: getPauseReasonLabel("error", signals.errorDetail),
    };
  }
  if (signals.awaitingApproval) {
    return {
      normal: false,
      pauseReason: "awaiting_approval",
      pauseDetail: getPauseReasonLabel("awaiting_approval"),
    };
  }
  if (signals.stuckDetected) {
    return {
      normal: false,
      pauseReason: "stuck",
      pauseDetail: getPauseReasonLabel("stuck"),
    };
  }
  if (signals.loopBreakerTriggered) {
    return {
      normal: false,
      pauseReason: "loop_breaker",
      pauseDetail: getPauseReasonLabel("loop_breaker"),
    };
  }
  if (signals.verificationFailed) {
    return {
      normal: false,
      pauseReason: "verification_failed",
      pauseDetail: getPauseReasonLabel("verification_failed"),
    };
  }
  return {
    normal: true,
    pauseReason: null,
    pauseDetail: null,
  };
}

function reindexPositions(items: PromptQueueItem[]): PromptQueueItem[] {
  return items.map((item, idx) => ({ ...item, position: idx }));
}

export function getPendingQueueItems(state: PromptQueueState): PromptQueueItem[] {
  return state.items
    .filter((item) => item.status === "pending")
    .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
}

/**
 * Enqueues a prompt in strict FIFO order with a hard cap of 10 pending items.
 */
export function enqueuePromptItem(
  state: PromptQueueState,
  input: {
    id: string;
    conversationId: string;
    prompt: string;
    createdAt?: number;
    attachments?: ChatAttachment[];
  }
): { ok: true; state: PromptQueueState; item: PromptQueueItem } | { ok: false; error: string } {
  const cleanPrompt = input.prompt.trim();
  const hasAttachments = Boolean(input.attachments && input.attachments.length > 0);
  if (!cleanPrompt && !hasAttachments) {
    return { ok: false, error: "Prompt cannot be empty." };
  }
  if (cleanPrompt.length > MAX_PROMPT_QUEUE_CHARS) {
    return {
      ok: false,
      error: `Prompt is too long (max ${MAX_PROMPT_QUEUE_CHARS} characters).`,
    };
  }
  const pending = getPendingQueueItems(state);
  if (pending.length >= MAX_PROMPT_QUEUE_ITEMS) {
    return {
      ok: false,
      error: `Queue is full (max ${MAX_PROMPT_QUEUE_ITEMS} items).`,
    };
  }

  const nextItem: PromptQueueItem = {
    id: input.id,
    conversationId: input.conversationId,
    prompt: cleanPrompt,
    position: pending.length,
    status: "pending",
    createdAt: input.createdAt ?? Date.now(),
    attachments: hasAttachments ? input.attachments : undefined,
  };

  const nextItems = reindexPositions([...pending, nextItem]);
  const nextMode: PromptQueueMode = state.mode === "paused" ? "paused" : "active";

  return {
    ok: true,
    item: nextItems[nextItems.length - 1],
    state: {
      ...state,
      mode: nextMode,
      items: nextItems,
    },
  };
}

/**
 * State transition when an agent turn finishes.
 * - Normal completion & not paused -> pops first FIFO pending item to dispatch.
 * - Abnormal completion -> pauses queue with explicit reason and dispatches NOTHING.
 */
export function transitionQueueOnTurnEnd(
  state: PromptQueueState,
  outcome: TurnCompletionOutcome
): { state: PromptQueueState; dispatchItem: PromptQueueItem | null } {
  const pending = getPendingQueueItems(state);
  if (pending.length === 0) {
    return {
      state: createEmptyPromptQueueState(),
      dispatchItem: null,
    };
  }

  if (!outcome.normal) {
    const reason = outcome.pauseReason ?? "error";
    return {
      state: {
        mode: "paused",
        pauseReason: reason,
        pauseDetail: outcome.pauseDetail ?? getPauseReasonLabel(reason),
        items: reindexPositions(pending),
      },
      dispatchItem: null,
    };
  }

  if (state.mode === "paused") {
    return {
      state: {
        ...state,
        items: reindexPositions(pending),
      },
      dispatchItem: null,
    };
  }

  const [first, ...rest] = pending;
  const dispatchItem: PromptQueueItem = { ...first, status: "sending" };
  return {
    state: {
      mode: rest.length > 0 ? "active" : "idle",
      pauseReason: null,
      pauseDetail: null,
      items: reindexPositions(rest),
    },
    dispatchItem,
  };
}

/**
 * Resumes a paused queue. If the agent is currently idle (`isAgentBusy === false`),
 * immediately pops the next FIFO item for dispatch.
 */
export function resumePromptQueue(
  state: PromptQueueState,
  isAgentBusy: boolean
): { state: PromptQueueState; dispatchItem: PromptQueueItem | null } {
  const pending = getPendingQueueItems(state);
  if (pending.length === 0) {
    return { state: createEmptyPromptQueueState(), dispatchItem: null };
  }
  if (isAgentBusy) {
    return {
      state: {
        mode: "active",
        pauseReason: null,
        pauseDetail: null,
        items: reindexPositions(pending),
      },
      dispatchItem: null,
    };
  }
  const [first, ...rest] = pending;
  return {
    state: {
      mode: rest.length > 0 ? "active" : "idle",
      pauseReason: null,
      pauseDetail: null,
      items: reindexPositions(rest),
    },
    dispatchItem: { ...first, status: "sending" },
  };
}

export function editPromptQueueItem(
  state: PromptQueueState,
  id: string,
  nextPrompt: string
): { ok: true; state: PromptQueueState } | { ok: false; error: string } {
  const clean = nextPrompt.trim();
  if (!clean) {
    return { ok: false, error: "Prompt cannot be empty." };
  }
  if (clean.length > MAX_PROMPT_QUEUE_CHARS) {
    return {
      ok: false,
      error: `Prompt is too long (max ${MAX_PROMPT_QUEUE_CHARS} characters).`,
    };
  }
  const exists = state.items.some((item) => item.id === id);
  if (!exists) {
    return { ok: false, error: "Queued item not found." };
  }
  return {
    ok: true,
    state: {
      ...state,
      items: state.items.map((item) =>
        item.id === id ? { ...item, prompt: clean } : item
      ),
    },
  };
}

export function removePromptQueueItem(
  state: PromptQueueState,
  id: string
): PromptQueueState {
  const remaining = reindexPositions(state.items.filter((item) => item.id !== id));
  if (remaining.length === 0) {
    return createEmptyPromptQueueState();
  }
  return {
    ...state,
    items: remaining,
  };
}

export function reorderPromptQueueItems(
  state: PromptQueueState,
  fromIndex: number,
  toIndex: number
): PromptQueueState {
  const pending = getPendingQueueItems(state);
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= pending.length ||
    toIndex >= pending.length ||
    fromIndex === toIndex
  ) {
    return state;
  }
  const next = [...pending];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return {
    ...state,
    items: reindexPositions(next),
  };
}

export function popPromptQueueItemById(
  state: PromptQueueState,
  id: string
): { state: PromptQueueState; item: PromptQueueItem | null } {
  const target = state.items.find((i) => i.id === id) ?? null;
  if (!target) return { state, item: null };
  const remaining = reindexPositions(state.items.filter((i) => i.id !== id));
  return {
    item: { ...target, status: "sending" },
    state:
      remaining.length === 0
        ? createEmptyPromptQueueState()
        : {
            ...state,
            items: remaining,
          },
  };
}

export function clearPromptQueueState(): PromptQueueState {
  return createEmptyPromptQueueState();
}

/**
 * Restores persisted SQLite queue items on app startup:
 * - Recovers any orphaned `"sending"` rows back to `"pending"`.
 * - ALWAYS starts in `"paused"` mode (`pauseReason: "restored"`) so nothing fires unexpectedly on relaunch.
 */
export function restorePromptQueueOnStartup(
  persistedItems: PromptQueueItem[]
): PromptQueueState {
  const recoverable = persistedItems
    .filter((item) => item.status === "pending" || item.status === "sending")
    .sort((a, b) => a.position - b.position || a.createdAt - b.createdAt)
    .slice(0, MAX_PROMPT_QUEUE_ITEMS)
    .map((item, idx) => ({
      ...item,
      position: idx,
      status: "pending" as const,
    }));

  if (recoverable.length === 0) {
    return createEmptyPromptQueueState();
  }

  return {
    mode: "paused",
    pauseReason: "restored",
    pauseDetail: getPauseReasonLabel("restored"),
    items: recoverable,
  };
}
