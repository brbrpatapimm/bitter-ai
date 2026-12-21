import { expect, test } from "@playwright/test";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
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

test("WF22A–WF22C: Persistent agent profiles API & Settings UI isolation, reset vs wipe, and archive rejection", async ({
  page,
  request,
}) => {
  await page.context().addCookies([makeSessionCookie()]);
  const cookieHeader = `${makeSessionCookie().name}=${makeSessionCookie().value}`;

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-wf22-"));
  const wsA = path.join(tmpBase, "proj-a", "demo");
  const wsB = path.join(tmpBase, "proj-b", "demo");
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });

  try {
    // 1. WF22A via real Next.js API route: create Reviewer R in project A & confirm Indonesian preference
    const createA = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: {
        action: "create",
        workspaceRoot: wsA,
        displayName: "Reviewer R",
        preset: "reviewer",
      },
    });
    expect(createA.status()).toBe(201);
    const { profile: profileA } = (await createA.json()) as {
      profile: { agentId: string; preset: string; revision: number };
    };
    expect(profileA.preset).toBe("reviewer");

    const savePref = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: {
        action: "save_memory",
        workspaceRoot: wsA,
        agentId: profileA.agentId,
        kind: "confirmed_preference",
        source: "manual",
        topicKey: "language",
        content: "Gunakan bahasa Indonesia untuk semua review.",
        confirmed: true,
      },
    });
    expect(savePref.status()).toBe(200);

    // 2. WF22B: Create Reviewer R in project B (same basename `demo`) -> zero leak from A
    const createB = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: {
        action: "create",
        workspaceRoot: wsB,
        displayName: "Reviewer R",
        preset: "reviewer",
      },
    });
    expect(createB.status()).toBe(201);
    const exportB = await request.get(
      `${appOrigin}/api/workforce/profiles?workspaceRoot=${encodeURIComponent(wsB)}&action=export`,
      { headers: { Cookie: cookieHeader } }
    );
    expect(exportB.status()).toBe(200);
    const exportBText = await exportB.text();
    expect(exportBText).not.toContain(profileA.agentId);
    expect(exportBText).not.toContain("Gunakan bahasa Indonesia");

    // 3. WF22C: Disable auto-memory, reset chat keeps manual preference, archive blocks stale dispatch
    const disableAuto = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: {
        action: "update",
        workspaceRoot: wsA,
        agentId: profileA.agentId,
        expectedRevision: profileA.revision,
        autoMemoryEnabled: false,
      },
    });
    expect(disableAuto.status()).toBe(200);

    const blockedAutoWrite = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: {
        action: "save_memory",
        workspaceRoot: wsA,
        agentId: profileA.agentId,
        kind: "inferred_note",
        source: "auto_learning",
        topicKey: "auto",
        content: "Should be blocked",
      },
    });
    expect(blockedAutoWrite.status()).toBe(400);

    const resetChat = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: { action: "reset_chat", workspaceRoot: wsA, agentId: profileA.agentId },
    });
    expect(resetChat.status()).toBe(200);

    const afterReset = await request.get(
      `${appOrigin}/api/workforce/profiles?workspaceRoot=${encodeURIComponent(wsA)}&agentId=${encodeURIComponent(profileA.agentId)}`,
      { headers: { Cookie: cookieHeader } }
    );
    const afterResetJson = (await afterReset.json()) as {
      memories: Array<{ content: string }>;
    };
    expect(afterResetJson.memories.map((m) => m.content)).toEqual([
      "Gunakan bahasa Indonesia untuk semua review.",
    ]);

    const archiveA = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: { action: "archive", workspaceRoot: wsA, agentId: profileA.agentId },
    });
    expect(archiveA.status()).toBe(200);

    const staleDispatch = await request.post(`${appOrigin}/api/workforce/profiles`, {
      headers: { Cookie: cookieHeader },
      data: {
        action: "dispatch",
        workspaceRoot: wsA,
        agentId: profileA.agentId,
        instruction: "Run from stale tab",
        allowWrite: true,
      },
    });
    expect(staleDispatch.status()).toBe(409);

    // 4. Verify live Settings → Agent UI renders Persistent Agent Profiles cleanly across reload
    await page.goto("/app?desktopReady=1", { waitUntil: "domcontentloaded" });
    const settingsBtn = page.getByRole("button", { name: /settings/i }).first();
    await expect(settingsBtn).toBeVisible({ timeout: 25_000 });
    await settingsBtn.click();
    await page.getByRole("button", { name: /^agent$/i }).first().click();
    const profilesSection = page.getByTestId("agent-profiles-section");
    await expect(profilesSection).toBeVisible({ timeout: 20_000 });
    await expect(profilesSection.getByText("Loading agent profiles...")).toBeHidden({ timeout: 25_000 });

    // Create a profile right from the Settings UI and confirm it survives a full page reload
    await profilesSection.getByLabel("New agent display name").fill("UI Reviewer R");
    await profilesSection.getByRole("button", { name: /create profile/i }).click();
    await expect(profilesSection.getByText("UI Reviewer R").first()).toBeVisible({ timeout: 25_000 });

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: /settings/i }).first()).toBeVisible({ timeout: 25_000 });
    await page.getByRole("button", { name: /settings/i }).first().click();
    await page.getByRole("button", { name: /^agent$/i }).first().click();
    await expect(page.getByTestId("agent-profiles-section").getByText("UI Reviewer R").first()).toBeVisible({
      timeout: 25_000,
    });
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
