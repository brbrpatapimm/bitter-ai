import { beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/chat/route";
import { createChatSseEmitter } from "@/lib/chat/sse-emitter";

const { resolveAuth, prepareChatTurn, runChatTurn } = vi.hoisted(() => ({
  resolveAuth: vi.fn(),
  prepareChatTurn: vi.fn(),
  runChatTurn: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ resolveAuth }));
vi.mock("@/lib/chat/prepare-chat-turn", () => ({ prepareChatTurn }));
vi.mock("@/lib/chat/turn-orchestrator", () => ({ runChatTurn }));

const auth = { userId: "test-user" };

function request(payload: unknown) {
  return new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify(payload) });
}

beforeEach(() => {
  vi.resetAllMocks();
  resolveAuth.mockResolvedValue(auth);
});

it("rejects unauthenticated and invalid requests before preparing a turn", async () => {
  resolveAuth.mockResolvedValueOnce(null);
  expect((await POST(request({ message: "hello" }))).status).toBe(401);
  expect((await POST(request({ message: "    " }))).status).toBe(400);
  expect(prepareChatTurn).not.toHaveBeenCalled();
  expect(runChatTurn).not.toHaveBeenCalled();
});

it("returns preparation failures as HTTP responses", async () => {
  prepareChatTurn.mockResolvedValue(Response.json({ error: "Conversation not found" }, { status: 404 }));
  const response = await POST(request({ message: "hello" }));
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Conversation not found" });
  expect(runChatTurn).not.toHaveBeenCalled();
});

it("passes validated input to preparation and streams the prepared turn", async () => {
  const prepared = { activeConversationId: "test-conversation" };
  prepareChatTurn.mockResolvedValue(prepared);
  runChatTurn.mockImplementation((incoming: Request, controller: ReadableStreamDefaultController<Uint8Array>) => {
    const send = createChatSseEmitter(controller, incoming.signal);
    send("delta", { text: "hello" });
    send("done", { conversationId: prepared.activeConversationId });
    controller.close();
  });
  const incoming = request({ message: " hello ", executionMode: "plan" });
  const response = await POST(incoming);

  expect(prepareChatTurn).toHaveBeenCalledWith(auth, expect.objectContaining({ message: "hello", executionMode: "plan" }));
  expect(runChatTurn).toHaveBeenCalledWith(incoming, expect.anything(), prepared);
  expect(response.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
  expect(await response.text()).toBe(
    'event: delta\ndata: {"text":"hello"}\n\nevent: done\ndata: {"conversationId":"test-conversation"}\n\n',
  );
});
