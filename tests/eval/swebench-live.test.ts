import { afterEach, expect, it, vi } from "vitest";
import { runLiveBitterTurn } from "@/scripts/eval/swebench-live";

vi.mock("@/lib/chat/turn-state", () => ({
  readRecentTurnTraces: () => [],
}));

afterEach(() => vi.unstubAllGlobals());

it("collects benchmark telemetry from a streamed response", async () => {
  const events = [
    'event: meta\ndata: {"conversationId":"test-conv","modelUsed":"model-b","fallbackFrom":"model-a"}\n\n',
    'event: tool_call\ndata: {"name":"repo_map"}\n\n',
    'event: command_request\ndata: {"exitCode":1}\n\n',
    'event: done\ndata: {"conversationId":"test-conv","modelUsed":"model-b","fallbackFrom":"model-a"}\n\n',
  ].join("");
  const fetchStub = vi.fn(async () => new Response(events));
  vi.stubGlobal("fetch", fetchStub);

  const result = await runLiveBitterTurn({
    baseUrl: "http://localhost:3000",
    token: "fixture-token",
    cwd: "/fixture",
    modelPreset: "model-a",
    prompt: "Run the fixture check",
    timeoutMs: 5_000,
  });

  expect(fetchStub).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    ok: true,
    modelUsed: "model-b",
    toolsCalled: 1,
    toolErrors: 1,
    step2ToolsUsed: ["repo_map"],
    failovers: 1,
  });
});
