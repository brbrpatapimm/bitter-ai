import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  appOrigin,
  conversationId,
  fixtureOrigin,
  userId,
  workspaceId,
} from "./fixtures/settings.mjs";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Playwright",
      GIT_AUTHOR_EMAIL: "pw@example.invalid",
      GIT_COMMITTER_NAME: "Playwright",
      GIT_COMMITTER_EMAIL: "pw@example.invalid",
    },
  });
}

async function setupBrowserSession(page: Page, workspaceDir: string) {
  const externalRequests: string[] = [];
  const session = Buffer.from(JSON.stringify({
    access_token: "bitter-playwright-access-token",
    refresh_token: "bitter-playwright-refresh-token",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
  })).toString("base64url");

  await page.context().addCookies([{
    name: "sb-127-auth-token",
    value: `base64-${session}`,
    url: appOrigin,
  }]);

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
      externalRequests.push(url);
      return route.abort();
    }
    return route.continue();
  });

  return { externalRequests };
}

test.describe("Stage 02 — Real Browser Tournament Flow (02.06 · B & T04)", () => {
  let rootDir = "";
  let repoDir = "";

  test.beforeEach(async ({ request }) => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-tour-"));
    repoDir = path.join(rootDir, "Proyek Ω 01");
    fs.mkdirSync(repoDir, { recursive: true });
    git(repoDir, "init", "-q");
    git(repoDir, "config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(repoDir, "note.txt"), "original\n");
    fs.writeFileSync(path.join(repoDir, "staged.txt"), "staged-v0\n");
    fs.writeFileSync(path.join(repoDir, "basic.test.js"), "require('node:assert').equal(2+2,4)\n");
    git(repoDir, "add", "-A");
    git(repoDir, "commit", "-qm", "base");

    // Pre-existing user staged + unstaged edits (T04)
    fs.writeFileSync(path.join(repoDir, "staged.txt"), "user-staged-edit\n");
    git(repoDir, "add", "staged.txt");
    fs.writeFileSync(path.join(repoDir, "note.txt"), "uncommitted user change\n");

    const reset = await request.post(`${fixtureOrigin}/test/reset`);
    expect(reset.ok()).toBe(true);
  });

  test.afterEach(() => {
    try {
      fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Best-effort Windows cleanup
    }
  });

  test("02.06 & T04: real /api/chat solve_with_tournament with two failing candidates returns no winner, keeps Git index intact, and persists rejection reasons after reload", async ({ page, request }) => {
    const statusBefore = git(repoDir, "status", "--porcelain=v1", "-uall");
    const indexBefore = git(repoDir, "ls-files", "--stage");
    const cachedBefore = git(repoDir, "diff", "--cached");

    const seed = await request.post(`${fixtureOrigin}/test/seed`, {
      data: {
        mockTournamentMode: "all_fail",
        conversations: [{
          id: conversationId,
          user_id: userId,
          workspace_id: workspaceId,
          title: "Tournament T04 Session",
          model_preset: "gemini-fixture",
          created_at: TIMESTAMP,
          updated_at: TIMESTAMP,
        }],
        messages: [],
      },
    });
    expect(seed.ok()).toBe(true);

    const { externalRequests } = await setupBrowserSession(page, repoDir);
    await page.goto("/app?desktopReady=1");
    const convLoadPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${conversationId}`) && res.request().method() === "GET"
    );
    await page.getByText("Tournament T04 Session").first().click();
    expect((await convLoadPromise).status()).toBe(200);

    const composer = page.getByPlaceholder("Ask anything...");
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.fill("TOURNAMENT_E2E_RUN");
    await composer.press("Enter");

    await expect(
      page.getByText(/Tournament completed: ok=false winnerIndex=null appliedWinner=false/)
    ).toBeVisible({ timeout: 60_000 });

    const stateBeforeReload = await (await request.get(`${fixtureOrigin}/test/state`)).json();
    expect(stateBeforeReload.lastTournamentToolResult).toMatchObject({
      ok: false,
      winnerIndex: null,
      appliedWinner: false,
      appliedFiles: [],
    });
    expect(stateBeforeReload.lastTournamentToolResult.candidates).toHaveLength(2);
    expect(
      stateBeforeReload.lastTournamentToolResult.candidates.every(
        (c: { eligible: boolean; rejectionReasons: string[] }) =>
          c.eligible === false && c.rejectionReasons.includes("no_relevant_delta")
      )
    ).toBe(true);

    // Reload browser and confirm tournament candidate panel + rejection reasons survive reload
    await page.reload();
    const reloadConvPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${conversationId}`) && res.request().method() === "GET"
    );
    await page.getByText("Tournament T04 Session").first().click();
    expect((await reloadConvPromise).status()).toBe(200);

    const subagentCard = page.locator("[data-subagent-style='quiet-monolith']").first();
    await expect(subagentCard).toBeVisible({ timeout: 20_000 });
    await expect(subagentCard.getByText("0/2 done")).toBeVisible();
    await subagentCard.getByRole("button", { name: /Candidate 1/ }).click();
    await expect(subagentCard.getByText(/REJECTED \[/)).toBeVisible();

    // User Git repo status, index, cached diff, file contents, and worktree count are untouched
    expect(git(repoDir, "status", "--porcelain=v1", "-uall")).toBe(statusBefore);
    expect(git(repoDir, "ls-files", "--stage")).toBe(indexBefore);
    expect(git(repoDir, "diff", "--cached")).toBe(cachedBefore);
    expect(fs.readFileSync(path.join(repoDir, "note.txt"), "utf8")).toBe("uncommitted user change\n");
    expect(fs.readFileSync(path.join(repoDir, "staged.txt"), "utf8")).toBe("user-staged-edit\n");
    const wtCount = git(repoDir, "worktree", "list", "--porcelain")
      .split(/\r?\n/)
      .filter((l) => l.startsWith("worktree ")).length;
    expect(wtCount).toBe(1);
    expect(externalRequests).toEqual([]);
  });
});
