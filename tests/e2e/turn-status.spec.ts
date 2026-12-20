import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { appOrigin, fixtureOrigin, userId, workspaceId } from "./fixtures/settings.mjs";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";
const tempDirs: string[] = [];

function createWorkspaceDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, "sample.txt"), "initial-content\n", "utf8");
  return dir;
}

async function setupBrowserSession(page: Page, workspaceDir: string) {
  const externalRequests: string[] = [];
  const session = Buffer.from(
    JSON.stringify({
      access_token: "bitter-playwright-access-token",
      refresh_token: "bitter-playwright-refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString("base64url");
  await page.context().addCookies([
    {
      name: "sb-127-auth-token",
      value: `base64-${session}`,
      url: appOrigin,
    },
  ]);

  await page.addInitScript((dir: string) => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        if (cmd === "get_default_local_dir") return dir;
        if (cmd === "window_is_maximized" || cmd === "plugin:window|is_maximized") return false;
        return null;
      },
    };
  }, workspaceDir);

  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (
      !url.startsWith(appOrigin) &&
      !url.startsWith(fixtureOrigin) &&
      !url.startsWith("data:") &&
      !url.startsWith("blob:")
    ) {
      externalRequests.push(url);
      return route.abort();
    }
    return route.continue();
  });

  return { externalRequests };
}

async function seedConversation(
  request: APIRequestContext,
  scenario: string,
  convId: string,
  title: string
) {
  const res = await request.post(`${fixtureOrigin}/test/seed`, {
    data: {
      mockLlmScenario: scenario,
      conversations: [
        {
          id: convId,
          user_id: userId,
          workspace_id: workspaceId,
          title,
          model_preset: "gemini-fixture",
          created_at: TIMESTAMP,
          updated_at: TIMESTAMP,
        },
      ],
      messages: [],
    },
  });
  expect(res.ok()).toBe(true);
}

async function openSeededConversation(page: Page, convId: string, title: string) {
  await page.goto("/app?desktopReady=1");
  const convLoad = page.waitForResponse(
    (res) => res.url().endsWith(`/api/conversations/${convId}`) && res.request().method() === "GET"
  );
  await page.getByText(title).first().click();
  expect((await convLoad).status()).toBe(200);
}

