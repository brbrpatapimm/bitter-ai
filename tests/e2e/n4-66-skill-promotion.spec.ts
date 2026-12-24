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

test("N66A–N66B / Q10: Rejected promotion without server evidence shows alert; full UI click-through replay -> holdout -> opt-in -> promote -> revert persists across reload", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-n66-"));
  const wsDir = path.join(tmpBase, "ws");
  fs.mkdirSync(wsDir, { recursive: true });

  const page = await context.newPage();
  await injectLocalDir(page, wsDir);

  try {
    // Seed v1 & v2 stored skills
    for (const [title, mode] of [
      ["Baseline v1", "trim_lines_only"],
      ["Candidate v2", "normalize_crlf_safe"],
    ]) {
      await request.post(`${appOrigin}/api/workforce/teach`, {
        headers,
        data: { action: "start", workspaceRoot: wsDir },
      });
      await request.post(`${appOrigin}/api/workforce/teach`, {
        headers,
        data: {
          action: "record_event",
          workspaceRoot: wsDir,
          tool: "draft_patch",
          args: { path: "src/parser.mjs", mode },
        },
      });
      const fin = await request.post(`${appOrigin}/api/workforce/teach`, {
        headers,
        data: { action: "finish", workspaceRoot: wsDir, title },
      });
      const finJson = (await fin.json()) as { draft: { lessonId: string } };
      await request.post(`${appOrigin}/api/workforce/skills`, {
        headers,
        data: {
          action: "create_from_draft",
          workspaceRoot: wsDir,
          skillId: "skill-n66-e2e",
          lessonId: finJson.draft.lessonId,
        },
      });
    }

    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "rollout_register", workspaceRoot: wsDir, skillId: "skill-n66-e2e", version: 1, status: "active" },
    });
    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: { action: "rollout_register", workspaceRoot: wsDir, skillId: "skill-n66-e2e", version: 2, parentVersion: 1, status: "shadow" },
    });

    await page.goto("/app?desktopReady=1");
    await page.getByRole("button", { name: /Agent Hub/i }).click();
    await page.getByRole("button", { name: /^Skills$/i }).click();
    const region = page.getByRole("region", { name: "Skill rollout manager" });
    await expect(region).toBeVisible();

    // 1. Clicking Promote before replay & holdout MUST show explicit rejection alert!
    await region.getByRole("button", { name: "Promote skill-n66-e2e v2" }).click();
    await expect(region.getByRole("alert")).toContainText(/replayRunId is required/i);

    // 2. Run server replay -> run real sandboxed node --test holdout -> enable opt-in -> Promote succeeds!
    await region.getByRole("button", { name: "Run Replay skill-n66-e2e v2" }).click();
    await expect(region.getByTestId("isolated-replay-dashboard")).toContainText("promotion ready", {
      timeout: 20_000,
    });
    const holdoutRes = page.waitForResponse(
      (res) => res.url().includes("/api/workforce/skills") && res.request().method() === "POST",
      { timeout: 60_000 }
    );
    await region.getByRole("button", { name: "Run Holdout skill-n66-e2e v2" }).click();
    expect((await holdoutRes).status()).toBe(200);
    await expect(region.getByRole("status")).toContainText(/Heldout benchmark completed/i, {
      timeout: 20_000,
    });
    await region.getByRole("button", { name: "Enable Opt-In skill-n66-e2e" }).click();
    await region.getByRole("button", { name: "Promote skill-n66-e2e v2" }).click();
    await expect(region.getByTestId("skill-version-skill-n66-e2e-v2")).toContainText(/active/i);

    // 3. Reload -> state persists, then Revert restores v1!
    await page.reload();
    await page.getByRole("button", { name: /Agent Hub/i }).click();
    await page.getByRole("button", { name: /^Skills$/i }).click();
    await expect(region.getByTestId("skill-version-skill-n66-e2e-v2")).toContainText(/active/i);
    await region.getByRole("button", { name: "Revert skill-n66-e2e v2" }).click();
    await expect(region.getByTestId("skill-version-skill-n66-e2e-v1")).toContainText(/active/i);
  } finally {
    await page.close().catch(() => undefined);
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
