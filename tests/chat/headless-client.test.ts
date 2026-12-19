import { afterEach, describe, expect, it, vi } from "vitest";
import { BitterHeadlessClient } from "../../packages/sdk/src/client";

afterEach(() => vi.unstubAllGlobals());

describe("headless SDK stream completion", () => {
  const delta = 'event: delta\ndata: {"text":"response"}\n\n';

  it.each([
    { name: "completed stream", stream: delta + 'event: done\ndata: {}\n\n', exitCode: 0, errors: [] },
    { name: "truncated stream", stream: delta, exitCode: 1, errors: ["Chat stream ended before the done event."] },
    { name: "server failure", stream: 'event: error\ndata: {"message":"server failure"}\n\n', exitCode: 1, errors: ["server failure"] },
  ])("reports the correct result for a $name", async ({ stream, exitCode, errors }) => {
    vi.stubGlobal("fetch", async () => new Response(stream));
    const result = await new BitterHeadlessClient().runHeadless({ message: "Test" });
    expect(result).toMatchObject({ ok: exitCode === 0, exitCode, errors });
  });
});
