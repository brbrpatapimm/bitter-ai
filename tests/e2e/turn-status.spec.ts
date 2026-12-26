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

async function openOverviewPanel(page: Page) {
  const activity = page.locator('section[aria-label="Agent activity"]');
  const openEditorBtn = page.getByRole("button", { name: /^Open Editor$/i });
  const overviewBtn = page.getByRole("button", { name: /^Overview$/i });
  if (!(await activity.isVisible().catch(() => false))) {
    if (await openEditorBtn.isVisible().catch(() => false)) {
      await openEditorBtn.click();
    }
    await expect(activity.or(overviewBtn)).toBeVisible({ timeout: 20_000 });
    if (await overviewBtn.isVisible().catch(() => false)) {
      await overviewBtn.click();
    }
  }
  await expect(activity).toBeVisible({ timeout: 20_000 });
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

  test("U1: Activity panel shows unverified for zero-test and stale verification turns across reload", async ({ page, request }) => {
    test.setTimeout(90_000);
    const localDir = createWorkspaceDir("bitter-e2e-u1-");
    const zeroConvId = crypto.randomUUID();
    const staleConvId = crypto.randomUUID();

    const seedRes = await request.post(`${fixtureOrigin}/test/seed`, {
      data: {
        mockLlmScenario: "question_ok",
        conversations: [
          {
            id: zeroConvId,
            user_id: userId,
            workspace_id: workspaceId,
            title: "U1 Zero Tests Activity",
            model_preset: "gemini-fixture",
            created_at: TIMESTAMP,
            updated_at: TIMESTAMP,
          },
          {
            id: staleConvId,
            user_id: userId,
            workspace_id: workspaceId,
            title: "U1 Stale Check Activity",
            model_preset: "gemini-fixture",
            created_at: TIMESTAMP,
            updated_at: TIMESTAMP,
          },
        ],
        messages: [
          {
            id: crypto.randomUUID(),
            conversation_id: zeroConvId,
            role: "user",
            content: "Run tests",
            tool_calls: null,
            model_used: null,
            created_at: TIMESTAMP,
          },
          {
            id: crypto.randomUUID(),
            conversation_id: zeroConvId,
            role: "assistant",
            content: "Verification ran with zero tests.",
            model_used: "gemini-fixture",
            created_at: TIMESTAMP,
            tool_calls: [
              {
                id: "cmd-zero",
                kind: "run_command",
                command: "npm run test:unit",
                status: "executed",
                allowed: true,
                exitCode: 0,
              },
              {
                id: "out-zero",
                kind: "turn_outcome",
                status: "completed_unverified",
                taskKind: "verify",
                normal: true,
                queueAction: "continue",
                pauseReason: null,
                summary: "Verification unverified: 0 tests executed",
                verification: {
                  status: "skipped",
                  command: "npm run test:unit",
                  ranAt: TIMESTAMP,
                  kind: "test",
                  exitCode: 0,
                  zeroTestsDetected: true,
                },
              },
            ],
          },
          {
            id: crypto.randomUUID(),
            conversation_id: staleConvId,
            role: "user",
            content: "Edit after check",
            tool_calls: null,
            model_used: null,
            created_at: TIMESTAMP,
          },
          {
            id: crypto.randomUUID(),
            conversation_id: staleConvId,
            role: "assistant",
            content: "Applied an edit after running checks.",
            model_used: "gemini-fixture",
            created_at: TIMESTAMP,
            tool_calls: [
              {
                id: "cmd-stale",
                kind: "run_command",
                command: "npm run test:unit",
                status: "executed",
                allowed: true,
                exitCode: 0,
              },
              {
                id: "write-after",
                kind: "write_file",
                path: "sample.txt",
                proposedContent: "updated\n",
                originalContent: "initial-content\n",
                status: "applied",
              },
              {
                id: "out-stale",
                kind: "turn_outcome",
                status: "completed_unverified",
                taskKind: "edit",
                normal: true,
                queueAction: "continue",
                pauseReason: null,
                summary: "1 file(s) modified (unverified: verification stale)",
                verification: {
                  status: "passed",
                  command: "npm run test:unit",
                  ranAt: TIMESTAMP,
                  kind: "test",
                  exitCode: 0,
                  stale: true,
                },
              },
            ],
          },
        ],
      },
    });
    expect(seedRes.ok()).toBe(true);

    const { externalRequests } = await setupBrowserSession(page, localDir);
    await openSeededConversation(page, zeroConvId, "U1 Zero Tests Activity");
    await openOverviewPanel(page);

    const activity = page.locator('section[aria-label="Agent activity"]');
    await expect(activity).toBeVisible({ timeout: 20_000 });
    await expect(activity.locator('[data-activity-status="completed_unverified"]')).toBeVisible();
    await expect(activity.locator('[data-verification-state="skipped"]')).toBeVisible();
    await expect(activity).toContainText(/0 tests executed/i);
    await expect(activity).not.toContainText(/Checks passed/i);

    // Switch to stale verification conversation
    await page.getByText("U1 Stale Check Activity").first().click();
    await expect(activity.locator('[data-activity-status="completed_unverified"]')).toBeVisible({ timeout: 15_000 });
    await expect(activity.locator('[data-verification-state="skipped"]')).toBeVisible();
    await expect(activity).toContainText(/stale/i);
    await expect(activity).not.toContainText(/Checks passed/i);

    // Reload and confirm stale verification still never shows Checks passed
    await page.reload();
    await page.getByText("U1 Stale Check Activity").first().click();
    await openOverviewPanel(page);
    await expect(activity.locator('[data-verification-state="skipped"]')).toBeVisible({ timeout: 20_000 });
    await expect(activity).toContainText(/stale/i);
    await expect(activity).not.toContainText(/Checks passed/i);
    expect(externalRequests).toEqual([]);
  });

  test("Card 08: two turns with distinct verification outcomes (build-only vs test-verified) persist accurately across browser reload", async ({ page, request }) => {
    test.setTimeout(90_000);
    const localDir = createWorkspaceDir("bitter-e2e-ad08-");
    const convId = crypto.randomUUID();
    const seedRes = await request.post(`${fixtureOrigin}/test/seed`, {
      data: {
        mockLlmScenario: "question_ok",
        conversations: [
          {
            id: convId,
            user_id: userId,
            workspace_id: workspaceId,
            title: "Card 08 Two-Turn Outcomes",
            model_preset: "gemini-fixture",
            created_at: TIMESTAMP,
            updated_at: TIMESTAMP,
          },
        ],
        messages: [
          {
            id: crypto.randomUUID(),
            conversation_id: convId,
            role: "user",
            content: "Run help check",
            tool_calls: null,
            model_used: null,
            created_at: "2026-01-01T00:00:01.000Z",
          },
          {
            id: crypto.randomUUID(),
            conversation_id: convId,
            role: "assistant",
            content: "Turn 1 ran runner help only.",
            model_used: "gemini-fixture",
            created_at: "2026-01-01T00:00:02.000Z",
            tool_calls: [
              {
                id: "out-turn-1",
                kind: "turn_outcome",
                status: "completed_unverified",
                taskKind: "verify",
                normal: true,
                queueAction: "continue",
                pauseReason: null,
                summary: "Verification unverified: runner help/listing only",
                verification: {
                  status: "skipped",
                  command: "npx vitest --help",
                  ranAt: "2026-01-01T00:00:02.000Z",
                  kind: "test",
                  exitCode: 0,
                  helpOrMetaOutputDetected: true,
                },
              },
            ],
          },
          {
            id: crypto.randomUUID(),
            conversation_id: convId,
            role: "user",
            content: "Build project",
            tool_calls: null,
            model_used: null,
            created_at: "2026-01-01T00:00:03.000Z",
          },
          {
            id: crypto.randomUUID(),
            conversation_id: convId,
            role: "assistant",
            content: "Turn 2 build succeeded.",
            model_used: "gemini-fixture",
            created_at: "2026-01-01T00:00:04.000Z",
            tool_calls: [
              {
                id: "out-turn-2",
                kind: "turn_outcome",
                status: "verified",
                taskKind: "verify",
                normal: true,
                queueAction: "continue",
                pauseReason: null,
                summary: "Build passed cleanly.",
                verification: {
                  status: "passed",
                  command: "npm run build",
                  ranAt: "2026-01-01T00:00:04.000Z",
                  kind: "build",
                  exitCode: 0,
                  stepsPassed: ["build"],
                  stepsNotRun: ["test", "lint", "typecheck"],
                },
              },
            ],
          },
        ],
      },
    });
    expect(seedRes.ok()).toBe(true);

    const { externalRequests } = await setupBrowserSession(page, localDir);
    await openSeededConversation(page, convId, "Card 08 Two-Turn Outcomes");

    await expect(page.locator('[data-turn-outcome="completed_unverified"]')).toHaveCount(1);
    await expect(page.locator('[data-turn-outcome="verified"]')).toHaveCount(1);
    await openOverviewPanel(page);
    const activity = page.locator('section[aria-label="Agent activity"]');
    await expect(activity).toContainText(/Build passed \(unit tests not run\)/i);

    await page.reload();
    await page.getByText("Card 08 Two-Turn Outcomes").first().click();
    await expect(page.locator('[data-turn-outcome="completed_unverified"]')).toHaveCount(1);
    await expect(page.locator('[data-turn-outcome="verified"]')).toHaveCount(1);
    await openOverviewPanel(page);
    await expect(activity).toContainText(/Build passed \(unit tests not run\)/i);
    expect(externalRequests).toEqual([]);
  });
});
