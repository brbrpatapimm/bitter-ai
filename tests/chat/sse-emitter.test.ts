import { expect, it } from "vitest";
import { createChatSseEmitter } from "@/lib/chat/sse-emitter";

it("serializes SSE frames in order and skips events after abort", async () => {
  const abort = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = createChatSseEmitter(controller, abort.signal);
      send("delta", { text: "hello\nworld" });
      send("done", { conversationId: "conversation" });
      abort.abort();
      send("error", { message: "disconnected" });
      controller.close();
    },
  });
  expect(await new Response(stream).text()).toBe(
    'event: delta\ndata: {"text":"hello\\nworld"}\n\nevent: done\ndata: {"conversationId":"conversation"}\n\n',
  );
});

it("tolerates a closed stream", () => {
  new ReadableStream<Uint8Array>({
    start(controller) {
      const send = createChatSseEmitter(controller, new AbortController().signal);
      controller.close();
      expect(() => send("status", { message: "closed" })).not.toThrow();
    },
  });
});
