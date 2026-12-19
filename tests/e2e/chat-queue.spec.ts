import { expect, test } from "@playwright/test";
import { appOrigin, conversationId, fixtureOrigin } from "./fixtures/settings.mjs";

test("dispatches a queued prompt only after the current stream completes", async ({ page, request }) => {
  const reset = await request.post(`${fixtureOrigin}/chat/reset`);
  expect(reset.ok()).toBe(true);
  const session = Buffer.from(JSON.stringify({
    access_token: "bitter-playwright-access-token",
    refresh_token: "bitter-playwright-refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");
  await page.context().addCookies([{
    name: "sb-127-auth-token",
    value: `base64-${session}`,
    url: appOrigin,
  }]);
  await page.route("**/api/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/chat") {
      return route.fulfill({ status: 307, headers: { location: `${fixtureOrigin}/chat` } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/app?desktopReady=1");
  await page.getByRole("button", { name: "New conversation in Playwright workspace" }).click();
  const composer = page.getByPlaceholder("Ask anything...");
  await composer.fill("Start the first turn");
  await composer.press("Enter");

  await expect(page.getByText("First response is streaming.", { exact: true })).toBeVisible();
  const queueComposer = page.getByPlaceholder("Queue message...");
  await queueComposer.fill("Follow up on the first response");
  await queueComposer.press("Enter");

  const queue = page.locator("[data-prompt-queue]");
  await expect(queue.getByText("1 queued", { exact: true })).toBeVisible();
  await expect(queue.getByText("Follow up on the first response", { exact: true })).toBeVisible();
  const beforeDone = await request.get(`${fixtureOrigin}/chat`);
  expect(await beforeDone.json()).toEqual([
    expect.objectContaining({ message: "Start the first turn", fromQueue: false }),
  ]);

  const finish = await request.post(`${fixtureOrigin}/chat/finish`);
  expect(finish.ok()).toBe(true);

  await expect(page.getByText("First response is streaming. Now it is complete.", { exact: true })).toBeVisible();
  await expect(page.getByText("Queued response completed.", { exact: true })).toBeVisible();
  await expect(queue).toHaveCount(0);
  const afterDone = await request.get(`${fixtureOrigin}/chat`);
  expect(await afterDone.json()).toEqual([
    expect.objectContaining({ message: "Start the first turn", fromQueue: false }),
    {
      message: "Follow up on the first response",
      conversationId,
      fromQueue: true,
      queueItemId: expect.stringMatching(/^pq_/),
      firstStreamOpen: false,
    },
  ]);
});
