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

test("N64A / Q10: Clicking Run Replay in Skills UI executes server paired replay and persists dashboard across reload", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-n64-"));
  const wsDir = path.join(tmpBase, "ws");
  fs.mkdirSync(wsDir, { recursive: true });

  const page = await context.newPage();
  await injectLocalDir(page, wsDir);

  try {
    // Seed baseline v1 & candidate v2 via real teach + create_from_draft + rollout_register routes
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
        args: { path: "src/parser.mjs", mode: "trim_lines_only" },
      },
    });
    const d1 = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "finish", workspaceRoot: wsDir, title: "CRLF v1 baseline" },
    });
    const d1Json = (await d1.json()) as { draft: { lessonId: string } };
    const s1 = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: {
        action: "create_from_draft",
        workspaceRoot: wsDir,
        skillId: "skill-e2e-64",
        lessonId: d1Json.draft.lessonId,
      },
    });
    expect(s1.status()).toBe(201);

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
        args: { path: "src/parser.mjs", mode: "normalize_crlf_safe" },
      },
    });
    const d2 = await request.post(`${appOrigin}/api/workforce/teach`, {
      headers,
      data: { action: "finish", workspaceRoot: wsDir, title: "CRLF v2 candidate" },
    });
    const d2Json = (await d2.json()) as { draft: { lessonId: string } };
    const s2 = await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: {
        action: "create_from_draft",
        workspaceRoot: wsDir,
        skillId: "skill-e2e-64",
        lessonId: d2Json.draft.lessonId,
      },
    });
    expect(s2.status()).toBe(201);

    // Register v1 active and v2 candidate in rollout list so user can click Run Replay in UI
    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: {
        action: "rollout_register",
        workspaceRoot: wsDir,
        skillId: "skill-e2e-64",
        version: 1,
        contentHash: "hash-v1",
        status: "active",
        allowedTools: ["draft_patch"],
        evidence: {
          replayMode: "isolated_replay",
          holdoutVerified: true,
          holdoutComparable: true,
          holdoutWinDelta: 0,
          worsenedCases: 0,
          requiredControlsPassed: true,
          policyViolations: 0,
          sampleSize: 3,
          comparisonSummary: "baseline v1",
        },
      },
    });
    await request.post(`${appOrigin}/api/workforce/skills`, {
      headers,
      data: {
        action: "rollout_register",
        workspaceRoot: wsDir,
        skillId: "skill-e2e-64",
        version: 2,
        parentVersion: 1,
        contentHash: "hash-v2",
        status: "candidate",
        allowedTools: ["draft_patch"],
        evidence: {
          replayMode: "none",
          holdoutVerified: false,
          holdoutComparable: false,
          holdoutWinDelta: 0,
          worsenedCases: 0,
          requiredControlsPassed: false,
          policyViolations: 0,
          sampleSize: 0,
          comparisonSummary: "pending server replay",
        },
      },
    });

    await page.goto("/app?desktopReady=1");
    await page.getByRole("button", { name: /Agent Hub/i }).click();
    await page.getByRole("button", { name: /^Skills$/i }).click();
    await expect(page.getByRole("region", { name: "Skill rollout manager" })).toBeVisible();

    // User clicks Run Replay button -> server executes real baseline vs candidate replay!
    await page.getByRole("button", { name: "Run Replay skill-e2e-64 v2" }).click();
    const dashboard = page.getByTestId("isolated-replay-dashboard");
    await expect(dashboard).toBeVisible();
    await expect(dashboard).toContainText("skill-e2e-64 (v1 → v2) · isolated_replay");
    await expect(dashboard).toContainText("promotion ready");
    await expect(dashboard).toContainText("case-pos-crlf: base=fail / cand=pass");

    // Full reload must preserve the persisted server replay dashboard!
    await page.reload();
    await page.getByRole("button", { name: /Agent Hub/i }).click();
    await page.getByRole("button", { name: /^Skills$/i }).click();
    await expect(page.getByTestId("isolated-replay-dashboard")).toContainText(
      "case-pos-crlf: base=fail / cand=pass"
    );
  } finally {
    await page.close().catch(() => undefined);
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
