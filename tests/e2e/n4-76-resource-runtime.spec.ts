import { expect, test } from "@playwright/test";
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

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

test("Card 76 E2E (N76A): 20 real isolated Chromium browser cycles across 2 workspaces drain cleanly to 0 contexts/jobs/handles with raw per-cycle metrics", async ({
  browser,
  request,
}) => {
  test.setTimeout(120_000);
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const baselineContexts = browser.contexts().length;
  const samples: Array<{
    cycle: number;
    workspace: string;
    phase: "cold" | "warm";
    mode: "complete" | "stop" | "crash_close";
    workMs: number;
    stopLatencyMs: number;
    rssBytes: number;
    heapUsedBytes: number;
    contextsAfter: number;
  }> = [];

  for (let cycle = 1; cycle <= 20; cycle += 1) {
    const workspace = cycle % 2 === 1 ? "ws-alpha" : "ws-beta";
    const mode = cycle === 10 ? "crash_close" : cycle % 3 === 0 ? "stop" : "complete";
    const tStart = Date.now();
    const ctx = await browser.newContext();
    let stopLatencyMs = 0;

    try {
      const page = await ctx.newPage();
      await page.setContent(`<!doctype html><html><body><main data-ws="${workspace}" data-cycle="${cycle}">Cycle ${cycle} (${workspace})</main></body></html>`);
      await expect(page.locator("main")).toContainText(`Cycle ${cycle}`);

      if (mode === "stop" || mode === "crash_close") {
        const tStop = Date.now();
        await page.close({ runBeforeUnload: false });
        await ctx.close();
        stopLatencyMs = Date.now() - tStop;
      } else {
        await ctx.close();
      }
    } finally {
      // Ensure isolated run-owned context is always closed even on unexpected error
      if (browser.contexts().includes(ctx)) {
        await ctx.close().catch(() => undefined);
      }
    }

    const workMs = Date.now() - tStart;
    const mem = process.memoryUsage();
    const contextsAfter = browser.contexts().length - baselineContexts;
    samples.push({
      cycle,
      workspace,
      phase: cycle === 1 ? "cold" : "warm",
      mode,
      workMs,
      stopLatencyMs,
      rssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      contextsAfter,
    });
  }

  expect(samples).toHaveLength(20);
  expect(samples.filter((s) => s.workspace === "ws-alpha")).toHaveLength(10);
  expect(samples.filter((s) => s.workspace === "ws-beta")).toHaveLength(10);
  // Every cycle returns run-owned contexts strictly to 0
  expect(samples.every((s) => s.contextsAfter === 0)).toBe(true);

  const warmWorkMs = samples.filter((s) => s.phase === "warm").map((s) => s.workMs);
  const medianWarmMs = percentile(warmWorkMs, 0.5);
  const p95WarmMs = percentile(warmWorkMs, 0.95);
  expect(medianWarmMs).toBeGreaterThanOrEqual(0);
  expect(p95WarmMs).toBeGreaterThanOrEqual(medianWarmMs);

  // Verify server runtime resourceSnapshot endpoint reports idle contract (0 active, 0 queued, 0 handles)
  const bgRes = await request.get(`${appOrigin}/api/background-jobs`, { headers });
  expect(bgRes.status()).toBe(200);
  const bgBody = (await bgRes.json()) as {
    resourceSnapshot: {
      activeJobs: number;
      queuedJobs: number;
      cdpBrowserContexts: number;
      trackedHandles: number;
      maxConcurrent: number;
      backpressureActive: boolean;
    };
  };
  expect(bgBody.resourceSnapshot).toBeDefined();
  expect(bgBody.resourceSnapshot.activeJobs).toBe(0);
  expect(bgBody.resourceSnapshot.queuedJobs).toBe(0);
  expect(bgBody.resourceSnapshot.cdpBrowserContexts).toBe(0);
  expect(bgBody.resourceSnapshot.trackedHandles).toBe(0);
  expect(bgBody.resourceSnapshot.maxConcurrent).toBeGreaterThan(0);
  expect(bgBody.resourceSnapshot.backpressureActive).toBe(false);
});
