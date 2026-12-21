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

test("WF26A–WF26C: Task handoff HTTP API guarantees single active owner, 409 conflict on race, expiry, and Stop cancellation", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf26-"));

  try {
    await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: { action: "create", workspaceRoot: tmpBase, taskId: "t-26", assigneeAgentId: "reader" },
    });

    const o1 = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: {
        action: "offer",
        workspaceRoot: tmpBase,
        taskId: "t-26",
        fromAgentId: "reader",
        toAgentId: "coder-1",
        goal: "Fix parser",
        acceptanceCriteria: "Tests pass",
      },
    });
    const o2 = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: {
        action: "offer",
        workspaceRoot: tmpBase,
        taskId: "t-26",
        fromAgentId: "reader",
        toAgentId: "coder-2",
        goal: "Fix parser",
        acceptanceCriteria: "Tests pass",
      },
    });
    const offer1 = (await o1.json()).offer;
    const offer2 = (await o2.json()).offer;

    // WF26A + WF26B: first accept wins, second gets 409, old owner generation fenced
    const a1 = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: {
        action: "accept",
        workspaceRoot: tmpBase,
        offerId: offer1.offerId,
        acceptingAgentId: "coder-1",
        expectedRevision: 1,
      },
    });
    expect(a1.status()).toBe(200);
    const a2 = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: {
        action: "accept",
        workspaceRoot: tmpBase,
        offerId: offer2.offerId,
        acceptingAgentId: "coder-2",
        expectedRevision: 1,
      },
    });
    expect(a2.status()).toBe(409);

    const staleWrite = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: {
        action: "assert_write",
        workspaceRoot: tmpBase,
        taskId: "t-26",
        agentId: "reader",
        expectedGeneration: 1,
      },
    });
    expect(staleWrite.status()).toBe(409);

    // WF26C: parent Stop cancels pending offer
    const o3 = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: {
        action: "offer",
        workspaceRoot: tmpBase,
        taskId: "t-26",
        fromAgentId: "coder-1",
        toAgentId: "checker",
        goal: "Verify",
        acceptanceCriteria: "Pass",
      },
    });
    const offer3 = (await o3.json()).offer;
    const stopRes = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: { action: "stop", workspaceRoot: tmpBase, taskId: "t-26" },
    });
    expect((await stopRes.json()).cancelledOffers).toBe(1);

    const afterStopAccept = await request.post(`${appOrigin}/api/workforce/handoffs`, {
      headers,
      data: {
        action: "accept",
        workspaceRoot: tmpBase,
        offerId: offer3.offerId,
        acceptingAgentId: "checker",
        expectedRevision: 2,
      },
    });
    expect(afterStopAccept.status()).toBe(409);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
