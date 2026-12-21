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

test("WF30A–WF30C: Proactive inbox HTTP API dedupes 5 CI failures, respects opt-out/awaiting-approval, and rejects stale Run", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf30-"));

  try {
    // WF30A: 5 identical CI failures -> 1 card
    let suggId = "";
    for (let i = 0; i < 5; i++) {
      const r = await request.post(`${appOrigin}/api/workforce/inbox`, {
        headers,
        data: {
          action: "ingest_signal",
          workspaceRoot: tmpBase,
          signal: {
            signalKind: "ci_failed_active_sha",
            targetRef: "ci/unit",
            activeSha: "sha-30",
            evidenceSummary: "Unit fail",
            impactSummary: "Blocks merge",
            proposedAction: "Investigate",
            requiredPermission: "read",
          },
        },
      });
      const j = await r.json();
      if (i === 0) suggId = j.suggestion.suggestionId;
    }

    const list1 = await request.get(
      `${appOrigin}/api/workforce/inbox?workspaceRoot=${encodeURIComponent(tmpBase)}`,
      { headers }
    );
    const list1Json = await list1.json();
    expect(list1Json.suggestions).toHaveLength(1);
    expect(list1Json.suggestions[0].occurrenceCount).toBe(5);

    // WF30B: awaiting_approval not mislabeled stalled
    const awaitRes = await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: {
        action: "ingest_signal",
        workspaceRoot: tmpBase,
        signal: {
          signalKind: "heartbeat_stalled",
          targetRef: "j-wait",
          activeSha: "sha-30",
          evidenceSummary: "Waiting",
          impactSummary: "None",
          proposedAction: "Inspect",
          requiredPermission: "read",
          jobStatus: "awaiting_approval",
        },
      },
    });
    expect((await awaitRes.json()).suppressed).toBe(true);

    // WF30C: snooze -> close stale -> old tab Run returns 409
    await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: { action: "snooze", workspaceRoot: tmpBase, suggestionId: suggId },
    });
    await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: { action: "close_stale", workspaceRoot: tmpBase, targetRef: "ci/unit" },
    });
    const staleRun = await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: { action: "run", workspaceRoot: tmpBase, suggestionId: suggId },
    });
    expect(staleRun.status()).toBe(409);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
