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

test("FK34A–FK34B: Inbox Run creates durable resident job visible in worker queue and blocks duplicate Run", async ({
  request,
}) => {
  const cookie = makeSessionCookie();
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-fk34-"));

  try {
    const ingest = await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: {
        action: "ingest_signal",
        workspaceRoot: tmpBase,
        signal: {
          signalKind: "ci_failed_active_sha",
          targetRef: "ci/e2e-34",
          activeSha: "sha-e2e-34",
          evidenceSummary: "Unit fail",
          impactSummary: "Blocks merge",
          proposedAction: "Inspect failing unit",
          requiredPermission: "read",
        },
      },
    });
    expect(ingest.status()).toBe(200);
    const { suggestion } = (await ingest.json()) as { suggestion: { suggestionId: string } };

    const run1 = await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: {
        action: "run",
        workspaceRoot: tmpBase,
        suggestionId: suggestion.suggestionId,
        liveEvidenceValid: true,
        hasRequiredPermission: true,
      },
    });
    expect(run1.status()).toBe(200);
    const run1Json = (await run1.json()) as {
      suggestion: { state: string };
      job: { enqueuedJobId: string };
    };
    expect(run1Json.suggestion.state).toBe("accepted");
    const jobId = run1Json.job.enqueuedJobId;
    expect(jobId).toBeTruthy();

    // Duplicate click from second tab returns 409
    const run2 = await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: {
        action: "run",
        workspaceRoot: tmpBase,
        suggestionId: suggestion.suggestionId,
        liveEvidenceValid: true,
        hasRequiredPermission: true,
      },
    });
    expect(run2.status()).toBe(409);

    // Durable job is actually present in /api/workforce/worker queue
    const workerGet = await request.get(
      `${appOrigin}/api/workforce/worker?workspaceRoot=${encodeURIComponent(tmpBase)}`,
      { headers }
    );
    expect(workerGet.status()).toBe(200);
    const workerJson = (await workerGet.json()) as { queue: Array<{ jobId: string }> };
    expect(workerJson.queue.map((j) => j.jobId)).toContain(jobId);

    // Inbox lookup by jobId resolves the exact same durable job
    const lookupGet = await request.get(
      `${appOrigin}/api/workforce/inbox?workspaceRoot=${encodeURIComponent(tmpBase)}&jobId=${encodeURIComponent(jobId)}`,
      { headers }
    );
    expect(lookupGet.status()).toBe(200);
    const lookupJson = (await lookupGet.json()) as { jobLookup: { jobId: string; source: string } };
    expect(lookupJson.jobLookup.jobId).toBe(jobId);
    expect(lookupJson.jobLookup.source).toBe("queue");
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
