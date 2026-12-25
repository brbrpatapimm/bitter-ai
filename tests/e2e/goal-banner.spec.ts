import { expect, test } from "@playwright/test";
import { appOrigin, conversationId, fixtureOrigin, userId, workspaceId } from "./fixtures/settings.mjs";

const TIMESTAMP = "2026-12-26T00:00:00.000Z";

test("renders sidebar goal badge, live GoalStatusBanner, limit picker, cancel, and dismiss", async ({ page, request }) => {
  const reset = await request.post(`${fixtureOrigin}/test/reset`);
  expect(reset.ok()).toBe(true);
  const seed = await request.post(`${fixtureOrigin}/test/seed`, {
    data: {
      conversations: [{
        id: conversationId,
        user_id: userId,
        workspace_id: workspaceId,
        title: "Goal Banner E2E",
        model_preset: "balanced",
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      }],
      messages: [{
        id: "u-goal-1",
        conversation_id: conversationId,
        role: "user",
        content: "/goal Ship full autonomous goal verification",
        tool_calls: null,
        model_used: null,
        created_at: TIMESTAMP,
      }],
    },
  });
  expect(seed.ok()).toBe(true);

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
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        if (cmd === "get_default_local_dir") return "C:\\playwright-workspace";
        if (cmd === "window_is_maximized" || cmd === "plugin:window|is_maximized") return false;
        return null;
      },
    };
  });

  let currentGoal: Record<string, unknown> | null = {
    schemaVersion: 1,
    goalId: "goal_e2e_1",
    conversationId,
    objective: "Ship full autonomous goal verification",
    status: "paused",
    round: 2,
    maxRounds: 12,
    stepsPerRound: 24,
    roundWallClockMs: 1_200_000,
    autoContinue: true,
    totalSteps: 10,
    totalToolCalls: 8,
    totalRoundsCompleted: 1,
    startedAt: TIMESTAMP,
    updatedAt: TIMESTAMP,
    finishedAt: null,
    lastProgressSummary: "Round 1 completed.",
    lastVerificationStatus: "pending",
    lastCheckpointId: "cp_e2e_1",
    lastContinuationReason: "Paused for review.",
    lastOutcomeSignature: "",
    stallCount: 0,
    consecutiveLoopBreakers: 0,
    history: [],
    touchedFiles: [],
    limitations: [],
  };
  const postedActions: Array<Record<string, unknown>> = [];

  await page.route("**/api/goals*", async (route) => {
    const reqUrl = new URL(route.request().url());
    if (route.request().method() === "GET") {
      if (reqUrl.searchParams.get("conversationId")) {
        return route.fulfill({ json: { ok: true, goal: currentGoal } });
      }
      return route.fulfill({ json: { ok: true, goals: currentGoal ? [currentGoal] : [] } });
    }
    const body = route.request().postDataJSON() as Record<string, unknown>;
    postedActions.push(body);
    if (body.action === "update" && currentGoal) {
      currentGoal = { ...currentGoal, maxRounds: body.maxRounds as number | null };
      return route.fulfill({ json: { ok: true, goal: currentGoal } });
    }
    if (body.action === "cancel" && currentGoal) {
      currentGoal = { ...currentGoal, status: "cancelled" };
      return route.fulfill({ json: { ok: true, goal: currentGoal } });
    }
    if (body.action === "clear") {
      currentGoal = null;
      return route.fulfill({ json: { ok: true, goal: null } });
    }
    return route.fulfill({ json: { ok: true, goal: currentGoal } });
  });

  await page.goto("/app?desktopReady=1");
  await expect(page.locator('[data-sidebar-goal-status="paused"]')).toBeVisible({ timeout: 20_000 });

  await page.getByText("Goal Banner E2E").first().click();

  const banner = page.locator('[data-goal-status-banner="paused"]');
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await expect(banner.getByText("Paused")).toBeVisible();
  await expect(banner.getByText("Round 2/12")).toBeVisible();
  await expect(banner.getByText(/10 steps · 8 tools/)).toBeVisible();

  await banner.getByRole("button", { name: /Round 2\/12/ }).click();
  await page.getByRole("menuitem", { name: "Unlimited (∞)" }).click();
  await expect(banner.getByText("Round 2/∞")).toBeVisible();

  await banner.getByRole("button", { name: "Cancel" }).click();
  const cancelledBanner = page.locator('[data-goal-status-banner="cancelled"]');
  await expect(cancelledBanner).toBeVisible();

  await cancelledBanner.getByRole("button", { name: "Dismiss goal status" }).click();
  await expect(page.locator("[data-goal-status-banner]")).toHaveCount(0);

  expect(postedActions).toEqual([
    expect.objectContaining({ action: "update", conversationId, maxRounds: null }),
    expect.objectContaining({ action: "cancel", conversationId }),
    expect.objectContaining({ action: "clear", conversationId }),
  ]);
});
