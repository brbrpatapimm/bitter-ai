import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET, POST } from "@/app/api/memory/route";

vi.mock("@/lib/auth", () => ({
  resolveAuth: vi.fn(async () => ({
    userId: "user-r06-test",
    db: {
      from: () => ({
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      }),
    },
  })),
}));

vi.mock("@/lib/local-fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/local-fs")>();
  return {
    ...actual,
    isLocalDesktopRuntime: () => true,
  };
});

describe("R06: /api/memory subagentRouting validation and persistence", () => {
  let tmpDataDir = "";
  const prevDataDir = process.env.BITTER_DATA_DIR;

  beforeEach(() => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-r06-api-"));
    process.env.BITTER_DATA_DIR = tmpDataDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.BITTER_DATA_DIR;
    else process.env.BITTER_DATA_DIR = prevDataDir;
    if (tmpDataDir) {
      try {
        fs.rmSync(tmpDataDir, { recursive: true, force: true });
      } catch {
        // Windows may hold the SQLite WAL file handle briefly after GET /api/memory.
      }
    }
  });

  test("persists custom role models, clears one role, resets cleanly, and rejects invalid mode", async () => {
    // 1) Invalid mode returns 400
    const badRes = await POST(
      new Request("http://127.0.0.1/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_preferences",
          subagentRouting: { mode: "bogus_mode" },
        }),
      })
    );
    expect(badRes.status).toBe(400);

    // 2) Save custom per-role models with cross-provider fallback OFF
    const saveRes = await POST(
      new Request("http://127.0.0.1/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_preferences",
          subagentRouting: {
            mode: "custom",
            allowCrossProviderFallback: false,
            roleModels: {
              explorer: "openrouter::explorer-fast",
              reviewer: "antigravity::gemini-helium-high",
            },
          },
        }),
      })
    );
    expect(saveRes.status).toBe(200);
    const saved = await saveRes.json();
    expect(saved.preferences.subagentRouting).toEqual({
      mode: "custom",
      allowCrossProviderFallback: false,
      roleModels: {
        explorer: "openrouter::explorer-fast",
        reviewer: "antigravity::gemini-helium-high",
      },
    });

    // 3) Clear one role without clobbering the other
    const clearOneRes = await POST(
      new Request("http://127.0.0.1/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_preferences",
          subagentRouting: {
            roleModels: { explorer: "" },
          },
        }),
      })
    );
    expect(clearOneRes.status).toBe(200);
    const cleared = await clearOneRes.json();
    expect(cleared.preferences.subagentRouting.roleModels).toEqual({
      reviewer: "antigravity::gemini-helium-high",
    });

    // 4) GET returns persisted preferences
    const getRes = await GET(new Request("http://127.0.0.1/api/memory"));
    expect(getRes.status).toBe(200);
    const fetched = await getRes.json();
    expect(fetched.preferences.subagentRouting).toEqual({
      mode: "custom",
      allowCrossProviderFallback: false,
      roleModels: {
        reviewer: "antigravity::gemini-helium-high",
      },
    });

    // 5) Reset clears all roles and restores inherit_parent with cross-provider OFF
    const resetRes = await POST(
      new Request("http://127.0.0.1/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_preferences",
          subagentRouting: {
            mode: "inherit_parent",
            allowCrossProviderFallback: false,
            roleModels: {
              planner: "",
              explorer: "",
              coder: "",
              reviewer: "",
              verifier: "",
            },
            allowedFallbackModels: [],
          },
        }),
      })
    );
    expect(resetRes.status).toBe(200);
    const reset = await resetRes.json();
    expect(reset.preferences.subagentRouting).toEqual({
      mode: "inherit_parent",
      allowCrossProviderFallback: false,
      roleModels: {},
      allowedFallbackModels: [],
    });
  });
});
