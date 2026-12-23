import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  evaluateBaselineStability,
  evaluateSemanticUiGuards,
} from "../../lib/testing/visual-evidence";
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

const OFFLINE_UI_FIXTURE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: monospace; }
  body { margin: 0; background: #0f1010; color: #f4f4f5; padding: 16px; }
  .card { border: 1px solid #2a2a2d; border-radius: 10px; padding: 14px; max-width: 560px; }
  .row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .actions { display: flex; gap: 8px; margin-top: 12px; }
  button { font-size: 12px; padding: 6px 12px; border-radius: 6px; border: 1px solid #3a3a3f; background: #1c1c1f; color: #f4f4f5; }
  .off-viewport { position: fixed; left: 2400px; top: 120px; }
</style>
</head>
<body>
  <main class="card" role="region" aria-label="Verification runtime fixture">
    <div class="row">
      <h1 id="title" style="font-size:14px;margin:0;">components/app/panel.tsx</h1>
      <span id="status" data-status="verify">verified</span>
    </div>
    <div class="actions">
      <button id="approve" type="button">Approve &amp; Merge</button>
      <button id="cancel" type="button">Cancel</button>
    </div>
  </main>
</body>
</html>`;

test("N63A–N63C / Q09: Real Chromium two-tab verification runtime, off-viewport DOM guard, deleted artifact hold, and reconnect catch-up", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-n63-"));
  const wsDir = path.join(tmpDir, "ws");
  fs.mkdirSync(wsDir, { recursive: true });
  const artFile = path.join(wsDir, "e2e-report.log");
  fs.writeFileSync(artFile, "rev1 log\n", "utf8");

  const tabA = await context.newPage();
  const tabB = await context.newPage();

  try {
    // 1. Real Chromium offline fixture: 5 identical screenshots + off-viewport button mutation guard
    await tabA.setViewportSize({ width: 1280, height: 800 });
    await tabA.setContent(OFFLINE_UI_FIXTURE);
    const region = tabA.getByRole("region", { name: "Verification runtime fixture" });
    const shots: Buffer[] = [];
    for (let i = 0; i < 5; i += 1) {
      shots.push(await region.screenshot({ animations: "disabled" }));
    }
    const stability = evaluateBaselineStability(shots, 5);
    expect(stability.stable).toBe(true);

    // Mutate button outside viewport -> DOM semantic guard MUST catch button_off_viewport
    await tabA.evaluate(() => {
      document.getElementById("approve")?.classList.add("off-viewport");
    });
    const box = await tabA.locator("#approve").boundingBox();
    expect(box).not.toBeNull();
    const guard = evaluateSemanticUiGuards(
      {
        viewportWidth: 1280,
        viewportHeight: 800,
        scrollWidth: 1280,
        requiredButtons: [
          {
            label: "Approve & Merge",
            visible: true,
            enabled: true,
            rect: box,
          },
        ],
        textBoxes: [],
        statusLabels: { verify: "verified" },
        keyboard: { canFocusTarget: true, canCancelWithEscape: true, focusRestoredOnClose: true },
      },
      { verify: "verified" }
    );
    expect(guard.ok).toBe(false);
    expect(guard.violations.some((v) => v.code === "button_off_viewport")).toBe(true);

    // 2. Two-tab board sync: seed task + artifact, delete artifact -> held/failed; fix on rev 2 -> Tab B reconnect catches up; stale rev 1 ignored
    const upsertRes = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "upsert_task",
        workspaceRoot: wsDir,
        taskId: "q09-task",
        title: "Q09 UI verification",
        assigneeAgentId: "verifier",
      },
    });
    expect(upsertRes.status()).toBe(201);

    const artRes = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "record_artifact",
        workspaceRoot: wsDir,
        taskId: "q09-task",
        revision: 1,
        kind: "report",
        locatorPath: artFile,
        preview: "rev1 report",
      },
    });
    expect(artRes.status()).toBe(201);

    // Delete artifact on disk -> rev 1 update MUST hold missing evidence & fail decision
    fs.rmSync(artFile, { force: true });
    const rev1Res = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "update_task",
        workspaceRoot: wsDir,
        taskId: "q09-task",
        revision: 1,
        attempt: 1,
        verificationStatus: "passed",
        requestedApplyStatus: "awaiting_approval",
        pendingDecisionId: "dec_rev1",
        patchFingerprint: "v2:fp_rev1",
        decisionStatus: "verified",
      },
    });
    expect(rev1Res.status()).toBe(200);
    const rev1Json = (await rev1Res.json()) as {
      item: { applyStatus: string; decisionStatus: string };
    };
    expect(rev1Json.item.applyStatus).toBe("held_missing_evidence");
    expect(rev1Json.item.decisionStatus).toBe("failed");

    // Tab B goes offline while rev 2 fixes patch & writes intact artifact
    await tabB.goto(`${appOrigin}/app?desktopReady=1`);
    await context.setOffline(true);

    const artFile2 = path.join(wsDir, "e2e-report-v2.log");
    fs.writeFileSync(artFile2, "rev2 clean log\n", "utf8");
    await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "record_artifact",
        workspaceRoot: wsDir,
        taskId: "q09-task",
        revision: 2,
        kind: "report",
        locatorPath: artFile2,
        preview: "rev2 clean",
      },
    });
    await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "update_task",
        workspaceRoot: wsDir,
        taskId: "q09-task",
        revision: 2,
        attempt: 1,
        verificationStatus: "passed",
        requestedApplyStatus: "awaiting_approval",
        pendingDecisionId: "dec_rev2",
        patchFingerprint: "v2:fp_rev2",
        decisionStatus: "verified",
      },
    });

    // Late stale rev 1 event must be ignored!
    const staleRes = await request.post(`${appOrigin}/api/workforce/board`, {
      headers,
      data: {
        action: "update_task",
        workspaceRoot: wsDir,
        taskId: "q09-task",
        revision: 1,
        attempt: 1,
        verificationStatus: "failed",
        pendingDecisionId: "dec_rev1",
        patchFingerprint: "v2:fp_rev1",
        decisionStatus: "failed",
      },
    });
    const staleJson = (await staleRes.json()) as { ignoredStale: boolean };
    expect(staleJson.ignoredStale).toBe(true);

    // Tab B reconnects -> fetches board snapshot from browser context & catches up to rev 2!
    await context.setOffline(false);
    const tabBSnap = await tabB.evaluate(async (ws: string) => {
      const res = await fetch(`/api/workforce/board?workspaceRoot=${encodeURIComponent(ws)}`, {
        cache: "no-store",
      });
      return res.json();
    }, wsDir);
    const item = (
      tabBSnap as {
        items: Array<{
          taskId: string;
          pendingDecisionId: string;
          patchFingerprint: string;
          decisionStatus: string;
        }>;
      }
    ).items.find((i) => i.taskId === "q09-task");
    expect(item?.pendingDecisionId).toBe("dec_rev2");
    expect(item?.patchFingerprint).toBe("v2:fp_rev2");
    expect(item?.decisionStatus).toBe("verified");
  } finally {
    await tabA.close().catch(() => undefined);
    await tabB.close().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