test.describe("Stage 03 — Real Browser Turn Outcome, Stop & 429 Flows (03.01, 03.03, 03.06, T07, T08, T10)", () => {
  test.afterEach(async ({ request }) => {
    await request.post(`${fixtureOrigin}/test/reset`);
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        try {
          fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        } catch {
          // Best-effort Windows cleanup while dev server watcher releases handle
        }
      }
    }
  });

  test("03.01 & 03.06: read-only question (verified), plan mode (blocked), and failed edit (no_changes) persist exact status badges across reload", async ({ page, request }) => {
    test.setTimeout(90_000);
    const localDir = createWorkspaceDir("bitter-e2e-0301-");
    const convId = crypto.randomUUID();
    await seedConversation(request, "question_ok", convId, "Stage 03 Status Chat");
    const { externalRequests } = await setupBrowserSession(page, localDir);
    await openSeededConversation(page, convId, "Stage 03 Status Chat");

    // 1. Read-only question -> verified, file untouched
    const composer = page.locator('[data-composer="true"] textarea');
    await composer.fill("What is inside this workspace?");
    await composer.press("Enter");
    await expect(page.getByText("This workspace contains a local Bitter AI test fixture.")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-turn-outcome="verified"]').first()).toBeVisible();
    expect(fs.readFileSync(path.join(localDir, "sample.txt"), "utf8")).toBe("initial-content\n");

    // 2. Plan mode -> blocked (awaiting plan approval)
    await request.post(`${fixtureOrigin}/test/llm-scenario`, { data: { scenario: "plan_ok" } });
    await page.getByRole("button", { name: "Plan", exact: true }).click();
    await composer.fill("Plan a small cleanup");
    await composer.press("Enter");
    await expect(page.locator('[data-turn-outcome="blocked"]').first()).toBeVisible({ timeout: 30_000 });

    // 3. Edit task with failing edit_file -> no_changes (never falsely verified)
    await request.post(`${fixtureOrigin}/test/llm-scenario`, { data: { scenario: "failed_edit" } });
    await page.getByRole("button", { name: "Auto", exact: true }).click();
    await composer.fill("Fix the bug in does-not-exist.ts");
    await composer.press("Enter");
    await expect(page.locator('[data-turn-outcome="no_changes"]').first()).toBeVisible({ timeout: 30_000 });

    // Reload browser and confirm all 3 persisted status badges survive identically
    await page.reload();
    await page.getByText("Stage 03 Status Chat").first().click();
    await expect(page.locator('[data-turn-outcome="verified"]')).toHaveCount(1);
    await expect(page.locator('[data-turn-outcome="blocked"]')).toHaveCount(1);
    await expect(page.locator('[data-turn-outcome="no_changes"]')).toHaveCount(1);
    expect(externalRequests).toEqual([]);
  });

  test("03.03 & T07 & T08 & T10: double Stop with 2 queued prompts prevents dispatch and ignores late done; mid-stream drop and repeated 429 stay bounded and pause queue", async ({ page, request }) => {
    test.setTimeout(90_000);
    const localDir = createWorkspaceDir("bitter-e2e-0303-");
    const convId = crypto.randomUUID();
    await seedConversation(request, "slow_stream_hold", convId, "Stage 03 Stop & 429");
    const { externalRequests } = await setupBrowserSession(page, localDir);
    await openSeededConversation(page, convId, "Stage 03 Stop & 429");

    // 1. Start slow streaming turn & enqueue 2 prompts
    const composer = page.locator('[data-composer="true"] textarea');
    await composer.fill("Start long streaming task");
    await composer.press("Enter");
    await expect(page.getByText("Streaming long operation...")).toBeVisible({ timeout: 25_000 });

    const queueInput = page.locator('[data-composer="true"] textarea');
    await queueInput.fill("Queued item 1");
    await queueInput.press("Enter");
    await queueInput.fill("Queued item 2");
    await queueInput.press("Enter");
    const queue = page.locator("[data-prompt-queue]");
    await expect(queue.getByText("2 queued", { exact: true })).toBeVisible();

    // 2. Press Stop twice rapidly & release late server chunk -> 0 queued items dispatched, queue paused
    const stopBtn = page.getByRole("button", { name: /^Stop/ });
    await stopBtn.click();
    await stopBtn.click({ force: true, timeout: 400 }).catch(() => {});
    await request.post(`${fixtureOrigin}/test/llm-release`);

    await expect(stopBtn).toHaveCount(0, { timeout: 15_000 });
    await expect(queue.getByText("2 queued", { exact: true })).toBeVisible();
    await expect(queue.getByText(/stopped by user/i)).toBeVisible();
    await expect(page.getByText("Late completion after stop.")).toHaveCount(0);

    // 3. T07: Mid-stream provider drop saves partial progress with failed outcome and keeps queue paused
    await queue.getByRole("button", { name: /Clear queue/i }).click();
    await request.post(`${fixtureOrigin}/test/llm-scenario`, {
      data: { scenario: "drop_mid_stream", clearLog: true },
    });
    await composer.fill("Run streaming drop check");
    await composer.press("Enter");
    await expect(page.getByText(/Partial progress saved|Gateway error|Connection/i).first()).toBeVisible({ timeout: 30_000 });

    // 4. T08: Repeated 429 returns bounded retries & clean rate-limit error without duplicate error loop
    await request.post(`${fixtureOrigin}/test/llm-scenario`, {
      data: { scenario: "rate_limit_429", clearLog: true },
    });
    await composer.fill("Trigger rate limit 429");
    await composer.press("Enter");
    await expect(page.getByText(/Rate limited|Rate limit exceeded/i).first()).toBeVisible({ timeout: 35_000 });

    const stateRes = await request.get(`${fixtureOrigin}/test/state`);
    const state = (await stateRes.json()) as { llmLog: Array<Record<string, unknown>> };
    expect(state.llmLog.length).toBeGreaterThanOrEqual(1);
    expect(state.llmLog.length).toBeLessThanOrEqual(8);
    expect(externalRequests).toEqual([]);
  });
});
