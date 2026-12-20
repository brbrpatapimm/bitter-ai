// Reproduction test from BITTER-AI-ROADMAP.md (Stage 01 — Undo & Checkpoint)
import { test, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ensureTurnCheckpoint,
  recordFileCheckpointSnapshot,
  rollbackConversationCheckpoints,
} from "@/lib/checkpoints";

test("Undo preserves a later manual edit", async ({ onTestFinished }) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-undo-review-"));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "workspace");
  fs.mkdirSync(cwd);
  const targetPath = path.join(cwd, "note.txt");
  const baseDataDir = path.join(root, "state");
  const owner = { conversationId: "chat-a", userMessageId: "message-a" };
  const cp = { cwd, baseDataDir, checkpointId: "cp_chat_a", owner };
  fs.writeFileSync(targetPath, "original");
  await ensureTurnCheckpoint(cp);
  const snapshot = await recordFileCheckpointSnapshot({ ...cp, targetPath });
  expect(snapshot.recorded).toBe(true);
  fs.writeFileSync(targetPath, "agent");
  fs.writeFileSync(targetPath, "manual edit");
  await rollbackConversationCheckpoints({
    cwd,
    baseDataDir,
    conversationId: owner.conversationId,
    removedMessageIds: new Set([owner.userMessageId]),
    keptMessageIds: new Set<string>(),
  });
  expect(fs.readFileSync(targetPath, "utf8")).toBe("manual edit");
});
