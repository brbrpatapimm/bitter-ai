import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { appOrigin } from "./fixtures/settings.mjs";

function makeSessionCookie() {
  const session = Buffer.from(
    JSON.stringify({
      access_token: "bitter-playwright-access-token",
      refresh_token: "bitter-playwright-refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString("base64url");
  return {
    name: "sb-127-auth-token",
    value: `base64-${session}`,
    url: appOrigin,
  };
}

async function injectLocalDir(page: Page, localDir: string) {
  await page.addInitScript((dir: string) => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        if (cmd === "get_default_local_dir") return dir;
        if (cmd === "window_is_maximized" || cmd === "plugin:window|is_maximized") return false;
        return null;
      },
    };
  }, localDir);
}

test("FK53 E2E: Detaching B updates graph & list views, handoff fences stale tab retry with 409, and Stop subtree leaves C running", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-fk53-"));
  const ws = path.join(tmpBase, "ws-board");
  fs.mkdirSync(ws, { recursive: true });

  try {
    for (const node of [
      { nodeId: "A", title: "Create schema", ownerAgentId: "agent-a", status: "running", dependsOn: [] },
      { nodeId: "B", title: "Consume schema", ownerAgentId: "agent-b", status: "waiting_dependency", dependsOn: ["A"] },
      { nodeId: "C", title: "Parallel docs", ownerAgentId: "agent-c", status: "running", dependsOn: [] },
    ]) {
      const r = await request.post(`${appOrigin}/api/workforce/interactive-board`, {
        headers,
        data: { action: "upsert_node", workspaceRoot: ws, ...node },
      });
      expect(r.status()).toBe(201);
    }

    const tab1 = await context.newPage();
    const tab2 = await context.newPage();
    await injectLocalDir(tab1, ws);
    await injectLocalDir(tab2, ws);

    for (const p of [tab1, tab2]) {
      await p.goto("/app?desktopReady=1");
      await p.getByRole("button", { name: /Agent Hub/i }).click();
      await p.getByRole("button", { name: /^Dependencies$/i }).click();
      await expect(p.getByRole("region", { name: "Dependency and handoff board" })).toBeVisible();
    }

    const region1 = tab1.getByRole("region", { name: "Dependency and handoff board" });
    const region2 = tab2.getByRole("region", { name: "Dependency and handoff board" });

    // Detach B from A in list view and verify Graph view reflects zero edges
    await region1.getByRole("button", { name: "Detach deps B" }).click();
    await expect(region1.getByRole("status")).toContainText("Updated dependencies for B");
    await region1.getByRole("button", { name: "Graph view" }).click();
    await expect(region1.getByTestId("board-graph-view")).toContainText("Edges: none");

    // Handoff A in tab 1 -> tab 2 syncs owner to backup-agent
    await region1.getByRole("button", { name: "List view" }).click();
    await region1.getByRole("button", { name: "Handoff A" }).click();
    await expect(region1.getByRole("status")).toContainText("Handed off A");
    await expect(region2.locator('[data-node-id="A"]')).toContainText("owner:backup-agent");

    // Stale old-owner retry via API returns 409 conflict
    const staleRes = await request.post(`${appOrigin}/api/workforce/interactive-board`, {
      headers,
      data: {
        action: "retry",
        workspaceRoot: ws,
        nodeId: "A",
        actorAgentId: "agent-a",
        expectedRevision: 1,
        expectedGeneration: 1,
        idempotencyKey: "stale-e2e-retry",
      },
    });
    expect(staleRes.status()).toBe(409);

    // Stop subtree A keeps C running
    await region1.getByRole("button", { name: "Stop subtree A" }).click();
    await expect(region1.locator('[data-node-id="A"]')).toContainText("stopped");
    await expect(region1.locator('[data-node-id="C"]')).toContainText("running");
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
