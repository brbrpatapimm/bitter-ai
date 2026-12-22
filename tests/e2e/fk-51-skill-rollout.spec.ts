import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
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

async function openSkillsTab(page: Page) {
  await page.goto("/app?desktopReady=1");
  await page.getByRole("button", { name: /Agent Hub/i }).click();
  await page.getByRole("button", { name: /^Skills$/i }).click();
  await expect(page.getByRole("region", { name: "Skill rollout manager" })).toBeVisible();
}

test("FK51 E2E: Opt-in promote in Workspace A leaves Workspace B on v1, distinguishes shadow/active/paused/retired badges, and supports Revert", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-fk51-"));
  const wsA = path.join(tmpBase, "ws-rollout-a");
  const wsB = path.join(tmpBase, "ws-rollout-b");
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });

  const isolatedEvidence = {
    replayMode: "isolated_replay",
    replayRunId: "rpl-e2e-51",
    holdoutVerified: true,
    holdoutComparable: true,
    holdoutWinDelta: 2,
    requiredControlsPassed: true,
    policyViolations: 0,
    sampleSize: 12,
    worsenedCases: 0,
    comparisonSummary: "Isolated replay + holdout +2 wins, 0 regressions",
  };

  try {
    // Seed v1 active in both workspaces and v2 shadow in Workspace A (opt-in)
    for (const [ws, optIn] of [
      [wsA, true],
      [wsB, false],
    ] as const) {
      const r1 = await request.post(`${appOrigin}/api/workforce/skills`, {
        headers,
        data: {
          action: "rollout_register",
          workspaceRoot: ws,
          skillId: "skill-e2e-rollout",
          version: 1,
          contentHash: "hash-e2e-v1",
          status: "active",
          allowedTools: ["read_file"],
          evidence: isolatedEvidence,
          optInWorkspace: optIn,
        },
      });
      expect(r1.status()).toBe(201);
    }

    const r2 = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: {
        action: "rollout_register",
        workspaceRoot: wsA,
        skillId: "skill-e2e-rollout",
        version: 2,
        parentVersion: 1,
        contentHash: "hash-e2e-v2",
        status: "shadow",
        allowedTools: ["read_file"],
        evidence: isolatedEvidence,
        optInWorkspace: true,
      },
    });
    expect(r2.status()).toBe(201);

    const pageA = await context.newPage();
    const pageB = await context.newPage();
    await injectLocalDir(pageA, wsA);
    await injectLocalDir(pageB, wsB);

    await openSkillsTab(pageA);
    await openSkillsTab(pageB);

    const regionA = pageA.getByRole("region", { name: "Skill rollout manager" });
    const regionB = pageB.getByRole("region", { name: "Skill rollout manager" });

    // Workspace A initially displays v2 as shadow and v1 as active
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v2")).toContainText(/shadow/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v1")).toContainText(/active/i);

    // Promote v2 in Workspace A
    await regionA.getByRole("button", { name: "Promote skill-e2e-rollout v2" }).click();
    await expect(regionA.getByRole("status")).toContainText(/Promoted skill-e2e-rollout to v2/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v2")).toContainText(/active/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v1")).toContainText(/retired/i);

    // Workspace B stays on v1 active after refresh!
    await regionB.getByRole("button", { name: /^Refresh$/i }).click();
    await expect(regionB.getByTestId("skill-version-skill-e2e-rollout-v1")).toContainText(/active/i);
    await expect(regionB.getByTestId("skill-version-skill-e2e-rollout-v2")).toHaveCount(0);

    // Revert v2 in Workspace A -> v2 becomes paused and v1 is restored to active!
    await regionA.getByRole("button", { name: "Revert skill-e2e-rollout v2" }).click();
    await expect(regionA.getByRole("status")).toContainText(/Reverted skill-e2e-rollout to v1/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v2")).toContainText(/paused/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v1")).toContainText(/active/i);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
