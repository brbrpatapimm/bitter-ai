import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as undoConversation } from "@/app/api/conversations/[id]/actions/route";
import {
  completeFileCheckpointSnapshot,
  ensureTurnCheckpoint,
  recordFileCheckpointSnapshot,
  rollbackConversationCheckpoints,
  rollbackToCheckpoint,
} from "@/lib/checkpoints";

let tempDir: string;
let cwd: string;
let baseDataDir: string;
const chatA = { conversationId: "chat-a", userMessageId: "message-a" };
const chatB = { conversationId: "chat-b", userMessageId: "message-b" };

const { resolveAuth } = vi.hoisted(() => ({ resolveAuth: vi.fn() }));
vi.mock("@/lib/auth", () => ({ resolveAuth }));
vi.mock("@/lib/cli-provider-compat", () => ({
  invalidateAcpSessionForConversation: async () => true,
}));
vi.mock("@/lib/llm", () => ({ fetchLiveModels: vi.fn(), getClientForModel: vi.fn() }));
vi.mock("@/lib/local-fs", () => ({ isLocalDesktopRuntime: () => true }));
vi.mock("@/lib/local-sessions", () => ({ truncateLocalSessionMessages: vi.fn() }));
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => baseDataDir }));

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "bitter-chat-checkpoints-"));
  cwd = path.join(tempDir, "workspace");
  baseDataDir = path.join(tempDir, "state");
  await fs.mkdir(cwd);
});

