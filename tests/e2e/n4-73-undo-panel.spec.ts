import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  appOrigin,
  conversationId,
  fixtureOrigin,
  userId,
  workspaceId,
} from "./fixtures/settings.mjs";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

function sha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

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

async function setupLocalPage(page: Page, workspaceDir: string) {
  await page.addInitScript((dir: string) => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        if (cmd === "get_default_local_dir") return dir;
        if (cmd === "window_is_maximized" || cmd === "plugin:window|is_maximized") return false;
        return null;
      },
    };
  }, workspaceDir);

  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (!url.startsWith(appOrigin) && !url.startsWith(fixtureOrigin) && !url.startsWith("data:") && !url.startsWith("blob:")) {
      return route.abort();
    }
    if (url.startsWith(appOrigin) && new URL(url).pathname === "/api/models") {
      return route.fulfill({ json: { models: [], live: true } });
    }
    return route.continue();
  });
}

async function seedConversationWithProposal(request: APIRequestContext, wsDir: string, title: string) {
  const proposalPath = path.join(wsDir, "src/pending-proposal.ts");
  const res = await request.post(`${fixtureOrigin}/test/seed`, {
    data: {
      conversations: [
        {
          id: conversationId,
          user_id: userId,
          workspace_id: workspaceId,
          title,
          model_preset: "balanced",
          created_at: TIMESTAMP,
          updated_at: TIMESTAMP,
        },
      ],
      messages: [
        {
          id: "u-n73-1",
          conversation_id: conversationId,
          role: "user",
          content: "Rename parseFmt and also draft a pending proposal",
          tool_calls: null,
          model_used: null,
          created_at: "2026-01-01T00:00:01.000Z",
        },
        {
          id: "a-n73-1",
          conversation_id: conversationId,
          role: "assistant",
          content: "Completed safe refactor and attached a pending proposal.",
          tool_calls: [
            {
              id: "prop-n73-active",
              kind: "write_file",
              path: proposalPath,
              originalContent: "export const draft = 1;\n",
              proposedContent: "export const draft = 2;\n",
              status: "pending",
            },
          ],
          model_used: "fixture",
          created_at: "2026-01-01T00:00:02.000Z",
        },
      ],
    },
  });
  expect(res.ok()).toBe(true);
}

async function openConversationReviewTab(page: Page, convTitle: string) {
  await page.goto("/app?desktopReady=1");
  const convLoad = page.waitForResponse(
    (res) => res.url().endsWith(`/api/conversations/${conversationId}`) && res.request().method() === "GET"
  );
  await page.getByText(convTitle).first().click();
  expect((await convLoad).status()).toBe(200);
  // Wait for loaded messages before toggling the Review panel if it is closed
  await expect(page.getByText("Rename parseFmt and also draft a pending proposal")).toBeVisible({ timeout: 20_000 });

  const nav = page.getByRole("navigation", { name: "Workspace navigation" });
  const openEditorBtn = page.getByRole("button", { name: /^Open Editor$/i });
  const overviewBtn = page.getByRole("button", { name: /^Overview$/i });
  if (!(await nav.isVisible().catch(() => false))) {
    if (await openEditorBtn.isVisible().catch(() => false)) {
      await openEditorBtn.click();
    }
    await expect(nav.or(overviewBtn)).toBeVisible({ timeout: 20_000 });
    if (await overviewBtn.isVisible().catch(() => false)) {
      await overviewBtn.click();
    }
  }
  await expect(nav).toBeVisible({ timeout: 20_000 });
  await nav.getByRole("button", { name: /Review/i }).click();
}

