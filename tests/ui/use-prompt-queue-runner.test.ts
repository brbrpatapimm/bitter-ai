// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePromptQueueRunner } from "@/components/app/shell/use-prompt-queue-runner";
import { evaluateTurnOutcome } from "@/lib/prompt-queue";

const conversationId = "conversation";
const completedTurn = {
  streamKey: conversationId,
  resolvedConvId: conversationId,
  targetWorkspaceId: "workspace",
  streamErrored: false,
  streamErrorDetail: null as string | null,
  doneReceived: true,
  serverTurnOutcome: null as ReturnType<typeof evaluateTurnOutcome> | null,
};

function setupQueue() {
  const send = vi.fn(async () => true);
  const abortByConvRef = { current: new Map<string, AbortController>() };
  const { result } = renderHook(() => usePromptQueueRunner({
    activeConversationId: conversationId,
    activeConversationIdRef: { current: conversationId },
    activeDraftKeyRef: { current: null },
    abortByConvRef,
    currentStreamKey: conversationId,
    isDesktop: false,
    handleSendMessage: send,
  }));
  const add = (prompt: string) => act(() => {
    expect(result.current.handleAddQueuedPrompt(prompt)).toBe(true);
  });
  return { result, send, add, abortByConvRef };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("dispatches one prompt per successful turn in FIFO order", () => {
  const { result, send, add } = setupQueue();
  add("first");
  add("second");
  const [first, second] = result.current.activePromptQueue.items;

  act(() => result.current.onTurnFinished(completedTurn, send));
  expect(send).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(120));
  expect(send).toHaveBeenCalledExactlyOnceWith("first", [], {
    conversationIdOverride: conversationId,
    workspaceIdOverride: "workspace",
    fromQueue: true,
    queueItemId: first.id,
  });
  expect(result.current.activePromptQueue.items).toEqual([{ ...second, position: 0 }]);

  act(() => result.current.onTurnFinished(completedTurn, send));
  act(() => vi.advanceTimersByTime(120));
  expect(send).toHaveBeenNthCalledWith(2, "second", [], expect.objectContaining({ queueItemId: second.id }));
});

it.each([
  ["error", { streamErrored: true, streamErrorDetail: "Model failed" }],
  ["error", { doneReceived: false }],
  ["aborted", {}],
  ["stuck", { serverTurnOutcome: evaluateTurnOutcome({ stuckDetected: true }) }],
  ["loop_breaker", { serverTurnOutcome: evaluateTurnOutcome({ loopBreakerTriggered: true }) }],
  ["awaiting_approval", { serverTurnOutcome: evaluateTurnOutcome({ awaitingApproval: true }) }],
  ["verification_failed", { serverTurnOutcome: evaluateTurnOutcome({ verificationFailed: true }) }],
] as const)("pauses with %s and waits for explicit resume", (reason, outcome) => {
  const { result, send, add } = setupQueue();
  add("keep this prompt");
  if (reason === "aborted") result.current.userStoppedByConvRef.current.set(conversationId, true);
  act(() => result.current.onTurnFinished({ ...completedTurn, ...outcome }, send));
  act(() => vi.runOnlyPendingTimers());
  expect(result.current.activePromptQueue).toMatchObject({ mode: "paused", pauseReason: reason });
  expect(send).not.toHaveBeenCalled();

  act(() => result.current.handleResumeQueuedMessages());
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "keep this prompt", [], expect.objectContaining({ conversationIdOverride: conversationId }),
  );
});

it("sends the selected prompt after interrupting the active turn", () => {
  const { result, send, add, abortByConvRef } = setupQueue();
  const controller = new AbortController();
  abortByConvRef.current.set(conversationId, controller);
  add("wait");
  add("send now");
  const [waiting, immediate] = result.current.activePromptQueue.items;

  act(() => result.current.handleSendQueuedImmediately(immediate.id));
  expect(controller.signal.aborted).toBe(true);
  expect(send).not.toHaveBeenCalled();
  act(() => result.current.onTurnFinished({ ...completedTurn, doneReceived: false }, send));
  act(() => vi.runOnlyPendingTimers());
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "send now", [], expect.objectContaining({ queueItemId: immediate.id }),
  );
  expect(result.current.activePromptQueue.items).toEqual([waiting]);
});

it("dispatches at most once per runId and ignores late done after Stop (T07 & T10)", () => {
  const { result, send, add } = setupQueue();
  add("first queued");
  add("second queued");

  // Duplicate finish for the exact same runId must dispatch only once
  act(() => result.current.onTurnFinished({ ...completedTurn, runId: 42 }, send));
  act(() => result.current.onTurnFinished({ ...completedTurn, runId: 42 }, send));
  act(() => vi.advanceTimersByTime(150));
  expect(send).toHaveBeenCalledTimes(1);
  expect(result.current.activePromptQueue.items).toHaveLength(1);

  // Stop beats late serverTurnOutcome (verified) on runId 43 -> pauses as aborted, dispatches 0
  result.current.userStoppedByConvRef.current.set(conversationId, true);
  act(() =>
    result.current.onTurnFinished(
      { ...completedTurn, runId: 43, serverTurnOutcome: evaluateTurnOutcome({}) },
      send
    )
  );
  act(() => vi.runOnlyPendingTimers());
  expect(send).toHaveBeenCalledTimes(1);
  expect(result.current.activePromptQueue).toMatchObject({ mode: "paused", pauseReason: "aborted" });
});

it("pauses queue on partial, conflict, and empty failed edit (no_changes) outcomes", () => {
  const cases = [
    { outcome: evaluateTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 1, partial: true }), reason: "partial" },
    { outcome: evaluateTurnOutcome({ hasConflict: true }), reason: "conflict" },
    { outcome: evaluateTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 0, failedEditAttempts: 1 }), reason: "no_changes" },
  ] as const;

  for (const tc of cases) {
    const { result, send, add } = setupQueue();
    add("queued follow-up");
    act(() => result.current.onTurnFinished({ ...completedTurn, serverTurnOutcome: tc.outcome }, send));
    act(() => vi.runOnlyPendingTimers());
    expect(result.current.activePromptQueue).toMatchObject({ mode: "paused", pauseReason: tc.reason });
    expect(send).not.toHaveBeenCalled();
    cleanup();
  }
});
