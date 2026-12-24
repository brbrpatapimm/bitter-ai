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

test("Card 75 E2E: Real provider streaming turn records normalized usage and USD cost into SQLite and HubUsageDashboard with zero POSTs to /api/workforce/usage", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-n75-"));
  const wsA = path.join(tmpBase, "ws-n75-usage");
  fs.mkdirSync(wsA, { recursive: true });
  fs.writeFileSync(path.join(wsA, "README.md"), "# N75 usage fixture\n", "utf8");

  const convId = crypto.randomUUID();
  let usagePostCount = 0;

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
            title: "N75 Usage Turn",
            model_preset: "gemini-fixture",
            created_at: TIMESTAMP,
            updated_at: TIMESTAMP,
          },
        ],
        messages: [],
      },
    });
    expect(seedRes.ok()).toBe(true);

    const page = await context.newPage();
    await injectLocalDir(page, wsA);
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.includes("/api/workforce/usage") && route.request().method() === "POST") {
        usagePostCount += 1;
      }
      if (!url.startsWith(appOrigin) && !url.startsWith(fixtureOrigin) && !url.startsWith("data:") && !url.startsWith("blob:")) {
        return route.abort();
      }
      return route.continue();
    });

    await page.goto("/app?desktopReady=1");
    const convLoad = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${convId}`) && res.request().method() === "GET"
    );
    await page.getByText("N75 Usage Turn").first().click();
    expect((await convLoad).status()).toBe(200);

    // Send a real chat turn via /api/chat -> fixture emits usage { prompt_tokens: 120, cached: 20, completion_tokens: 45 }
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

    // Open Agent Hub -> Metrics -> Usage and cost ledger
    await page.getByRole("button", { name: /Agent Hub/i }).click();
    await page.getByRole("button", { name: /^Metrics$/i }).click();
    const ledgerRegion = page.getByRole("region", { name: "Usage and cost ledger" });
    await expect(ledgerRegion).toBeVisible({ timeout: 15_000 });
    await expect(ledgerRegion).toContainText("gemini-fixture", { timeout: 15_000 });
    // Expected exact micro-USD: (100 * 1_000_000 + 20 * 250_000 + 45 * 4_000_000) / 1_000_000 = 285 micro-USD -> USD 0.0003
    await expect(ledgerRegion.locator('[data-currency-total="USD"]')).toContainText("USD 0.0003", {
      timeout: 15_000,
    });

    // Independently verify API ledger summary matches fixture call
    const apiRes = await request.get(
      `${appOrigin}/api/workforce/usage?workspaceRoot=${encodeURIComponent(wsA)}`,
      { headers }
    );
    expect(apiRes.status()).toBe(200);
    const body = (await apiRes.json()) as {
      summary: {
        totalLogicalRequests: number;
        totalsByCurrencyMicro: Record<string, number>;
        rows: Array<{ requestId: string; modelActual: string; costMicro: number | null; costStatus: string }>;
      };
    };
    expect(body.summary.totalLogicalRequests).toBeGreaterThanOrEqual(1);
    expect(body.summary.totalsByCurrencyMicro.USD).toBe(285);
    expect(body.summary.rows.some((r) => r.requestId.startsWith("parentreq_") && r.costStatus === "exact")).toBe(true);

    // Zero POSTs to /api/workforce/usage were ever sent
    expect(usagePostCount).toBe(0);
  } finally {
    await request.post(`${fixtureOrigin}/test/reset`).catch(() => {});
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
