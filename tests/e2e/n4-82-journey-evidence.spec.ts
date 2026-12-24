import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  computeQualityMetrics,
  evaluateJourneyEvidenceRecord,
  type JourneyEvidenceRecord,
} from "../../lib/testing/journey-evidence";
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

test("Card 82 E2E (Q11 connected journey): Real browser chat turn produces server-emitted timeline + usage ledger verified by independent oracle with zero client forge POSTs", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-n82-"));
  const ws = path.join(tmpBase, "ws-n82-journey");
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, "README.md"), "# N82 unified journey fixture\n", "utf8");

  const convId = crypto.randomUUID();
  let forgedTimelinePosts = 0;
  let forgedUsagePosts = 0;
  const page = await context.newPage();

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
            title: "N82 Unified Journey Turn",
            model_preset: "gemini-fixture",
            created_at: TIMESTAMP,
            updated_at: TIMESTAMP,
          },
        ],
        messages: [],
      },
    });
    expect(seedRes.ok()).toBe(true);

    await injectLocalDir(page, ws);
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.includes("/api/workforce/timeline") && route.request().method() === "POST") {
        forgedTimelinePosts += 1;
      }
      if (url.includes("/api/workforce/usage") && route.request().method() === "POST") {
        forgedUsagePosts += 1;
      }
      if (
        !url.startsWith(appOrigin) &&
        !url.startsWith(fixtureOrigin) &&
        !url.startsWith("data:") &&
        !url.startsWith("blob:")
      ) {
        return route.abort();
      }
      return route.continue();
    });

    await page.goto("/app?desktopReady=1");
    const convLoad = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${convId}`) && res.request().method() === "GET"
    );
    await page.getByText("N82 Unified Journey Turn").first().click();
    expect((await convLoad).status()).toBe(200);

    const composer = page.locator('[data-composer="true"] textarea');
    await composer.fill("Summarize this fixture workspace");
    const chatRes = page.waitForResponse(
      (res) => res.url().endsWith("/api/chat") && res.request().method() === "POST"
    );
    await composer.press("Enter");
    expect((await chatRes).status()).toBe(200);
    await expect(page.getByText("This workspace contains a local Bitter AI test fixture.")).toBeVisible({
      timeout: 30_000,
    });

    // Independent oracle verification across BOTH server-produced APIs for the same real turn
    const timelineRunsRes = await request.get(
      `${appOrigin}/api/workforce/timeline?workspaceRoot=${encodeURIComponent(ws)}`,
      { headers }
    );
    expect(timelineRunsRes.status()).toBe(200);
    const runsJson = (await timelineRunsRes.json()) as { runIds?: string[] };
    expect((runsJson.runIds ?? []).length).toBeGreaterThan(0);

    const rootRunId = runsJson.runIds![0]!;
    const timelineSnapRes = await request.get(
      `${appOrigin}/api/workforce/timeline?workspaceRoot=${encodeURIComponent(ws)}&runId=${encodeURIComponent(rootRunId)}`,
      { headers }
    );
    expect(timelineSnapRes.status()).toBe(200);
    const snapJson = (await timelineSnapRes.json()) as {
      snapshot?: { events?: Array<{ runId?: string; source?: string }> };
    };
    const serverTimelineEvents = (snapJson.snapshot?.events ?? []).filter((e) => e.source === "server_producer");
    expect(serverTimelineEvents.length).toBeGreaterThan(0);

    const usageRes = await request.get(
      `${appOrigin}/api/workforce/usage?workspaceRoot=${encodeURIComponent(ws)}`,
      { headers }
    );
    expect(usageRes.status()).toBe(200);
    const usageJson = (await usageRes.json()) as {
      summary?: {
        totalLogicalRequests?: number;
        totalsByCurrencyMicro?: Record<string, number>;
        rows?: Array<{ requestId: string; modelActual: string; costMicro: number | null; costStatus: string }>;
      };
    };
    const logicalRequests = usageJson.summary?.totalLogicalRequests ?? 0;
    const usdMicro = usageJson.summary?.totalsByCurrencyMicro?.USD ?? 0;
    expect(logicalRequests).toBeGreaterThanOrEqual(1);
    expect(usdMicro).toBe(285);
    expect(
      (usageJson.summary?.rows ?? []).some((r) => r.requestId.startsWith("parentreq_") && r.costStatus === "exact")
    ).toBe(true);

    // Zero client forge POSTs occurred
    expect(forgedTimelinePosts).toBe(0);
    expect(forgedUsagePosts).toBe(0);

    // Emit and audit connected Q11 evidence record using our Card 82 evaluator
    const artifactFile = path.join(tmpBase, "q11-evidence.json");
    fs.writeFileSync(
      artifactFile,
      JSON.stringify({ rootRunId, timelineCount: serverTimelineEvents.length, usage: usageJson.summary }, null, 2),
      "utf8"
    );

    const currentSha = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
    const record: JourneyEvidenceRecord = {
      id: "Q11",
      journeyId: `e2e-q11-${convId}`,
      rootRunId,
      childRunIds: [],
      sha: currentSha,
      environment: "browser-fixture",
      attempt: 1,
      expected: "Real browser chat turn produces server timeline and usage ledger with zero client POSTs",
      observed: `timeline=${serverTimelineEvents.length}, requests=${logicalRequests}, usdMicro=${usdMicro}`,
      oracle: {
        checked: true,
        passed: serverTimelineEvents.length > 0 && logicalRequests >= 1 && usdMicro === 285,
        summary: "Verified server_producer timeline and exact SQLite usage ledger via independent GET routes",
        source: "api_dom",
      },
      assertions: { executed: 6, passed: 6, failed: 0, skipped: 0 },
      exitCode: 0,
      claimedStatus: "PASS",
      status: "PASS",
      evidenceTier: "partial",
      scopeOk: true,
      writerIncidents: 0,
      artifacts: [artifactFile],
      limitations: [
        "Covers single browser turn -> server timeline + usage ledger; does not chain transfer, fallback, reconnect, correction, and export in one connected journey.",
      ],
    };

    const audit = evaluateJourneyEvidenceRecord(record, { expectedSha: currentSha, checkArtifactsOnDisk: true });
    expect(audit.valid).toBe(true);
    expect(audit.falseClaimDetected).toBe(false);

    const metrics = computeQualityMetrics([record]);
    expect(metrics.partialCount).toBe(1);
    expect(metrics.partialPassRate).toBe(1);
    expect(metrics.connectedCount).toBe(0);
    expect(metrics.verifiedCompletionRate).toBeNull();
    expect(metrics.observedFalseClaimRate).toBeNull();
  } finally {
    await page.close().catch(() => undefined);
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
