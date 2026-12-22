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

test("FK52 E2E: Decision timeline renders replan/fallback/test_failed, redacts secrets, supports keyboard evidence links, and syncs gap after reconnect", async ({
  context,
  request,
}) => {
  const cookie = makeSessionCookie();
  await context.addCookies([cookie]);
  const headers = { Cookie: `${cookie.name}=${cookie.value}` };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-fk52-"));
  const wsA = path.join(tmpBase, "ws-timeline-a");
  fs.mkdirSync(wsA, { recursive: true });

  const runId = "run-e2e-52";
  const seedEvents = [
    { eventId: "e1", kind: "replan", stage: "planner", reasonCode: "scope_change", summary: "Replanned task scope" },
    { eventId: "e2", kind: "model_fallback", stage: "executor", reasonCode: "rate_limit", modelActual: "backup-model", summary: "Switched to backup with api_key=sk-LEAKEDFIXTURE123456" },
    {
      eventId: "e3",
      kind: "file_change",
      stage: "executor",
      reasonCode: "edit",
      summary: "Edited src/parser.ts",
      changedFiles: ["src/parser.ts"],
      evidenceRefs: [{ id: "ev-diff-52", kind: "diff", label: "Inspect diff", href: "#diff-52" }],
    },
    {
      eventId: "e4",
      kind: "test_failed",
      stage: "verify",
      reasonCode: "fail",
      summary: "Parser CRLF check failed",
      commandRaw: "npm run test:unit -- tests/parser.test.ts",
      evidenceRefs: [{ id: "ev-test-52", kind: "test", label: "View test log", href: "#test-52" }],
    },
  ];

  try {
    for (const ev of seedEvents) {
      const res = await request.post(`${appOrigin}/api/workforce/timeline`, {
        headers,
        data: { action: "append", workspaceRoot: wsA, runId, ...ev },
      });
      expect(res.status()).toBe(201);
    }

    const page = await context.newPage();
    await injectLocalDir(page, wsA);
    await page.goto("/app?desktopReady=1");
    await page.getByRole("button", { name: /Agent Hub/i }).click();
    await page.getByRole("button", { name: /^Timeline$/i }).click();

    const region = page.getByRole("region", { name: "Decision timeline" });
    await expect(region).toBeVisible();
    await expect(region).toContainText("Replanned task scope");
    await expect(region).toContainText("backup-model");
    await expect(region).toContainText("Parser CRLF check failed");
    await expect(region).not.toContainText("sk-LEAKEDFIXTURE123456");

    // Keyboard-focusable evidence link
    const diffLink = region.getByRole("link", { name: "Inspect diff" });
    await diffLink.focus();
    await expect(diffLink).toBeFocused();

    // Append step 5 & 6 after initial load and Sync via cursor
    for (const [eventId, kind, summary] of [
      ["e5", "test_passed", "Parser CRLF check passed"],
      ["e6", "completed", "Run finished cleanly"],
    ] as const) {
      const r = await request.post(`${appOrigin}/api/workforce/timeline`, {
        headers,
        data: { action: "append", workspaceRoot: wsA, runId, eventId, kind, stage: "verify", reasonCode: eventId, summary },
      });
      expect(r.status()).toBe(201);
    }

    await region.getByRole("button", { name: "Sync timeline" }).click();
    await expect(region).toContainText("Run finished cleanly");

    const seqOrder = await region
      .locator("[data-timeline-seq]")
      .evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-timeline-seq"))));
    expect(seqOrder).toEqual([1, 2, 3, 4, 5, 6]);

    // Export preview matches exact server order and remains redacted
    await region.getByRole("button", { name: "Preview sanitized timeline export" }).click();
    const preview = await region.getByTestId("timeline-export-preview").innerText();
    expect(preview).not.toContain("sk-LEAKEDFIXTURE123456");
    const parsed = JSON.parse(preview) as { events: Array<{ serverSeq: number }> };
    expect(parsed.events.map((e) => e.serverSeq)).toEqual([1, 2, 3, 4, 5, 6]);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
