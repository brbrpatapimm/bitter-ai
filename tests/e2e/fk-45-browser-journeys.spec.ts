import { execFileSync } from "node:child_process";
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

async function openActionsTab(page: Page) {
  await page.goto("/app?desktopReady=1");
  await page.getByRole("button", { name: /Agent Hub/i }).click();
  await page.getByRole("button", { name: /^Actions$/i }).click();
  await expect(
    page.getByRole("region", { name: "Action review and proactive inbox" })
  ).toBeVisible();
}

test("FK45A–FK45C: Two-tab real UI approve/undo sync, duplicate accept 409 alert, scope isolation, and reconnect recovery", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-fk45-"));
  const wsA = path.join(tmpBase, "ws-a");
  const wsB = path.join(tmpBase, "ws-b");
  fs.mkdirSync(path.join(wsA, "src"), { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: wsA, encoding: "utf8", windowsHide: true });

  git("init", "-q");
  git("config", "core.autocrlf", "false");
  const parserPath = path.join(wsA, "src", "parser.ts");
  fs.writeFileSync(parserPath, "export const version = 1;\n", "utf8");
  git("add", "src/parser.ts");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "init"
  );

  try {
    // Seed prerequisite proposal and inbox suggestion through real backend routes
    const args = { path: "src/parser.ts", target: "version = 1", replacement: "version = 2" };
    const propRes = await request.post(`${appOrigin}/api/workforce/action-review`, {
      headers,
      data: {
        action: "propose",
        workspaceRoot: wsA,
        origin: "subagent",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args,
        targetSha: "sha-e2e-45",
        impactSummary: "Bump parser version v1 to v2",
      },
    });
    expect(propRes.status()).toBe(201);
    const { proposal } = (await propRes.json()) as { proposal: { proposalId: string } };

    const sigRes = await request.post(`${appOrigin}/api/workforce/inbox`, {
      headers,
      data: {
        action: "ingest_signal",
        workspaceRoot: wsA,
        signal: {
          signalKind: "ci_failed_active_sha",
          targetRef: "ci/e2e-45",
          activeSha: "sha-e2e-45",
          evidenceSummary: "Parser regression detected",
          impactSummary: "Blocks merge",
          proposedAction: "Investigate parser failure",
          requiredPermission: "read",
        },
      },
    });
    expect(sigRes.status()).toBe(200);

    // Open two real tabs in the same browser context pointing at wsA, plus one page on wsB
    const tabA = await context.newPage();
    const tabB = await context.newPage();
    const scopeBPage = await context.newPage();
    await Promise.all([
      injectLocalDir(tabA, wsA),
      injectLocalDir(tabB, wsA),
      injectLocalDir(scopeBPage, wsB),
    ]);

    const errors: string[] = [];
    tabA.on("pageerror", (e) => errors.push(`tabA: ${e.message}`));
    tabB.on("pageerror", (e) => errors.push(`tabB: ${e.message}`));

    await Promise.all([openActionsTab(tabA), openActionsTab(tabB), openActionsTab(scopeBPage)]);

    // Scope isolation: wsB must NOT see wsA's proposal or suggestion
    await expect(
      scopeBPage.getByRole("region", { name: "Action review and proactive inbox" })
    ).not.toContainText("Investigate parser failure");

    // FK45A: Tab A fills exact args and clicks Approve -> disk becomes v2, Tab B sees same receipt without reload
    await tabA
      .getByLabel(`Arguments JSON for ${proposal.proposalId}`)
      .fill(JSON.stringify(args));
    await tabA.getByRole("button", { name: "Approve src/parser.ts" }).click();
    await expect(tabA.getByRole("status")).toContainText("Applied src/parser.ts");
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const version = 2;");

    const receiptElA = tabA.locator("[data-receipt-id]").first();
    const receiptId = await receiptElA.getAttribute("data-receipt-id");
    expect(receiptId).toBeTruthy();

    // Tab B syncs automatically via BroadcastChannel without reloading!
    await expect(tabB.locator(`[data-receipt-id="${receiptId}"]`)).toBeVisible();

    // Tab B clicks Undo -> disk returns to v1 and BOTH tabs show "undone"
    await tabB.getByRole("button", { name: `Undo ${receiptId}` }).click();
    await expect(tabB.locator(`[data-receipt-id="${receiptId}"]`)).toContainText("undone");
    await expect(tabA.locator(`[data-receipt-id="${receiptId}"]`)).toContainText("undone");
    expect(fs.readFileSync(parserPath, "utf8").trim()).toBe("export const version = 1;");

    // FK45B: Tab A accepts suggestion; Tab B's Accept hits HTTP 409 and displays visible alert reason
    await tabA.getByRole("button", { name: "Accept Investigate parser failure" }).click();
    await expect(tabA.locator("[data-suggestion-id]").first()).toContainText("accepted");

    await tabB.getByRole("button", { name: "Accept Investigate parser failure" }).click();
    const tabBAlert = tabB
      .getByRole("region", { name: "Action review and proactive inbox" })
      .getByRole("alert");
    await expect(tabBAlert).toBeVisible();
    await expect(tabBAlert).toContainText(/already accepted/i);

    const jobText = await tabA.locator("[data-suggestion-id]").first().innerText();
    const jobMatch = jobText.match(/job:\s*(rjob_[a-zA-Z0-9_-]+)/);
    expect(jobMatch).not.toBeNull();
    const jobId = jobMatch![1];

    // FK45C: Reload Tab A after simulated disconnect -> finds exact same committed job without re-enqueue
    await context.setOffline(true);
    await context.setOffline(false);
    await tabA.reload();
    await tabA.getByRole("button", { name: /Agent Hub/i }).click();
    await tabA.getByRole("button", { name: /^Actions$/i }).click();
    await expect(tabA.locator("[data-suggestion-id]").first()).toContainText(jobId);
    await expect(tabA.locator("[data-suggestion-id]").first()).toContainText("accepted");
    expect(errors).toEqual([]);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
