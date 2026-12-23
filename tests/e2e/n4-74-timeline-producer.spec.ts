import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { appOrigin, fixtureOrigin, userId, workspaceId } from "./fixtures/settings.mjs";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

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

test("Card 74 E2E: Real chat turn and board handoff emit Decision Timeline events directly from server producers without any POST to /api/workforce/timeline", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-n74-"));
  const wsA = path.join(tmpBase, "ws-n74-timeline");
  fs.mkdirSync(wsA, { recursive: true });
  fs.writeFileSync(path.join(wsA, "README.md"), "# N74 fixture\n", "utf8");

  const convId = crypto.randomUUID();
  let timelinePostCount = 0;

  try {
    await request.post(`${fixtureOrigin}/test/reset`);
    const seedRes = await request.post(`${fixtureOrigin}/test/seed`, {
      data: {
        mockLlmScenario: "question_ok",
        conversations: [
          {
            id: convId,
            user_id: userId,
            workspace_id: workspaceId,
            title: "N74 Real Producer Turn",
            model_preset: "gemini-fixture",
            created_at: TIMESTAMP,
            updated_at: TIMESTAMP,
          },
        ],
        messages: [],
      },
    });
    expect(seedRes.ok()).toBe(true);

    // Seed one interactive board task (does NOT post to /api/workforce/timeline)
    const boardUpsert = await request.post(`${appOrigin}/api/workforce/interactive-board`, {
      headers,
      data: {
        action: "upsert_node",
        workspaceRoot: wsA,
        nodeId: "task-n74-board",
        title: "Investigate parser fallback",
        ownerAgentId: "agent-alpha",
        status: "running",
        dependsOn: [],
      },
    });
    expect(boardUpsert.status()).toBe(201);

    const page = await context.newPage();
    await injectLocalDir(page, wsA);
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.includes("/api/workforce/timeline") && route.request().method() === "POST") {
        timelinePostCount += 1;
      }
      if (!url.startsWith(appOrigin) && !url.startsWith(fixtureOrigin) && !url.startsWith("data:") && !url.startsWith("blob:")) {
        return route.abort();
      }
      return route.continue();
    });

    // 1. Run a real chat turn from the browser UI -> server turn-orchestrator emits timeline rows
    await page.goto("/app?desktopReady=1");
    const convLoad = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${convId}`) && res.request().method() === "GET"
    );
    await page.getByText("N74 Real Producer Turn").first().click();
    expect((await convLoad).status()).toBe(200);

    const composer = page.locator('[data-composer="true"] textarea');
    await composer.fill("What is inside this workspace?");
    const chatRes = page.waitForResponse(
      (res) => res.url().endsWith("/api/chat") && res.request().method() === "POST"
    );
    await composer.press("Enter");
    expect((await chatRes).status()).toBe(200);
    await expect(page.getByText("This workspace contains a local Bitter AI test fixture.")).toBeVisible({
      timeout: 30_000,
    });

    // 2. Trigger real interactive board handoff -> handoffBoardNode emits timeline handoff row
    await page.getByRole("button", { name: /Agent Hub/i }).click();
    await page.getByRole("button", { name: /^Dependencies$/i }).click();
    const boardRegion = page.getByRole("region", { name: "Dependency and handoff board" });
    await expect(boardRegion).toBeVisible({ timeout: 15_000 });
    await boardRegion.getByRole("button", { name: "Handoff task-n74-board" }).click();
    await expect(boardRegion.getByRole("status")).toContainText("Handed off task-n74-board");

    // 3. Open Timeline tab and verify server-produced runs appear with zero client POSTs
    await page.getByRole("button", { name: /^Timeline$/i }).click();
    const timelineRegion = page.getByRole("region", { name: "Decision timeline" });
    await expect(timelineRegion).toBeVisible({ timeout: 15_000 });

    const runSelect = timelineRegion.getByLabel("Select timeline run");
    await expect(runSelect).toBeVisible({ timeout: 15_000 });
    const options = await runSelect.locator("option").allTextContents();
    expect(options).toContain("task-n74-board");
    expect(options.length).toBeGreaterThanOrEqual(2);

    // Inspect board handoff run in UI
    await runSelect.selectOption("task-n74-board");
    await expect(timelineRegion).toContainText("Ownership transferred from agent-alpha");
    await timelineRegion.getByRole("button", { name: "Preview sanitized timeline export" }).click();
    const exportText = await timelineRegion.getByTestId("timeline-export-preview").innerText();
    expect(exportText).toContain("task-n74-board");
    expect(exportText).not.toContain(wsA);

    // Zero POSTs to /api/workforce/timeline were ever sent
    expect(timelinePostCount).toBe(0);
  } finally {
    await request.post(`${fixtureOrigin}/test/reset`).catch(() => {});
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
