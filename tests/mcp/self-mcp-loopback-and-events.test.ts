import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as mcpGET, POST as mcpPOST } from "@/app/api/mcp/route";
import { GET as mcpEventsGET } from "@/app/api/mcp/events/route";
import { clearMcpActivityForTest, subscribeMcpActivity } from "@/lib/mcp-server/activity-log";
import { BITTER_MCP_TOOLS } from "@/lib/mcp-server/tool-definitions";

describe("Self MCP loopback guard and real-time activity events", () => {
  beforeEach(() => {
    vi.stubEnv("BITTER_LOCAL_MODE", "1");
    clearMcpActivityForTest();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    clearMcpActivityForTest();
  });

  test("allows Next.js loopback x-forwarded-for headers while rejecting external hops and spoofed hosts", async () => {
    for (const xff of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "127.0.0.1, ::1"]) {
      const req = new Request("http://127.0.0.1:3000/api/mcp", {
        headers: { host: "127.0.0.1:3000", "x-forwarded-for": xff },
      });
      const res = await mcpGET(req);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { toolCount: number; tools: unknown[] };
      expect(body.toolCount).toBe(BITTER_MCP_TOOLS.length);
      expect(body.tools).toHaveLength(BITTER_MCP_TOOLS.length);
    }

    const badHeaderSets: Array<Record<string, string>> = [
      { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.5" },
      { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.5, 127.0.0.1" },
      { host: "localhost.evil.com:3000", "x-forwarded-for": "127.0.0.1" },
      { host: "127.0.0.1:3000", origin: "https://evil.example" },
    ];
    for (const bad of badHeaderSets) {
      const res = await mcpGET(new Request("http://127.0.0.1:3000/api/mcp", { headers: bad }));
      expect(res.status).toBe(403);
    }
  });

  test("emits live running -> ok/error activity events and exposes them via /api/mcp/events", async () => {
    const seen: string[] = [];
    const unsub = subscribeMcpActivity((ev) => seen.push(`${ev.toolName}:${ev.status}`));
    try {
      const callRes = await mcpPOST(
        new Request("http://127.0.0.1:3000/api/mcp", {
          method: "POST",
          headers: {
            host: "127.0.0.1:3000",
            "x-forwarded-for": "::ffff:127.0.0.1",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 42,
            method: "tools/call",
            params: { name: "bitter_list_skills", arguments: {} },
          }),
        })
      );
      expect(callRes.status).toBe(200);
      expect(seen).toEqual(["bitter_list_skills:running", "bitter_list_skills:ok"]);

      const evRes = await mcpEventsGET(
        new Request("http://127.0.0.1:3000/api/mcp/events?format=json", {
          headers: { host: "127.0.0.1:3000", "x-forwarded-for": "127.0.0.1" },
        })
      );
      expect(evRes.status).toBe(200);
      const evJson = (await evRes.json()) as {
        events: Array<{ toolName: string; status: string; durationMs: number | null }>;
      };
      expect(evJson.events).toHaveLength(1);
      expect(evJson.events[0]?.toolName).toBe("bitter_list_skills");
      expect(evJson.events[0]?.status).toBe("ok");
      expect(evJson.events[0]?.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      unsub();
    }
  });
});
