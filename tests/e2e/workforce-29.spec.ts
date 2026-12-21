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

test("WF29A–WF29C: Event routines HTTP API dedupes deliveries, invalidates old head SHA, and keeps GET read-only", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf29-"));

  try {
    const cr = await request.post(`${appOrigin}/api/workforce/routines`, {
      headers,
      data: {
        action: "create",
        workspaceRoot: tmpBase,
        name: "PR 17 Watcher",
        repoFilter: "fixture-org/parser",
        baseBranchFilter: "main",
        eventTypes: ["pr.opened", "pr.synchronize"],
      },
    });
    expect(cr.status()).toBe(201);
    const { routine } = (await cr.json()) as { routine: { routineId: string } };

    // WF29A: two deliveries same head -> 1 run; new head -> invalidates old head
    const d1 = await request.post(`${appOrigin}/api/workforce/routines`, {
      headers,
      data: {
        action: "ingest_event",
        workspaceRoot: tmpBase,
        routineId: routine.routineId,
        event: {
          source: "github_readonly",
          deliveryId: "e2e-d1",
          occurredAtMs: 1000,
          eventType: "pr.opened",
          repo: "fixture-org/parser",
          baseBranch: "main",
          prNumber: 17,
          headSha: "sha-old",
        },
      },
    });
    expect((await d1.json()).created).toBe(true);

    const d2 = await request.post(`${appOrigin}/api/workforce/routines`, {
      headers,
      data: {
        action: "ingest_event",
        workspaceRoot: tmpBase,
        routineId: routine.routineId,
        event: {
          source: "github_readonly",
          deliveryId: "e2e-d2",
          occurredAtMs: 1001,
          eventType: "pr.opened",
          repo: "fixture-org/parser",
          baseBranch: "main",
          prNumber: 17,
          headSha: "sha-old",
        },
      },
    });
    expect((await d2.json()).deduplicated).toBe(true);

    const d3 = await request.post(`${appOrigin}/api/workforce/routines`, {
      headers,
      data: {
        action: "ingest_event",
        workspaceRoot: tmpBase,
        routineId: routine.routineId,
        event: {
          source: "github_readonly",
          deliveryId: "e2e-d3",
          occurredAtMs: 1002,
          eventType: "pr.synchronize",
          repo: "fixture-org/parser",
          baseBranch: "main",
          prNumber: 17,
          headSha: "sha-new",
        },
      },
    });
    expect((await d3.json()).invalidatedPriorHeadRuns).toBe(1);

    // WF29B: GET list 10x produces zero additional runs
    for (let i = 0; i < 10; i++) {
      const g = await request.get(
        `${appOrigin}/api/workforce/routines?workspaceRoot=${encodeURIComponent(tmpBase)}&routineId=${encodeURIComponent(routine.routineId)}`,
        { headers }
      );
      expect(g.status()).toBe(200);
      expect((await g.json()).runs).toHaveLength(2);
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
