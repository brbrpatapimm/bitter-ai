import { expect, test } from "@playwright/test";
import { appOrigin, workspaceId } from "./fixtures/settings.mjs";

test("loads item 101 via Load more, corrects it across reload, and deletes one without wiping", async ({ page }) => {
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

  // Ensure clean starting state for Playwright workspace
  const initialGet = await page.request.get(`${appOrigin}/api/memory?workspaceId=${workspaceId}`);
  expect(initialGet.ok()).toBe(true);
  const initialData = await initialGet.json();
  if (Number(initialData.episodicTotalCount ?? 0) > 0) {
    const wipeRes = await page.request.post(`${appOrigin}/api/memory`, {
      data: {
        action: "episodic_wipe_workspace",
        workspaceId,
        confirmWorkspaceName: "Playwright workspace",
        expectedCount: Number(initialData.episodicTotalCount),
      },
    });
    expect(wipeRes.ok()).toBe(true);
  }

  // Seed 101 active workspace episodic memories through the real API
  for (let n = 1; n <= 101; n++) {
    const label = String(n).padStart(3, "0");
    const addRes = await page.request.post(`${appOrigin}/api/memory`, {
      data: {
        action: "episodic_add",
        scopeType: "workspace",
        workspaceId,
        category: "fact",
        memoryKind: "fact",
        title: `Fixture Note ${label}`,
        content: `Paginated body content for fixture ${label}`,
      },
    });
    expect(addRes.ok(), `Failed seeding item ${label}`).toBe(true);
  }

  const verifySeed = await page.request.get(`${appOrigin}/api/memory?workspaceId=${workspaceId}`);
  expect(verifySeed.ok()).toBe(true);
  const verifySeedData = await verifySeed.json();
  expect(verifySeedData.episodicTotalCount).toBe(101);

  const openAgentSettings = async () => {
    await page.getByRole("button", { name: "New conversation in Playwright workspace" }).click();
    await expect(page.getByText("Playwright workspace").first()).toBeVisible();
    await page.getByRole("button", { name: "Settings" }).first().click();
    await page.getByRole("button", { name: "Agent", exact: true }).click();
    await expect(page.getByText("Episodic Memories", { exact: true })).toBeVisible();
    const wsScopeBtn = page.getByRole("button", { name: /Workspace: Playwright workspace/i });
    if (await wsScopeBtn.isVisible()) {
      await wsScopeBtn.click();
    }
  };

  // Let /api/memory hit the real Next.js + SQLite backend while avoiding
  // dev-server compilation contention on unrelated Settings background polls.
  await page.route("**/api/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/memory") {
      return route.continue();
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/app?desktopReady=1");
  await openAgentSettings();

  // First page shows 100 of 101 items with Load more button
  await expect(page.getByText("101 active items (showing 100)")).toBeVisible({ timeout: 15_000 });
  const loadMoreBtn = page.getByRole("button", { name: "Load more" });
  await expect(loadMoreBtn).toBeVisible();

  // Load second page to reach the 101st (oldest) item without wiping
  await loadMoreBtn.click();
  await expect(page.getByText("Fixture Note 001", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Load more" })).toHaveCount(0);

  // Correct item 001 inline (moves it to top as newly confirmed active entry)
  await page.getByRole("button", { name: "Correct Fixture Note 001" }).click();
  await page.getByLabel("Edit memory content").fill("Updated fixture 001 persisted across reload");
  await page.getByRole("button", { name: "Save correction" }).click();
  await expect(page.getByText("Updated fixture 001 persisted across reload")).toBeVisible();

  // Reload browser and confirm correction survived cleanly
  await page.reload();
  await openAgentSettings();
  await expect(page.getByText("Updated fixture 001 persisted across reload")).toBeVisible();
  await expect(page.getByText("101 active items (showing 100)")).toBeVisible();

  // Forget one entry and verify total active count drops to 100
  await page.getByRole("button", { name: "Forget Fixture Note 001" }).click();
  await expect(page.getByText("Updated fixture 001 persisted across reload")).toHaveCount(0);
  await expect(page.getByText("100 active items", { exact: true })).toBeVisible();
});
