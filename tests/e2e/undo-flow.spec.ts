import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  appOrigin,
  conversationId,
  e2eDataDir,
  fixtureOrigin,
  userId,
  workspaceId,
} from "./fixtures/settings.mjs";

const TIMESTAMP = "2026-01-01T00:00:00.000Z";

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function cpDirFor(cwd: string): string {
  const key = crypto.createHash("sha1").update(path.resolve(cwd).toLowerCase()).digest("hex").slice(0, 12);
  return path.join(e2eDataDir, "checkpoints", key);
}

interface SeedCheckpointEntry {
  targetPath: string;
  operation: "create" | "edit" | "delete" | "rename";
  beforeContent: Buffer | null;
  afterContent: Buffer | null;
}

function writeV2Checkpoint(params: {
  cwd: string;
  checkpointId: string;
  convId: string;
  userMessageId: string;
  createdAt: string;
  entries: SeedCheckpointEntry[];
}) {
  const dir = cpDirFor(params.cwd);
  const blobsDir = path.join(dir, "blobs");
  fs.mkdirSync(blobsDir, { recursive: true });
  const files = params.entries.map((entry) => {
    const resolved = path.resolve(entry.targetPath);
    const rel = path.relative(params.cwd, resolved).replace(/\\/g, "/");
    let beforeBlob: string | null = null;
    let beforeHash: string | null = null;
    let beforeSizeBytes: number | null = null;
    if (entry.beforeContent !== null) {
      beforeHash = sha256(entry.beforeContent);
      beforeSizeBytes = entry.beforeContent.length;
      beforeBlob = `blobs/${beforeHash}.bin`;
      fs.writeFileSync(path.join(dir, beforeBlob), entry.beforeContent);
    }
    const afterHash = entry.afterContent !== null ? sha256(entry.afterContent) : null;
    const afterSizeBytes = entry.afterContent !== null ? entry.afterContent.length : null;
    return {
      targetPath: resolved,
      relativePath: rel,
      existedBefore: entry.beforeContent !== null,
      beforeHash,
      beforeSizeBytes,
      beforeBlob,
      isBinary: false,
      previousContent: null,
      afterExisted: entry.afterContent !== null,
      afterHash,
      afterSizeBytes,
      lastRecordedHash: afterHash,
      operation: entry.operation,
      operationStatus: "committed",
      pendingOperationId: null,
      committedAt: Date.parse(params.createdAt),
    };
  });

  const manifest = {
    version: 2,
    id: params.checkpointId,
    cwd: path.resolve(params.cwd),
    label: params.checkpointId,
    createdAt: params.createdAt,
    owner: {
      conversationId: params.convId,
      userMessageId: params.userMessageId,
      workspaceCwd: path.resolve(params.cwd),
    },
    files,
  };
  fs.writeFileSync(path.join(dir, `${params.checkpointId}.json`), JSON.stringify(manifest, null, 2));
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
    if (url.startsWith(appOrigin) && new URL(url).pathname === "/api/models") {
      return route.fulfill({ json: { models: [], live: true } });
    }
    return route.continue();
  });

  return { externalRequests };
}

async function seedFixture(
  request: APIRequestContext,
  title: string,
  messages: Array<Record<string, unknown>>
) {
  const res = await request.post(`${fixtureOrigin}/test/seed`, {
    data: {
      conversations: [{
        id: conversationId,
        user_id: userId,
        workspace_id: workspaceId,
        title,
        model_preset: "balanced",
        created_at: TIMESTAMP,
        updated_at: TIMESTAMP,
      }],
      messages,
    },
  });
  expect(res.ok()).toBe(true);
}

