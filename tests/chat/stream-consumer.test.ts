import type OpenAI from "openai";
import { expect, it, vi } from "vitest";
import { createModelAttemptState } from "@/lib/chat/model-stream-types";
import { createStreamConsumer } from "@/lib/chat/stream-consumer";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { createTurnRunProgress, createTurnStepProgress } from "@/lib/chat/turn-progress";
import { StreamSanitizer } from "@/lib/stream-guard";

function setupStream() {
  const cancellation = new AbortController();
  const send = vi.fn();
  const emitLiveUpdate = vi.fn();
  const toolCallMap = new Map<number, { id: string; name: string; arguments: string }>();
  const toolTurn = createToolTurnState("test-model", "");
  const stepProgress = createTurnStepProgress(false);
  const { processChunk } = createStreamConsumer({
    winner: {
      model: "test-model",
      role: "primary",
      iterator: { next: async () => ({ done: true, value: undefined }) },
      firstChunk: null,
      abortController: new AbortController(),
      releaseSlot: vi.fn(),
    },
    attempt: createModelAttemptState("test-model"),
    rawCandidates: ["test-model"],
    turnProgress: createTurnRunProgress(null),
    send,
    activeConversationId: "test-conversation",
    toolTurn,
    request: new Request("http://localhost/api/chat", { signal: cancellation.signal }),
    isExplicitModelSelection: false,
    explicitPrimaryModel: null,
    toolCallMap,
    sanitizer: new StreamSanitizer(),
    stepProgress,
    emitLiveUpdate,
    assistantTextBeforeAttempt: "",
  });
  const push = (delta: OpenAI.Chat.Completions.ChatCompletionChunk.Choice.Delta) =>
    processChunk({
      id: "test-chunk",
      object: "chat.completion.chunk",
      model: "test-model",
      created: 0,
      choices: [{ index: 0, delta, finish_reason: null }],
    });
  return { cancellation, emitLiveUpdate, push, send, toolCallMap, toolTurn, stepProgress };
}

it("rolls back provisional text once and assembles split tool calls", () => {
  const { emitLiveUpdate, push, send, toolCallMap, toolTurn, stepProgress } = setupStream();
  push({ content: "I will inspect the local file." });
  push({ tool_calls: [{ index: 0, id: "read-1", function: { name: "read_", arguments: '{"path":' } }] });
  push({ tool_calls: [{ index: 0, function: { name: "file", arguments: '"note.md"}' } }] });

  expect(emitLiveUpdate).toHaveBeenCalledExactlyOnceWith("I will inspect the local file.");
  expect(send.mock.calls).toEqual([
    ["delta", { text: "I will inspect the local file." }],
    ["replace_text", { text: "" }],
  ]);
  expect(toolTurn.assistantText).toBe("");
  expect(stepProgress.stepText).toBe("");
  expect(toolCallMap.get(0)).toEqual({ id: "read-1", name: "read_file", arguments: '{"path":"note.md"}' });
});

it("ignores further chunks after the request is aborted", () => {
  const { cancellation, push, send } = setupStream();
  cancellation.abort();
  expect(push({ content: "late chunk" })).toBe("break");
  expect(send).not.toHaveBeenCalled();
});
