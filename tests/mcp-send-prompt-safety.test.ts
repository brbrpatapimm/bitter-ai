import { afterEach, describe, expect, test, vi } from "vitest";
import { handleBitterSendPrompt } from "@/lib/mcp-server/send-prompt";
import { prepareChatConversation } from "@/lib/chat/turn-conversation";
import type { AuthContext } from "@/lib/auth";
import type { ChatRequestPayload } from "@/lib/chat/request-schema";

vi.mock("@/lib/local-sessions", () => ({
  recordLocalSessionMessage: vi.fn(),
}));

describe("MCP send-prompt safety (dedup collision & abort forwarding)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("forwards unique clientRequestId on every bitter_send_prompt call", async () => {
    const seenIds: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { clientRequestId?: string };
      seenIds.push(body.clientRequestId ?? "");
      const sse =
        `event: done\ndata: ${JSON.stringify({ conversationId: `conv-${seenIds.length}`, modelUsed: "test-model" })}\n\n`;
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const req = (url: string) =>
      new Request(url, {
        method: "POST",
        headers: { Authorization: "Bearer btr_test_token" },
      });

    await handleBitterSendPrompt({ prompt: "Same prompt text", cwd: "C:\\ws\\a" }, "C:\\default", req("http://127.0.0.1:3000/api/mcp"));
    await handleBitterSendPrompt({ prompt: "Same prompt text", cwd: "C:\\ws\\b" }, "C:\\default", req("http://127.0.0.1:3000/api/mcp"));

    expect(seenIds).toHaveLength(2);
    expect(seenIds[0]).toBeTruthy();
    expect(seenIds[1]).toBeTruthy();
    expect(seenIds[0]).not.toBe(seenIds[1]);
  });

  test("forwards client request.signal abort to underlying /api/chat fetch", async () => {
    let downstreamAborted = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const sig = init?.signal as AbortSignal | undefined;
      return await new Promise<Response>((_resolve, reject) => {
        sig?.addEventListener(
          "abort",
          () => {
            downstreamAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true }
        );
      });
    });

    const clientAc = new AbortController();
    const request = new Request("http://127.0.0.1:3000/api/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer btr_test_token" },
      signal: clientAc.signal,
    });

    const callPromise = handleBitterSendPrompt({ prompt: "Long task", cwd: "C:\\ws\\a" }, "C:\\default", request);
    setTimeout(() => clientAc.abort("user-stop"), 20);
    const out = await callPromise;

    expect(downstreamAborted).toBe(true);
    expect(out.isError).toBe(true);
    expect((out.payload as { ok: boolean; aborted?: boolean }).aborted).toBe(true);
  });

  test("prepareChatConversation fallback dedupKey separates identical prompts in different localCwds", async () => {
    let seq = 0;
    const fakeAuth = {
      userId: "u-dedup-test",
      db: {
        from(table: string) {
          if (table === "conversations") {
            return {
              insert() {
                const id = `conv-cwd-${++seq}`;
                return {
                  select() {
                    return {
                      single: async () => ({ data: { id }, error: null }),
                    };
                  },
                };
              },
            };
          }
          return {
            insert: async () => ({ error: null }),
          };
        },
      },
    } as unknown as AuthContext;

    const makeData = (cwd: string) =>
      ({
        message: "Baca SOAL.md dalam workspace ini dan kerjakan sampai tuntas.",
        localContext: { enabled: true, cwd },
      }) as ChatRequestPayload;

    const r1 = await prepareChatConversation({
      auth: fakeAuth,
      requestedConversationId: undefined,
      workspaceId: "ws-shared",
      data: makeData("C:\\smoke\\H03-Cache"),
      titleSeed: "Baca SOAL.md dalam workspace ini dan kerjakan sampai tuntas.",
      effectivePreset: "auto",
      modelPreset: undefined,
      priorHistoryRows: [],
      storedUserContent: "Baca SOAL.md dalam workspace ini dan kerjakan sampai tuntas.",
    });
    const r2 = await prepareChatConversation({
      auth: fakeAuth,
      requestedConversationId: undefined,
      workspaceId: "ws-shared",
      data: makeData("C:\\smoke\\H04-Transaksi"),
      titleSeed: "Baca SOAL.md dalam workspace ini dan kerjakan sampai tuntas.",
      effectivePreset: "auto",
      modelPreset: undefined,
      priorHistoryRows: [],
      storedUserContent: "Baca SOAL.md dalam workspace ini dan kerjakan sampai tuntas.",
    });

    expect("conversationId" in r1 && r1.conversationId).toBe("conv-cwd-1");
    expect("conversationId" in r2 && r2.conversationId).toBe("conv-cwd-2");
  });

  test("forwards model_preset, modelPreset, and model aliases to /api/chat", async () => {
    const seenPresets: Array<string | undefined> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { modelPreset?: string };
      seenPresets.push(body.modelPreset);
      const sse =
        `event: done\ndata: ${JSON.stringify({ conversationId: "conv-m", modelUsed: body.modelPreset ?? "balanced" })}\n\n`;
      return new Response(sse, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    });

    const req = () =>
      new Request("http://127.0.0.1:3000/api/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer btr_test_token" },
      });

    await handleBitterSendPrompt({ prompt: "p1", model_preset: "custom-sakelar-ai::m1" }, "C:\\default", req());
    await handleBitterSendPrompt({ prompt: "p2", model: "custom-sakelar-ai::m2" }, "C:\\default", req());
    await handleBitterSendPrompt({ prompt: "p3", modelPreset: "custom-sakelar-ai::m3" }, "C:\\default", req());
    await handleBitterSendPrompt({ prompt: "p4", model_preset: "   ", model: "custom-sakelar-ai::m4" }, "C:\\default", req());
    await handleBitterSendPrompt({ prompt: "p5" }, "C:\\default", req());

    expect(seenPresets).toEqual([
      "custom-sakelar-ai::m1",
      "custom-sakelar-ai::m2",
      "custom-sakelar-ai::m3",
      "custom-sakelar-ai::m4",
      undefined,
    ]);
  });
});