afterEach(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

async function writeAndCommit(opts: {
  checkpointId: string;
  cwd: string;
  targetPath: string;
  content: string;
  owner?: { conversationId: string; userMessageId: string; workspaceCwd?: string };
}) {
  const snap = await recordFileCheckpointSnapshot({
    cwd: opts.cwd,
    baseDataDir,
    checkpointId: opts.checkpointId,
    targetPath: opts.targetPath,
    owner: opts.owner,
  });
  await fs.writeFile(opts.targetPath, opts.content);
  await completeFileCheckpointSnapshot({
    cwd: opts.cwd,
    baseDataDir,
    checkpointId: opts.checkpointId,
    targetPath: opts.targetPath,
    owner: opts.owner,
  });
  return snap;
}

describe("conversation checkpoint rollback", () => {
  it("restores only removed turns and preserves a newer edit from a second chat on the same file", async () => {
    const shared = path.join(cwd, "shared.txt");
    const own = path.join(cwd, "own.txt");
    const other = path.join(cwd, "other.txt");
    const legacy = path.join(cwd, "legacy.txt");
    const kept = path.join(cwd, "kept.txt");
    await fs.writeFile(shared, "original");
    await fs.writeFile(own, "original");
    const checkpointA = { cwd, checkpointId: "cp_chat_a", owner: chatA };
    const checkpointB = { cwd, checkpointId: "cp_chat_b", owner: chatB };
    await ensureTurnCheckpoint({ ...checkpointA, baseDataDir });
    await writeAndCommit({ ...checkpointA, targetPath: shared, content: "chat A" });
    await writeAndCommit({ ...checkpointA, targetPath: own, content: "chat A" });
    await writeAndCommit({ ...checkpointB, targetPath: shared, content: "chat B" });
    await writeAndCommit({ ...checkpointB, targetPath: other, content: "chat B" });
    await writeAndCommit({ cwd, checkpointId: "cp_legacy", targetPath: legacy, content: "legacy" });
    await writeAndCommit({
      cwd,
      checkpointId: "cp_kept",
      targetPath: kept,
      content: "kept A",
      owner: { ...chatA, userMessageId: "kept-a" },
    });

    const rb = await rollbackConversationCheckpoints({
      cwd,
      baseDataDir,
      conversationId: chatA.conversationId,
      removedMessageIds: new Set([chatA.userMessageId]),
      keptMessageIds: new Set(["kept-a"]),
    });
    expect(rb).toMatchObject({
      rolledBackCheckpoints: 1,
      matchedCheckpoints: 1,
      restoredFiles: [own],
      deletedFiles: [],
      skippedFiles: [shared],
      conflictFiles: [shared],
      failedFiles: [],
      status: "partial",
    });
    expect(await fs.readFile(own, "utf8")).toBe("original");
    expect(await fs.readFile(shared, "utf8")).toBe("chat B");
    expect(await fs.readFile(other, "utf8")).toBe("chat B");
    expect(await fs.readFile(legacy, "utf8")).toBe("legacy");
    expect(await fs.readFile(kept, "utf8")).toBe("kept A");
    expect((await rollbackToCheckpoint({ cwd, baseDataDir, checkpointId: "cp_legacy" })).deleted).toEqual([legacy]);
  });

  it("can rewind again after removing a later turn that edited the same file", async () => {
    const targetPath = path.join(cwd, "repeated.txt");
    const laterId = "message-a-next";
    await writeAndCommit({ cwd, targetPath, checkpointId: "cp_first", owner: chatA, content: "first turn" });
    await writeAndCommit({
      cwd,
      targetPath,
      checkpointId: "cp_next",
      owner: { ...chatA, userMessageId: laterId },
      content: "second turn",
    });

    const scope = { cwd, baseDataDir, conversationId: chatA.conversationId };
    expect((await rollbackConversationCheckpoints({
      ...scope, removedMessageIds: new Set([laterId]), keptMessageIds: new Set([chatA.userMessageId]),
    })).restoredFiles).toEqual([targetPath]);
    expect(await fs.readFile(targetPath, "utf8")).toBe("first turn");
    expect((await rollbackConversationCheckpoints({
      ...scope, removedMessageIds: new Set([chatA.userMessageId]), keptMessageIds: new Set(),
    })).deletedFiles).toEqual([targetPath]);
    await expect(fs.stat(targetPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects claiming a foreign edit and preserves the foreign turn's later write", async () => {
    const targetPath = path.join(cwd, "shared.txt");
    await fs.writeFile(targetPath, "original");
    const foreign = { cwd, baseDataDir, targetPath, checkpointId: "cp_foreign", owner: chatB };
    await writeAndCommit({ cwd, targetPath, checkpointId: "cp_foreign", owner: chatB, content: "chat B first edit" });
    await writeAndCommit({ cwd, targetPath, checkpointId: "cp_local", owner: chatA, content: "chat A edit" });
    expect(await recordFileCheckpointSnapshot(foreign)).toMatchObject({
      recorded: false,
      reason: "concurrent_external_edit",
    });
    await fs.writeFile(targetPath, "chat B second edit");
    const rollback = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: chatA.conversationId,
      removedMessageIds: new Set([chatA.userMessageId]), keptMessageIds: new Set(),
    });
    expect(rollback.skippedFiles).toEqual([targetPath]);
    expect(rollback.conflictFiles).toEqual([targetPath]);
    expect(await fs.readFile(targetPath, "utf8")).toBe("chat B second edit");
  });

  it("skips legacy v1 checkpoints without afterHash unless explicitly allowed", async () => {
    const targetPath = path.join(cwd, "v1.txt");
    await fs.writeFile(targetPath, "manual-after-v1");
    const crypto = await import("node:crypto");
    const hash = crypto.createHash("sha1").update(path.resolve(cwd).toLowerCase()).digest("hex").slice(0, 12);
    const cpDir = path.join(baseDataDir, "checkpoints", hash);
    await fs.mkdir(cpDir, { recursive: true });
    await fs.writeFile(path.join(cpDir, "cp_v1.json"), JSON.stringify({
      id: "cp_v1",
      cwd: path.resolve(cwd),
      createdAt: new Date().toISOString(),
      label: "Legacy v1 checkpoint",
      owner: chatA,
      files: [{ targetPath, existedBefore: true, previousContent: "v1-original" }],
    }));

    const skipped = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: chatA.conversationId,
      removedMessageIds: new Set([chatA.userMessageId]), keptMessageIds: new Set(),
    });
    expect(skipped.skippedFiles).toEqual([targetPath]);
    expect(skipped.skippedDetails[0]?.category).toBe("legacy_unverified");
    expect(skipped.status).toBe("conflict");
    expect(await fs.readFile(targetPath, "utf8")).toBe("manual-after-v1");

    const explicit = await rollbackToCheckpoint({ cwd, baseDataDir, checkpointId: "cp_v1", allowLegacy: true });
    expect(explicit.restored).toEqual([targetPath]);
    expect(await fs.readFile(targetPath, "utf8")).toBe("v1-original");
  });

  it("rewinds the selected duplicate prompt via the conversation action endpoint", async () => {
    const targetPath = path.join(cwd, "nested", "created.txt");
    const nested = path.dirname(targetPath);
    await fs.mkdir(nested);
    await writeAndCommit({
      cwd: nested,
      targetPath,
      checkpointId: "cp_nested",
      owner: { ...chatA, workspaceCwd: cwd },
      content: "chat A",
    });
    const messages = [
      { id: chatA.userMessageId, role: "user", content: "Duplicate prompt" },
      { id: "next-message", role: "user", content: "Duplicate prompt" },
    ];
    const deleteMessages = vi.fn().mockResolvedValue({ error: null });
    resolveAuth.mockResolvedValue({
      userId: "user",
      db: {
        from: (table: string) => table === "messages"
          ? {
            select: () => ({ eq: () => ({ order: async () => ({ data: messages }) }) }),
            delete: () => ({ eq: () => ({ in: deleteMessages }) }),
          }
          : {
            select: () => ({ eq: () => ({ eq: () => ({
              maybeSingle: async () => ({ data: { id: chatA.conversationId } }),
            }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          },
      },
    });
    const response = await undoConversation(new Request("http://localhost/api/conversations/chat-a/actions", {
      method: "POST",
      body: JSON.stringify({
        action: "undo_to_point",
        messageId: "local_optimistic",
        messageContent: "Duplicate prompt",
        messageIndex: 0,
        rollbackFiles: true,
        localCwd: cwd,
      }),
    }), { params: Promise.resolve({ id: chatA.conversationId }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true, removedCount: 2, deletedFiles: [targetPath], fileRollbackStatus: "completed",
    });
    expect(deleteMessages).toHaveBeenCalledWith("id", [chatA.userMessageId, "next-message"]);
    await expect(fs.stat(targetPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("R4 API: rejects undo_to_point with HTTP 409 before mutating messages or files when scope changes after undo_preview", async () => {
    const firstFile = path.join(cwd, "first.txt");
    const lateFile = path.join(cwd, "late.txt");
    await writeAndCommit({ cwd, targetPath: firstFile, checkpointId: "cp_r4_api", owner: chatA, content: "one" });

    const messages = [
      { id: chatA.userMessageId, role: "user", content: "Duplicate prompt" },
      { id: "next-message", role: "user", content: "Duplicate prompt" },
    ];
    const deleteMessages = vi.fn().mockResolvedValue({ error: null });
    resolveAuth.mockResolvedValue({
      userId: "user",
      db: {
        from: (table: string) => table === "messages"
          ? {
            select: () => ({ eq: () => ({ order: async () => ({ data: messages }) }) }),
            delete: () => ({ eq: () => ({ in: deleteMessages }) }),
          }
          : {
            select: () => ({ eq: () => ({ eq: () => ({
              maybeSingle: async () => ({ data: { id: chatA.conversationId } }),
            }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
          },
      },
    });

    const prevRes = await undoConversation(new Request("http://localhost/api/conversations/chat-a/actions", {
      method: "POST",
      body: JSON.stringify({
        action: "undo_preview",
        messageId: "local_opt",
        messageContent: "Duplicate prompt",
        messageIndex: 0,
        localCwd: cwd,
      }),
    }), { params: Promise.resolve({ id: chatA.conversationId }) });
    expect(prevRes.status).toBe(200);
    const previewJson = await prevRes.json();
    expect(previewJson.resolvedMessageId).toBe(chatA.userMessageId);
    expect(previewJson.entries.map((e: { targetPath: string }) => e.targetPath)).toEqual([firstFile]);

    // Add late.txt to the same turn AFTER preview
    await writeAndCommit({ cwd, targetPath: lateFile, checkpointId: "cp_r4_api", owner: chatA, content: "two" });

    const applyRes = await undoConversation(new Request("http://localhost/api/conversations/chat-a/actions", {
      method: "POST",
      body: JSON.stringify({
        action: "undo_to_point",
        messageId: "local_opt",
        messageContent: "Duplicate prompt",
        messageIndex: 0,
        rollbackFiles: true,
        localCwd: cwd,
        previewHashes: previewJson.previewHashes,
        previewScope: previewJson.previewScope,
      }),
    }), { params: Promise.resolve({ id: chatA.conversationId }) });
    expect(applyRes.status).toBe(409);
    const applyJson = await applyRes.json();
    expect(applyJson).toMatchObject({ ok: false, scopeChanged: true, requiresFreshPreview: true });
    expect(deleteMessages).not.toHaveBeenCalled();
    expect(await fs.readFile(firstFile, "utf8")).toBe("one");
    expect(await fs.readFile(lateFile, "utf8")).toBe("two");
  });
});
