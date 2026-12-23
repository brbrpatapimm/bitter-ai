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

test("FK57 E2E: Native resident tray guard, duplicate-instance block, crash recovery & Full Exit via worker API", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-fk57-"));
  const instanceId = `fk57-inst-${Date.now()}`;

  try {
    // 1. Primary instance acquires lock; second instance is blocked from creating duplicate worker
    const lock1 = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "acquire_instance", workspaceRoot: tmpBase, instanceId },
    });
    expect((await lock1.json()).acquired).toBe(true);

    const lock2 = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "acquire_instance", workspaceRoot: tmpBase, instanceId: `${instanceId}-dup` },
    });
    const lock2Json = await lock2.json();
    expect(lock2Json.acquired).toBe(false);
    expect(lock2Json.action).toBe("focus_existing_visible_window");

    // 2. Enable resident mode; unverified tray refuses hide; verified tray hides and restores cleanly
    await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "update_config", workspaceRoot: tmpBase, trayResidentEnabled: true, trayAvailable: true, maxConcurrency: 1 },
    });
    const leaseRes = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "claim_lease", workspaceRoot: tmpBase, workerId: "fk57-w1" },
    });
    const lease = (await leaseRes.json()).lease;

    const jobRes = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "enqueue", workspaceRoot: tmpBase, title: "FK57 crashable job", effectKey: "fk57-e2e-eff" },
    });
    const job = (await jobRes.json()).job;

    await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "claim_jobs", workspaceRoot: tmpBase, workerId: "fk57-w1", generation: lease.generation },
    });
    await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "record_effect_intent", workspaceRoot: tmpBase, jobId: job.jobId, workerId: "fk57-w1", generation: lease.generation },
    });

    const unverifiedClose = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "native_close", workspaceRoot: tmpBase, restorePathVerified: false },
    });
    expect((await unverifiedClose.json()).action).toBe("keep_window_visible");

    const verifiedClose = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "native_close", workspaceRoot: tmpBase, restorePathVerified: true },
    });
    expect((await verifiedClose.json()).action).toBe("hide_to_tray");

    const restored = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "native_restore", workspaceRoot: tmpBase },
    });
    expect((await restored.json()).preservedRunningJobs).toBe(1);

    // 3. Reconcile ambiguous post-effect pre-ack state -> enters recovery with explicit item
    const resumeRes = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: {
        action: "native_resume_check",
        workspaceRoot: tmpBase,
        receiptStates: { "fk57-e2e-eff": "ambiguous" },
      },
    });
    const resumeJson = await resumeRes.json();
    expect(resumeJson.phase).toBe("recovery");
    expect(resumeJson.allowedToDispatch).toBe(false);
    expect(resumeJson.recoveryItems).toHaveLength(1);

    // 4. Full Exit releases lease and lock cleanly
    const exitRes = await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "native_full_exit", workspaceRoot: tmpBase, instanceId, workerId: "fk57-w1" },
    });
    const exitJson = await exitRes.json();
    expect(exitJson.phase).toBe("stopped");
    expect(exitJson.lockReleased).toBe(true);
  } finally {
    await request.post(`${appOrigin}/api/workforce/worker`, {
      headers,
      data: { action: "release_instance", workspaceRoot: tmpBase, instanceId },
    });
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
