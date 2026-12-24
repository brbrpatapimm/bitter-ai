import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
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

async function seedStoredSkillVersion(
  request: APIRequestContext,
  headers: Record<string, string>,
  ws: string,
  skillId: string,
  title: string,
  mode: string
) {
  await request.post(`${appOrigin}/api/workforce/teach`, {
    headers,
    data: { action: "start", workspaceRoot: ws },
  });
  await request.post(`${appOrigin}/api/workforce/teach`, {
    headers,
    data: {
      action: "record_event",
      workspaceRoot: ws,
      tool: "draft_patch",
      args: { path: "src/parser.mjs", mode },
    },
  });
  const fin = await request.post(`${appOrigin}/api/workforce/teach`, {
    headers,
    data: { action: "finish", workspaceRoot: ws, title },
  });
  expect(fin.status()).toBe(201);
  const finJson = (await fin.json()) as { draft: { lessonId: string } };
  const created = await request.post(`${appOrigin}/api/workforce/skills`, {
    headers,
    data: {
      action: "create_from_draft",
      workspaceRoot: ws,
      skillId,
      lessonId: finJson.draft.lessonId,
    },
  });
  expect(created.status()).toBe(201);
}

test("FK51 E2E: Server-verified replay + holdout opt-in promote in Workspace A leaves Workspace B on v1, distinguishes badges, and supports Revert", async ({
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

  try {
    // Seed stored skill versions via real teach/create_from_draft routes (no client-forged evidence!)
    await seedStoredSkillVersion(request, headers, wsA, "skill-e2e-rollout", "v1 baseline", "trim_lines_only");
    await seedStoredSkillVersion(request, headers, wsA, "skill-e2e-rollout", "v2 candidate", "normalize_crlf_safe");
    await seedStoredSkillVersion(request, headers, wsB, "skill-e2e-rollout", "v1 baseline", "trim_lines_only");

    for (const ws of [wsA, wsB]) {
      const r1 = await request.post(`${appOrigin}/api/workforce/skills`, {
        headers,
        data: {
          action: "rollout_register",
          workspaceRoot: ws,
          skillId: "skill-e2e-rollout",
          version: 1,
          status: "active",
          allowedTools: ["draft_patch"],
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
        status: "shadow",
        allowedTools: ["draft_patch"],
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

    // Run server replay, run server holdout, explicitly opt in Workspace A, then click Promote!
    await regionA.getByRole("button", { name: "Run Replay skill-e2e-rollout v2" }).click();
    await expect(regionA.getByTestId("isolated-replay-dashboard")).toContainText("promotion ready", {
      timeout: 20_000,
    });
    const holdoutRes = pageA.waitForResponse(
      (res) => res.url().includes("/api/workforce/skills") && res.request().method() === "POST",
      { timeout: 60_000 }
    );
    await regionA.getByRole("button", { name: "Run Holdout skill-e2e-rollout v2" }).click();
    expect((await holdoutRes).status()).toBe(200);
    await expect(regionA.getByRole("status")).toContainText(/Heldout benchmark completed/i, {
      timeout: 20_000,
    });
    await regionA.getByRole("button", { name: "Enable Opt-In skill-e2e-rollout" }).click();
    await expect(regionA.getByRole("status")).toContainText(/Opt-in enabled/i);

    await regionA.getByRole("button", { name: "Promote skill-e2e-rollout v2" }).click();
    await expect(regionA.getByRole("status")).toContainText(/Promoted skill-e2e-rollout to v2/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v2")).toContainText(/active/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v1")).toContainText(/retired/i);

    // Workspace B remains strictly on v1 active
    await regionB.getByRole("button", { name: /Refresh/i }).click();
    await expect(regionB.getByTestId("skill-version-skill-e2e-rollout-v1")).toContainText(/active/i);
    await expect(regionB.getByTestId("skill-version-skill-e2e-rollout-v2")).toHaveCount(0);

    // Click Revert on v2 in Workspace A -> v2 becomes paused and v1 returns to active!
    await regionA.getByRole("button", { name: "Revert skill-e2e-rollout v2" }).click();
    await expect(regionA.getByRole("status")).toContainText(/Reverted skill-e2e-rollout to v1/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v2")).toContainText(/paused/i);
    await expect(regionA.getByTestId("skill-version-skill-e2e-rollout-v1")).toContainText(/active/i);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
