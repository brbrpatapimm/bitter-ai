import { createServer } from "node:http";
import * as security from "@/lib/request-security";
import { afterEach, expect, test, vi } from "vitest";
import { handleBitterSendPrompt } from "@/lib/mcp-server/send-prompt";

afterEach(() => { vi.restoreAllMocks(); });

const event = (type: string, data: unknown) => `event: ${type}\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
const delta = event("delta", { text: "partial" });
const done = event("done", { conversationId: "test" });

function send(stream: string, ac?: AbortController) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    ac?.abort();
    return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
  });
  return handleBitterSendPrompt({ prompt: "review", cli_token: "btr_test" }, ".", new Request(
    "http://127.0.0.1:3000/api/mcp", { method: "POST", signal: ac?.signal }));
}

test.each(["", delta, delta + event("partial_saved", { conversationId: "p" }),
  delta + event("error", { message: "failure" }), event("error", {}) + done])(
  "empty, partial and failed SSE must not look successful %#", async (stream) => {
    const result = await send(stream);
    expect(result.isError).toBe(true);
    expect(result.payload).toMatchObject({ ok: false });
  });

test("client abort wins even if transport resolves with a buffered result", async () => {
  const result = await send(delta + done, new AbortController());
  expect(result.payload).toMatchObject({ ok: false, aborted: true });
});

test("deduplicates child snapshots, separates child failure from parent success and flags tool truncation", async () => {
  const update = (agent: object) => event("subagent_update", { id: "group", autoSpawned: true, agents: [agent] });
  const result = await send(update({ id: "r", status: "running", role: "Reviewer", modelUsed: "model" }) +
    update({ id: "r", status: "failed", error: "Connection error: SECRET", summary: "SECRET",
      stepsCount: 2, durationMs: 123 }) + event("tool_call", { name: "read_file" }).repeat(41) + delta + done);
  expect(result.isError).toBe(false);
  expect(result.payload).toMatchObject({ ok: true, toolCallCount: 41, toolsTruncated: true,
    subagents: [{ id: "r", role: "Reviewer", status: "failed", modelUsed: "model",
      autoSpawned: true, failureKind: "connection", stepsCount: 2, durationMs: 123 }] });
  expect(JSON.stringify(result.payload)).not.toContain("SECRET");
  expect((result.payload as { toolsCalled: unknown[] }).toolsCalled).toHaveLength(40);
});

test("ignores placeholders and retains separate groups and discarded auto attempts", async () => {
  const result = await send(event("subagent_update", { id: "a", autoSpawned: true,
    agents: [{ id: "pending_0", status: "running" }, null, { id: "r", status: "failed",
      lastAttemptedModel: "offline", error: "Step timed out" }] }) +
    event("subagent_update", { id: "a", agents: [], dismissed: true }) +
    event("subagent_update", { id: "b", agents: [{ id: "r", status: "done", modelUsed: "online" }] }) + done);
  expect(result.payload).toMatchObject({ ok: true, toolCallCount: 0, toolsTruncated: false, subagents: [
    { groupId: "a", id: "r", lastAttemptedModel: "offline", dismissed: true, failureKind: "timeout" },
    { groupId: "b", id: "r", modelUsed: "online", autoSpawned: false },
  ] });
});

test("Stop closes an active loopback SSE request and a subsequent prompt still works", async () => {
  const ac = new AbortController();
  let resolveClose!: () => void;
  const closed = new Promise<void>(resolve => { resolveClose = resolve; });
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (++requests === 1) {
      res.once("close", resolveClose);
      res.write(delta, () => { setTimeout(() => ac.abort(), 20); });
    } else {
      res.end(event("delta", { text: "recovered" }) + done);
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No loopback port");
    const origin = "http://127.0.0.1:" + address.port;
    vi.spyOn(security, "getTrustedOrigin").mockReturnValue(origin);
    const call = (signal?: AbortSignal) => handleBitterSendPrompt(
      { prompt: "probe", cli_token: "btr_fixture" }, ".", new Request(origin + "/api/mcp", { signal }));
    const first = await call(ac.signal);
    expect(first.payload).toMatchObject({ ok: false, aborted: true });
    await closed;
    expect((await call()).payload).toMatchObject({ ok: true, response: "recovered" });
    expect(requests).toBe(2);
  } finally {
    ac.abort();
    server.close();
    server.closeAllConnections();
  }
}, 5000);
