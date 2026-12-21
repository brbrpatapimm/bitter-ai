import { expect, test } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

test("WF31A–WF31C: Resident worker HTTP API preserves live leased jobs on UI2 attach, keeps 45 queued jobs, and drains on Full Exit", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf31-"));

  try {
    await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "update_config", workspaceRoot: tmpBase, trayResidentEnabled: true, maxConcurrency: 2 },
    });
    const l1 = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "claim_lease", workspaceRoot: tmpBase, workerId: "e2e-w1" },
    });
    const lease = (await l1.json()).lease;

    // Enqueue 45 jobs
    for (let i = 1; i <= 45; i++) {
      await request.post(`${appOrigin}/api/workforce/worker`, {
        headers,
        data: { action: "enqueue", workspaceRoot: tmpBase, title: `Job ${i}`, effectKey: `e2e-45-${i}` },
      });
    }

    const claimed = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "claim_jobs", workspaceRoot: tmpBase, workerId: "e2e-w1", generation: lease.generation },
    });
    expect((await claimed.json()).claimed).toHaveLength(2);

    // Close to tray, then UI2 attaches -> running jobs preserved!
    const tray = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "close_to_tray", workspaceRoot: tmpBase },
    });
    expect((await tray.json()).keptAliveInTray).toBe(true);

    const ui2 = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "attach_ui", workspaceRoot: tmpBase },
    });
    expect((await ui2.json()).preservedRunningJobs).toBe(2);

    // Full exit drains running & preserves all 43 remaining queued jobs
    const ex = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "full_exit", workspaceRoot: tmpBase, workerId: "e2e-w1" },
    });
    const exJson = await ex.json();
    expect(exJson.stoppedRunningCount).toBe(2);
    expect(exJson.preservedQueuedCount).toBe(43);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