test.describe("Card 73 E2E — Refactor group Undo panel with active proposal & 2-tab sync (N73A–N73B)", () => {
  let tmpBase = "";
  let repoDir = "";

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true });

  test.beforeEach(async ({ request }) => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-n73-"));
    repoDir = path.join(tmpBase, "ws-n73");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(repoDir, "src/parser.ts"), "export const parseFmt = () => 1;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src/a.ts"), "import { parseFmt } from './parser'; export const a = parseFmt();\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src/b.ts"), "import { parseFmt } from './parser'; export const b = parseFmt();\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src/staged.ts"), "export const keepStaged = 1;\n", "utf8");
    git("add", "-A");
    git("-c", "user.name=Fixture", "-c", "user.email=fix@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "init");

    // Stage an unrelated user change before refactor Undo
    fs.writeFileSync(path.join(repoDir, "src/staged.ts"), "export const keepStaged = 2;\n", "utf8");
    git("add", "src/staged.ts");

    const reset = await request.post(`${fixtureOrigin}/test/reset`);
    expect(reset.ok()).toBe(true);
  });

  test.afterEach(() => {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("N73A + N73B: Group visible alongside active proposal & after reload; Undo in Tab B restores 3 files and syncs Tab A; manual edit conflict rejects stale Undo", async ({
    context,
    request,
  }) => {
    const cookie = makeSessionCookie();
    await context.addCookies([cookie]);
    const headers = { Cookie: `${cookie.name}=${cookie.value}` };

    const beforeParser = fs.readFileSync(path.join(repoDir, "src/parser.ts"), "utf8");
    const beforeA = fs.readFileSync(path.join(repoDir, "src/a.ts"), "utf8");
    const beforeB = fs.readFileSync(path.join(repoDir, "src/b.ts"), "utf8");
    const stagedBefore = git("diff", "--cached");

    const afterParser = "export const parseRecord = () => 1;\n";
    const afterA = "import { parseRecord } from './parser'; export const a = parseRecord();\n";
    const afterB = "import { parseRecord } from './parser'; export const b = parseRecord();\n";
    fs.writeFileSync(path.join(repoDir, "src/parser.ts"), afterParser, "utf8");
    fs.writeFileSync(path.join(repoDir, "src/a.ts"), afterA, "utf8");
    fs.writeFileSync(path.join(repoDir, "src/b.ts"), afterB, "utf8");

    const groupId = `grp-n73-${Date.now()}`;
    const recRes = await request.post(`${appOrigin}/api/checkpoints/review-undo`, {
      headers,
      data: {
        action: "record",
        workspaceRoot: repoDir,
        groupId,
        taskId: conversationId,
        protectingTests: ["tests/parser.test.ts"],
        files: [
          { relativePath: "src/parser.ts", changeKind: "modified", beforeContent: beforeParser, afterContent: afterParser, author: "coder" },
          { relativePath: "src/a.ts", changeKind: "modified", beforeContent: beforeA, afterContent: afterA, author: "coder" },
          { relativePath: "src/b.ts", changeKind: "modified", beforeContent: beforeB, afterContent: afterB, author: "coder" },
        ],
      },
    });
    expect(recRes.status()).toBe(201);

    await seedConversationWithProposal(request, repoDir, "N73 Two-Tab Undo");

    // Open Tab A and Tab B on the same conversation WITH an active pending proposal
    const tabA = await context.newPage();
    const tabB = await context.newPage();
    await setupLocalPage(tabA, repoDir);
    await setupLocalPage(tabB, repoDir);

    await openConversationReviewTab(tabA, "N73 Two-Tab Undo");
    const regionA = tabA.getByRole("region", { name: "Refactor group review and safe Undo" });
    await expect(regionA).toBeVisible({ timeout: 20_000 });
    await expect(regionA).toContainText(groupId);
    // Active pending proposal Apply/Reject buttons are visible inside the right-panel editor at the same time
    await expect(tabA.locator("#bitter-panel-editor").getByRole("button", { name: /^Apply$/ })).toBeVisible();

    // Reload Tab A and prove the group is still discovered via server read-model
    await openConversationReviewTab(tabA, "N73 Two-Tab Undo");
    await expect(regionA).toBeVisible({ timeout: 20_000 });
    await expect(regionA).toContainText(groupId);

    // Open Tab B, click Undo group
    await openConversationReviewTab(tabB, "N73 Two-Tab Undo");
    const regionB = tabB.getByRole("region", { name: "Refactor group review and safe Undo" });
    await expect(regionB).toBeVisible({ timeout: 20_000 });
    await regionB.getByRole("button", { name: `Confirm safe Undo ${groupId}` }).click();

    await expect(regionB.getByTestId("refactor-undo-receipt")).toBeVisible({ timeout: 15_000 });
    // Tab A automatically syncs to restored state via BroadcastChannel / storage event
    await expect(regionA.getByTestId("refactor-undo-receipt")).toBeVisible({ timeout: 15_000 });

    // Disk hashes match originals and Git staged diff is unchanged
    expect(sha256(fs.readFileSync(path.join(repoDir, "src/parser.ts"), "utf8"))).toBe(sha256(beforeParser));
    expect(sha256(fs.readFileSync(path.join(repoDir, "src/a.ts"), "utf8"))).toBe(sha256(beforeA));
    expect(sha256(fs.readFileSync(path.join(repoDir, "src/b.ts"), "utf8"))).toBe(sha256(beforeB));
    expect(git("diff", "--cached")).toBe(stagedBefore);

    // N73B: Record a second group, load preview, manually edit a file, then click stale Undo -> 409 conflict & edit kept
    const groupConflict = `grp-n73-conflict-${Date.now()}`;
    fs.writeFileSync(path.join(repoDir, "src/a.ts"), afterA, "utf8");
    const rec2 = await request.post(`${appOrigin}/api/checkpoints/review-undo`, {
      headers,
      data: {
        action: "record",
        workspaceRoot: repoDir,
        groupId: groupConflict,
        taskId: conversationId,
        protectingTests: ["tests/parser.test.ts"],
        files: [
          { relativePath: "src/a.ts", changeKind: "modified", beforeContent: beforeA, afterContent: afterA, author: "coder" },
        ],
      },
    });
    expect(rec2.status()).toBe(201);

    await regionB.getByRole("button", { name: "Refresh refactor groups" }).click();
    await regionB.locator(`[data-undo-group-option="${groupConflict}"]`).click();
    await expect(regionB).toContainText(`Refactor Group: ${groupConflict}`);

    // User manually edits src/a.ts after preview was loaded
    const manualEdit = "import { parseRecord } from './parser'; export const a = 777; // user manual edit\n";
    fs.writeFileSync(path.join(repoDir, "src/a.ts"), manualEdit, "utf8");

    await regionB.getByRole("button", { name: `Confirm safe Undo ${groupConflict}` }).click();
    await expect(regionB.getByRole("alert")).toContainText(/Stale Undo preview|conflict/i, { timeout: 15_000 });
    await expect(regionB).toContainText("user manual edit");
    expect(fs.readFileSync(path.join(repoDir, "src/a.ts"), "utf8")).toBe(manualEdit);
  });
});
