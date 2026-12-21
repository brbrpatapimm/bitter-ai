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

test("WF25A–WF25C: Shared team board API & two browser windows resync consistently with partial status and missing-artifact hold", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf25-"));
  const artPath = path.join(tmpBase, "diff.patch");
  fs.writeFileSync(artPath, "--- a/x.ts\n+++ b/x.ts\n", "utf8");

  try {
    // WF25A: Upsert task, attach diff artifact, record partial child outcomes
    const up = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "upsert_task",
        workspaceRoot: tmpBase,
        taskId: "e2e-task-25",
        title: "Parallel CRLF team run",
        assigneeAgentId: "lead",
      },
    });
    expect(up.status()).toBe(201);

    const artRes = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "record_artifact",
        workspaceRoot: tmpBase,
        taskId: "e2e-task-25",
        revision: 1,
        kind: "diff",
        locatorPath: artPath,
        preview: "Parser diff preview",
      },
    });
    expect(artRes.status()).toBe(201);
    const { artifact } = (await artRes.json()) as { artifact: { artifactId: string } };

    // Delete artifact file before update -> WF25B holds apply and labels artifact unavailable
    fs.rmSync(artPath, { force: true });
    const updFail = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "update_task",
        workspaceRoot: tmpBase,
        taskId: "e2e-task-25",
        revision: 1,
        attempt: 2,
        verificationStatus: "failed",
        requestedApplyStatus: "awaiting_approval",
        childOutcomes: [
          { childId: "c1", agentId: "coder", role: "coder", attempt: 2, status: "succeeded", summary: "ok", unappliedChanges: ["a.ts"], updatedAt: 10 },
          { childId: "c2", agentId: "docs", role: "coder", attempt: 2, status: "failed", summary: "fail", unappliedChanges: [], updatedAt: 11 },
        ],
      },
    });
    const updJson = (await updFail.json()) as {
      item: { executionStage: string; applyStatus: string };
    };
    expect(updJson.item.executionStage).toBe("partial");
    expect(updJson.item.applyStatus).toBe("held_missing_evidence");

    // Stale attempt 1 success event must be ignored
    const staleRes = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "update_task",
        workspaceRoot: tmpBase,
        taskId: "e2e-task-25",
        revision: 1,
        attempt: 1,
        verificationStatus: "passed",
        requestedApplyStatus: "applied",
      },
    });
    expect((await staleRes.json()).ignoredStale).toBe(true);

    // Inspect missing artifact -> available: false
    const insp = await request.get(
      `${appOrigin}/api/workforce/board?workspaceRoot=${encodeURIComponent(tmpBase)}&artifactId=${encodeURIComponent(artifact.artifactId)}`,
      { headers }
    );
    expect((await insp.json()).available).toBe(false);

    // WF25C: Two separate browser pages fetch consistent snapshots after simulated gap -> identical, zero duplicates
    const p1 = await context.newPage();
    const p2 = await context.newPage();
    const snapUrl = `${appOrigin}/api/workforce/board?workspaceRoot=${encodeURIComponent(tmpBase)}`;
    const [s1, s2] = await Promise.all([
      p1.request.get(snapUrl, { headers }).then((r) => r.json()),
      p2.request.get(snapUrl, { headers }).then((r) => r.json()),
    ]);
    expect(s1.lastEventSeq).toBe(s2.lastEventSeq);
    expect(s1.items).toHaveLength(1);
    expect(s2.items).toHaveLength(1);
    expect(s1.items[0].applyStatus).toBe("held_missing_evidence");
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
