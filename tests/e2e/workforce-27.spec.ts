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

test("WF27A–WF27C: Teach workflow API enforces redaction, pause drop, step reordering, and workspace-switch stop", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf27-"));
  const wsA = path.join(tmpBase, "a");
  const wsB = path.join(tmpBase, "b");
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });

  try {
    await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: {
        action: "start",
        workspaceRoot: wsA,
        extraSecrets: ["TEST_PRIVATE_E_DO_NOT_STORE_784"],
      },
    });
    const e1 = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: {
        action: "record_event",
        workspaceRoot: wsA,
        tool: "git_status",
        title: "Git status TEST_PRIVATE_E_DO_NOT_STORE_784",
        args: { branch: "main" },
      },
    });
    const step1 = (await e1.json()).step;

    // Pause drops events
    await request.post(`${appOrigin}/api/workforce/teach`, { headers, data: { action: "pause" } });
    const pausedEv = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "record_event", workspaceRoot: wsA, tool: "run_verification", title: "PAUSED_STEP" },
    });
    expect((await pausedEv.json()).recorded).toBe(false);

    await request.post(`${appOrigin}/api/workforce/teach`, { headers, data: { action: "resume" } });
    const e2 = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "record_event", workspaceRoot: wsA, tool: "review_diff", title: "Review diff", args: { prNumber: "17" } },
    });
    const step2 = (await e2.json()).step;

    // Finish with reordered steps -> redacted, parameterized draft saved
    const fin = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: {
        action: "finish",
        workspaceRoot: wsA,
        title: "E2E Teach Flow",
        orderedStepIds: [step2.stepId, step1.stepId],
      },
    });
    expect(fin.status()).toBe(201);
    const finText = await fin.text();
    expect(finText).not.toContain("TEST_PRIVATE_E_DO_NOT_STORE_784");
    expect(finText).not.toContain("PAUSED_STEP");
    const finJson = JSON.parse(finText) as { draft: { steps: Array<{ tool: string }> } };
    expect(finJson.draft.steps.map((s) => s.tool)).toEqual(["review_diff", "git_status"]);

    // Workspace switch stops active recording
    await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "start", workspaceRoot: wsA },
    });
    const sw = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "switch_workspace", workspaceRoot: wsB },
    });
    expect((await sw.json()).stoppedBySwitch).toBe(true);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