test.describe("Stage 01 — Real Browser Undo & Checkpoint Flows (01.06, 01.07, 01.09)", () => {
  let rootDir = "";
  let wsDir = "";

  test.beforeEach(async ({ request }) => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-e2e-undo-"));
    wsDir = path.join(rootDir, "Proyek Ω 01");
    fs.mkdirSync(wsDir, { recursive: true });
    fs.rmSync(cpDirFor(wsDir), { recursive: true, force: true });
    const reset = await request.post(`${fixtureOrigin}/test/reset`);
    expect(reset.ok()).toBe(true);
  });

  test.afterEach(() => {
    try {
      fs.rmSync(cpDirFor(wsDir), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Best-effort Windows cleanup when dev server still releases directory handle
    }
    try {
      fs.rmSync(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Best-effort Windows cleanup
    }
  });

  test("01.06 & R3: live /api/health boot check, multi-turn preview with diff, cancel leaves disk/history intact, confirm restores bytes and persists across reload", async ({ page, request }) => {
    const healthRes = await request.get(`${appOrigin}/api/health`);
    expect(healthRes.ok()).toBe(true);
    const health = await healthRes.json();
    expect(health.ok).toBe(true);
    expect(health.checkpointRecovery).toMatchObject({
      pid: expect.any(Number),
      ranAt: expect.any(String),
      workspacesScanned: expect.any(Number),
      checked: expect.any(Number),
      recoveredCommitted: expect.any(Number),
      recoveredFailed: expect.any(Number),
      flaggedUnknown: expect.any(Number),
    });

    const existingFile = path.join(wsDir, "existing.txt");
    const createdFile = path.join(wsDir, "created.txt");
    const existingBefore = Buffer.from("line-one\r\nline-two\r\n", "utf8");
    const existingAfter = Buffer.from("line-one\r\nline-two-edited\r\n", "utf8");
    const createdV1 = Buffer.from("created-v1\n", "utf8");
    const createdV2 = Buffer.from("created-v2\n", "utf8");
    fs.writeFileSync(existingFile, existingAfter);
    fs.writeFileSync(createdFile, createdV2);

    writeV2Checkpoint({
      cwd: wsDir,
      checkpointId: "cp_turn1",
      convId: conversationId,
      userMessageId: "u-turn-1",
      createdAt: "2026-01-01T00:00:01.000Z",
      entries: [{ targetPath: createdFile, operation: "create", beforeContent: null, afterContent: createdV1 }],
    });
    writeV2Checkpoint({
      cwd: wsDir,
      checkpointId: "cp_turn2",
      convId: conversationId,
      userMessageId: "u-turn-2",
      createdAt: "2026-01-01T00:00:02.000Z",
      entries: [
        { targetPath: createdFile, operation: "edit", beforeContent: createdV1, afterContent: createdV2 },
        { targetPath: existingFile, operation: "edit", beforeContent: existingBefore, afterContent: existingAfter },
      ],
    });

    await seedFixture(request, "Undo R3 Flow", [
      { id: "u-turn-1", conversation_id: conversationId, role: "user", content: "Create new file", tool_calls: null, model_used: null, created_at: "2026-01-01T00:00:01.000Z" },
      { id: "a-turn-1", conversation_id: conversationId, role: "assistant", content: "Created file.", tool_calls: [{ id: "tc1", kind: "write_file", path: createdFile, originalContent: "", proposedContent: "created-v1\n", status: "applied" }], model_used: "fixture", created_at: "2026-01-01T00:00:01.500Z" },
      { id: "u-turn-2", conversation_id: conversationId, role: "user", content: "Edit both files", tool_calls: null, model_used: null, created_at: "2026-01-01T00:00:02.000Z" },
      { id: "a-turn-2", conversation_id: conversationId, role: "assistant", content: "Edited both.", tool_calls: [{ id: "tc2", kind: "write_file", path: existingFile, originalContent: existingBefore.toString("utf8"), proposedContent: existingAfter.toString("utf8"), status: "applied" }], model_used: "fixture", created_at: "2026-01-01T00:00:02.500Z" },
    ]);

    const { externalRequests } = await setupBrowserSession(page, wsDir);
    await page.goto("/app?desktopReady=1");
    const convLoadPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${conversationId}`) && res.request().method() === "GET"
    );
    await page.getByText("Undo R3 Flow").first().click();
    expect((await convLoadPromise).status()).toBe(200);
    await expect(page.getByText("Create new file")).toBeVisible({ timeout: 20_000 });

    const previewResponsePromise = page.waitForResponse(
      (res) => res.url().includes(`/api/conversations/${conversationId}/actions`) && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Undo to this point" }).first().click();
    const previewRes = await previewResponsePromise;
    expect(previewRes.status()).toBe(200);
    const previewBody = await previewRes.json();
    expect(previewBody.summary).toMatchObject({ restore: 1, delete: 1, conflict: 0 });

    await expect(page.getByRole("heading", { name: "Undo to this point?" })).toBeVisible();
    await expect(page.getByText("Akan dipulihkan (1)")).toBeVisible();
    await expect(page.getByText("Akan dihapus (1)")).toBeVisible();
    await page.getByRole("button", { name: /existing\.txt.*Akan dipulihkan/ }).click();
    await expect(page.getByText(/-line-two-edited/)).toBeVisible();

    // Cancel must not mutate disk or DB messages
    await page.getByRole("button", { name: "Batal" }).click();
    await expect(page.getByRole("heading", { name: "Undo to this point?" })).toHaveCount(0);
    expect(fs.readFileSync(existingFile)).toEqual(existingAfter);
    expect(fs.readFileSync(createdFile)).toEqual(createdV2);
    const stateAfterCancel = await (await request.get(`${fixtureOrigin}/test/state`)).json();
    expect(stateAfterCancel.deleteLog).toHaveLength(0);
    expect(stateAfterCancel.messages).toHaveLength(4);

    // Reopen and confirm Undo
    await page.getByRole("button", { name: "Undo to this point" }).first().click();
    await expect(page.getByText("Akan dihapus (1)")).toBeVisible();
    const applyResponsePromise = page.waitForResponse(
      (res) => res.url().includes(`/api/conversations/${conversationId}/actions`) && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Undo to this point" }).last().click();
    const applyRes = await applyResponsePromise;
    expect(applyRes.status()).toBe(200);
    const applyBody = await applyRes.json();
    expect(applyBody.fileRollbackStatus).toBe("completed");

    await expect(page.getByPlaceholder("Ask anything...")).toHaveValue("Create new file");
    expect(fs.existsSync(createdFile)).toBe(false);
    expect(fs.readFileSync(existingFile)).toEqual(existingBefore);

    // Reload browser and confirm rewound messages remain deleted
    await page.reload();
    const reloadConvPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${conversationId}`) && res.request().method() === "GET"
    );
    await page.getByText("Undo R3 Flow").first().click();
    expect((await reloadConvPromise).status()).toBe(200);
    await expect(page.getByText("Create new file")).toHaveCount(0);
    const stateAfterReload = await (await request.get(`${fixtureOrigin}/test/state`)).json();
    expect(stateAfterReload.messages).toHaveLength(0);
    expect(stateAfterReload.deleteLog).toHaveLength(1);
    expect(externalRequests).toEqual([]);
  });

  test("01.07 & R4 & T02: scope change returns HTTP 409 without mutating messages/files, refresh reloads scope, and explicit per-file force saves conflict backup", async ({ page, request }) => {
    const fileA = path.join(wsDir, "a.txt");
    const fileLate = path.join(wsDir, "late.txt");
    const fileConflict = path.join(wsDir, "conflict.txt");
    fs.writeFileSync(fileA, "a-after\n");
    fs.writeFileSync(fileLate, "late-after\n");
    fs.writeFileSync(fileConflict, "user-manual-override\n");

    writeV2Checkpoint({
      cwd: wsDir,
      checkpointId: "cp_r4_e2e",
      convId: conversationId,
      userMessageId: "u-r4-1",
      createdAt: "2026-01-01T00:00:01.000Z",
      entries: [
        { targetPath: fileA, operation: "edit", beforeContent: Buffer.from("a-before\n"), afterContent: Buffer.from("a-after\n") },
        { targetPath: fileConflict, operation: "edit", beforeContent: Buffer.from("conflict-before\n"), afterContent: Buffer.from("conflict-agent\n") },
      ],
    });

    await seedFixture(request, "Undo R4 Scope Guard", [
      { id: "u-r4-1", conversation_id: conversationId, role: "user", content: "Edit files safely", tool_calls: null, model_used: null, created_at: "2026-01-01T00:00:01.000Z" },
      { id: "a-r4-1", conversation_id: conversationId, role: "assistant", content: "Updated files.", tool_calls: [{ id: "tc-r4", kind: "write_file", path: fileA, originalContent: "a-before\n", proposedContent: "a-after\n", status: "applied" }], model_used: "fixture", created_at: "2026-01-01T00:00:01.500Z" },
    ]);

    const { externalRequests } = await setupBrowserSession(page, wsDir);
    await page.goto("/app?desktopReady=1");
    const convLoadPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${conversationId}`) && res.request().method() === "GET"
    );
    await page.getByText("Undo R4 Scope Guard").first().click();
    expect((await convLoadPromise).status()).toBe(200);
    await expect(page.getByText("Edit files safely")).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: "Undo to this point" }).first().click();
    await expect(page.getByText("Akan dipulihkan (1)")).toBeVisible();
    await expect(page.getByText("Konflik & perlu ditinjau (1)")).toBeVisible();
    await expect(page.getByText("Pertahankan versi sekarang (bawaan aman)")).toBeVisible();

    // Mutate checkpoint scope on disk while dialog is open (add late.txt)
    writeV2Checkpoint({
      cwd: wsDir,
      checkpointId: "cp_r4_e2e",
      convId: conversationId,
      userMessageId: "u-r4-1",
      createdAt: "2026-01-01T00:00:01.000Z",
      entries: [
        { targetPath: fileA, operation: "edit", beforeContent: Buffer.from("a-before\n"), afterContent: Buffer.from("a-after\n") },
        { targetPath: fileConflict, operation: "edit", beforeContent: Buffer.from("conflict-before\n"), afterContent: Buffer.from("conflict-agent\n") },
        { targetPath: fileLate, operation: "edit", beforeContent: Buffer.from("late-before\n"), afterContent: Buffer.from("late-after\n") },
      ],
    });

    const staleApplyPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/conversations/${conversationId}/actions`) && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Undo to this point" }).last().click();
    const staleRes = await staleApplyPromise;
    expect(staleRes.status()).toBe(409);

    await expect(page.getByText(/Cakupan file atau pesan berubah sejak pratinjau/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Muat ulang pratinjau" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo chat saja" })).toBeVisible();
    expect(fs.readFileSync(fileA, "utf8")).toBe("a-after\n");
    expect(fs.readFileSync(fileLate, "utf8")).toBe("late-after\n");
    const stateAfter409 = await (await request.get(`${fixtureOrigin}/test/state`)).json();
    expect(stateAfter409.deleteLog).toHaveLength(0);
    expect(stateAfter409.messages).toHaveLength(2);

    // Reload preview -> now sees both a.txt and late.txt + conflict.txt
    await page.getByRole("button", { name: "Muat ulang pratinjau" }).click();
    await expect(page.getByText("Akan dipulihkan (2)")).toBeVisible();
    await expect(page.getByText("late.txt")).toBeVisible();

    // Opt in explicitly to force-restore conflict.txt (must save manual backup first)
    await page.getByText("Pertahankan versi sekarang (bawaan aman)").click();
    await expect(page.getByText("Paksa pulihkan (versi sekarang disimpan ke cadangan)")).toBeVisible();

    const forceApplyPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/conversations/${conversationId}/actions`) && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Undo to this point" }).last().click();
    const forceRes = await forceApplyPromise;
    expect(forceRes.status()).toBe(200);
    const forceBody = await forceRes.json();
    expect(forceBody.backupPaths).toHaveLength(1);
    expect(fs.readFileSync(forceBody.backupPaths[0], "utf8")).toBe("user-manual-override\n");
    expect(fs.readFileSync(fileConflict, "utf8")).toBe("conflict-before\n");
    expect(fs.readFileSync(fileA, "utf8")).toBe("a-before\n");
    expect(fs.readFileSync(fileLate, "utf8")).toBe("late-before\n");
    expect(externalRequests).toEqual([]);
  });

  test("01.09: duplicate identical prompts resolve exact ID/messageIndex, report conflict counts, and failed preview offers retry + Undo chat saja", async ({ page, request }) => {
    const cleanFile = path.join(wsDir, "clean.txt");
    const conflictFile = path.join(wsDir, "manual.txt");
    fs.writeFileSync(cleanFile, "clean-after\n");
    fs.writeFileSync(conflictFile, "manual-keep-me\n");

    writeV2Checkpoint({
      cwd: wsDir,
      checkpointId: "cp_dup_1",
      convId: conversationId,
      userMessageId: "dup-u1",
      createdAt: "2026-01-01T00:00:01.000Z",
      entries: [{ targetPath: cleanFile, operation: "edit", beforeContent: Buffer.from("clean-before\n"), afterContent: Buffer.from("clean-after\n") }],
    });
    writeV2Checkpoint({
      cwd: wsDir,
      checkpointId: "cp_dup_2",
      convId: conversationId,
      userMessageId: "dup-u2",
      createdAt: "2026-01-01T00:00:02.000Z",
      entries: [{ targetPath: conflictFile, operation: "edit", beforeContent: Buffer.from("manual-before\n"), afterContent: Buffer.from("manual-agent\n") }],
    });

    await seedFixture(request, "Duplicate Prompts Flow", [
      { id: "dup-u1", conversation_id: conversationId, role: "user", content: "Same prompt text", tool_calls: null, model_used: null, created_at: "2026-01-01T00:00:01.000Z" },
      { id: "dup-a1", conversation_id: conversationId, role: "assistant", content: "First reply.", tool_calls: [{ id: "tc-d1", kind: "write_file", path: cleanFile, originalContent: "clean-before\n", proposedContent: "clean-after\n", status: "applied" }], model_used: "fixture", created_at: "2026-01-01T00:00:01.500Z" },
      { id: "dup-u2", conversation_id: conversationId, role: "user", content: "Same prompt text", tool_calls: null, model_used: null, created_at: "2026-01-01T00:00:02.000Z" },
      { id: "dup-a2", conversation_id: conversationId, role: "assistant", content: "Second reply.", tool_calls: [{ id: "tc-d2", kind: "write_file", path: conflictFile, originalContent: "manual-before\n", proposedContent: "manual-agent\n", status: "applied" }], model_used: "fixture", created_at: "2026-01-01T00:00:02.500Z" },
    ]);

    const { externalRequests } = await setupBrowserSession(page, wsDir);
    await page.goto("/app?desktopReady=1");
    const convLoadPromise = page.waitForResponse(
      (res) => res.url().endsWith(`/api/conversations/${conversationId}`) && res.request().method() === "GET"
    );
    await page.getByText("Duplicate Prompts Flow").first().click();
    expect((await convLoadPromise).status()).toBe(200);
    await expect(page.getByText("Second reply.")).toBeVisible({ timeout: 20_000 });

    // First click Undo on the FIRST duplicate prompt -> verify exact messageId/messageIndex
    const previewPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/conversations/${conversationId}/actions`) && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Undo to this point" }).first().click();
    const previewRes = await previewPromise;
    expect(previewRes.status()).toBe(200);
    const previewData = await previewRes.json();
    expect(previewData.resolvedMessageId).toBe("dup-u1");
    expect(previewData.resolvedMessageIndex).toBe(0);
    expect(previewData.summary).toMatchObject({ restore: 1, conflict: 1 });

    // Confirm without force -> clean restored, conflicted preserved, partial status reported
    const applyPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/conversations/${conversationId}/actions`) && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Undo to this point" }).last().click();
    const applyRes = await applyPromise;
    expect(applyRes.status()).toBe(200);
    const applyData = await applyRes.json();
    expect(applyData.fileRollbackStatus).toBe("partial");
    expect(applyData.restoredFiles).toEqual([path.resolve(cleanFile)]);
    expect(applyData.conflictFiles).toEqual([path.resolve(conflictFile)]);
    expect(fs.readFileSync(cleanFile, "utf8")).toBe("clean-before\n");
    expect(fs.readFileSync(conflictFile, "utf8")).toBe("manual-keep-me\n");

    // Now test preview failure -> confirm disabled -> "Undo chat saja" keeps disk untouched across reload
    fs.writeFileSync(cleanFile, "keep-disk-untouched\n");
    await seedFixture(request, "Preview Error Flow", [
      { id: "pe-u1", conversation_id: conversationId, role: "user", content: "Prompt during preview error", tool_calls: null, model_used: null, created_at: "2026-01-01T00:00:01.000Z" },
      { id: "pe-a1", conversation_id: conversationId, role: "assistant", content: "Reply.", tool_calls: [{ id: "tc-pe", kind: "write_file", path: cleanFile, originalContent: "x", proposedContent: "y", status: "applied" }], model_used: "fixture", created_at: "2026-01-01T00:00:01.500Z" },
    ]);

    let failOnce = true;
    await page.route(`**/api/conversations/${conversationId}/actions`, async (route) => {
      const body = route.request().postDataJSON() as { action?: string } | null;
      if (failOnce && body?.action === "undo_preview") {
        failOnce = false;
        return route.fulfill({ status: 500, json: { ok: false, error: "Simulated preview outage" } });
      }
      return route.continue();
    });

    await page.goto("/app?desktopReady=1");
    await page.getByText("Preview Error Flow").first().click();
    await expect(page.getByText("Prompt during preview error")).toBeVisible();
    await page.getByRole("button", { name: "Undo to this point" }).first().click();

    await expect(page.getByText(/Pratinjau tidak tersedia: Simulated preview outage/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Muat ulang pratinjau" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo to this point" }).last()).toBeDisabled();

    const chatOnlyPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/conversations/${conversationId}/actions`) && res.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Undo chat saja" }).click();
    const chatOnlyRes = await chatOnlyPromise;
    expect(chatOnlyRes.status()).toBe(200);
    const chatOnlyData = await chatOnlyRes.json();
    expect(chatOnlyData.fileRollbackStatus).toBeNull();
    expect(fs.readFileSync(cleanFile, "utf8")).toBe("keep-disk-untouched\n");

    await page.reload();
    await page.getByText("Preview Error Flow").first().click();
    await expect(page.getByText("Prompt during preview error")).toHaveCount(0);
    expect(fs.readFileSync(cleanFile, "utf8")).toBe("keep-disk-untouched\n");
    expect(externalRequests).toEqual([]);
  });
});
