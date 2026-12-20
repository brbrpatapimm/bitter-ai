import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CHECKPOINTS_PER_WORKSPACE,
  MAX_SNAPSHOT_BYTES,
  completeFileCheckpointSnapshot,
  ensureTurnCheckpoint,
  getWorkspaceCheckpointRetention,
  listWorkspaceCheckpoints,
  markFileCheckpointFailed,
  previewConversationRollback,
  recordFileCheckpointSnapshot,
  recoverIncompleteCheckpoints,
  rollbackConversationCheckpoints,
  rollbackToCheckpoint,
} from "@/lib/checkpoints";
import { writeFileAtomicBuffer } from "@/lib/local-fs/atomic-write";
import { handleEditFile } from "@/lib/chat/tools/edit-file-tool";
import { handleWriteFile } from "@/lib/chat/tools/write-file-tool";
import { executeSubagentToolCall } from "@/lib/subagents/tool-executor";
import { applyWinningWorktreeDelta } from "@/lib/tournament/worktree";
import { FileTimeTracker } from "@/lib/code-intel/file-time";
import { FileReadDedupCache } from "@/lib/efficiency-engine";
import type { ToolExecutionContext } from "@/lib/chat/tools/context";

let root: string;
let cwd: string;
let baseDataDir: string;

vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => baseDataDir }));
vi.mock("@/lib/lsp-diagnostics", () => ({
  getFileDiagnostics: async () => ({ diagnostics: [], summary: "" }),
  invalidateDiagnosticsCache: () => {},
}));
vi.mock("@/lib/code-graph", () => ({ reindexFileInCodeGraph: () => {} }));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-cp-safety-"));
  cwd = path.join(root, "workspace");
  baseDataDir = path.join(root, "state");
  fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function createToolContext(opts: { checkpointId: string; owner: { conversationId: string; userMessageId: string }; args: Record<string, unknown>; fileTimeTracker?: FileTimeTracker }) {
  const chatMessages: ToolExecutionContext["chatMessages"] = [];
  const toolTurn: ToolExecutionContext["toolTurn"] = {
    currentPlanSteps: [],
    turnEmittedInteractivePlan: false,
    assistantText: "",
    currentLocalCwd: cwd,
    hadDeepResearch: false,
    modelUsed: "test-model",
    verification: { status: "skipped", reason: "test" },
    unrecoveredLoopBreaker: false,
    unrecoveredStuckDetector: false,
    unrecoveredTestStuckDetector: false,
    hadFileEdits: false,
    consecutivePostEditTestFailures: 0,
    tournamentEscalationSuggested: false,
    hadDesktopControl: false,
    lastDesktopAction: undefined,
    hadMouseOrTypeAction: false,
  };
  const ctx: ToolExecutionContext = {
    args: opts.args,
    message: "Update file",
    canUseLocalFs: true,
    chatMessages,
    call: { id: "call-1", type: "function", function: { name: "edit_file", arguments: "{}" } },
    send: () => {},
    fileTimeTracker: opts.fileTimeTracker ?? new FileTimeTracker(),
    turnCheckpointId: opts.checkpointId,
    checkpointOwner: opts.owner,
    cleanPreviewCounts: new Map(),
    fileReadDedupCache: new FileReadDedupCache(),
    collectedToolItems: [],
    toolsUsed: [],
    strategyTracker: { record: () => null },
    pendingSystemNudges: [],
    writeFileCountByPath: new Map(),
    fileMap: new Map(),
    auth: { userId: "u1", db: {} as ToolExecutionContext["auth"]["db"] },
    activeWorkspaceId: "ws-1",
    toolTurn,
  } as unknown as ToolExecutionContext;
  return { ctx, chatMessages, toolTurn };
}

function cpDirFor(workspace: string): string {
  const h = crypto.createHash("sha1").update(path.resolve(workspace).toLowerCase()).digest("hex").slice(0, 12);
  return path.join(baseDataDir, "checkpoints", h);
}

describe("Stage 01 — checkpoint safety matrix", () => {
  it("positive control: committed agent edit reverts byte-for-byte (including BOM, CRLF, and binary)", async () => {
    const file = path.join(cwd, "bom-crlf.bin");
    const original = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("line1\r\nline2\r\n\0\xff")]);
    fs.writeFileSync(file, original);
    const owner = { conversationId: "c1", userMessageId: "m1" };
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_bom", owner, targetPath: file });
    fs.writeFileSync(file, Buffer.from("agent-modified"));
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_bom", owner, targetPath: file });

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
    });
    expect(rb.status).toBe("completed");
    expect(rb.restoredFiles).toEqual([file]);
    expect(Buffer.compare(fs.readFileSync(file), original)).toBe(0);
  });

  it("preserves manual edit after committed agent write and reports conflict", async () => {
    const file = path.join(cwd, "note.txt");
    fs.writeFileSync(file, "A");
    const owner = { conversationId: "c1", userMessageId: "m1" };
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_conf", owner, targetPath: file });
    fs.writeFileSync(file, "B");
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_conf", owner, targetPath: file });
    fs.writeFileSync(file, "C");

    const preview = await previewConversationRollback({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
    });
    expect(preview.summary.conflict).toBe(1);
    expect(preview.entries[0]?.diffPreview).toContain("-C");
    expect(preview.entries[0]?.diffPreview).toContain("+A");

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
      previewHashes: preview.previewHashes,
    });
    expect(rb.status).toBe("conflict");
    expect(rb.conflictFiles).toEqual([file]);
    expect(rb.restoredFiles).toEqual([]);
    expect(fs.readFileSync(file, "utf8")).toBe("C");
  });

  it("deletes untouched agent-created file, preserves modified created file, and distinguishes empty file from missing", async () => {
    const untouched = path.join(cwd, "new-untouched.txt");
    const modified = path.join(cwd, "new-modified.txt");
    const emptyFile = path.join(cwd, "empty.txt");
    fs.writeFileSync(emptyFile, "");
    const owner = { conversationId: "c1", userMessageId: "m1" };
    for (const [p, data] of [[untouched, "agent"], [modified, "agent"], [emptyFile, "filled"]] as const) {
      await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_mix", owner, targetPath: p });
      fs.writeFileSync(p, data);
      await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_mix", owner, targetPath: p });
    }
    fs.writeFileSync(modified, "user edited created file");

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
    });
    expect(rb.status).toBe("partial");
    expect(fs.existsSync(untouched)).toBe(false);
    expect(fs.readFileSync(modified, "utf8")).toBe("user edited created file");
    expect(fs.existsSync(emptyFile)).toBe(true);
    expect(fs.readFileSync(emptyFile, "utf8")).toBe("");
  });

  it("does not overwrite a deleted file that the user later recreated", async () => {
    const file = path.join(cwd, "deleted-recreated.txt");
    fs.writeFileSync(file, "original");
    const owner = { conversationId: "c1", userMessageId: "m1" };
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_del", owner, targetPath: file, operation: "delete" });
    fs.unlinkSync(file);
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_del", owner, targetPath: file, operation: "delete" });
    fs.writeFileSync(file, "user recreated");

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
    });
    expect(rb.conflictFiles).toEqual([file]);
    expect(rb.skippedDetails[0]?.reason).toBe("deleted_file_recreated");
    expect(fs.readFileSync(file, "utf8")).toBe("user recreated");
  });

  it("enforces exact 512 KiB boundary and blocks 512 KiB + 1 byte", async () => {
    const exactFile = path.join(cwd, "exact.txt");
    const overFile = path.join(cwd, "over.txt");
    fs.writeFileSync(exactFile, Buffer.alloc(MAX_SNAPSHOT_BYTES, "x"));
    fs.writeFileSync(overFile, Buffer.alloc(MAX_SNAPSHOT_BYTES + 1, "x"));
    const owner = { conversationId: "c1", userMessageId: "m1" };

    const exact = await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_size", owner, targetPath: exactFile });
    const over = await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_size", owner, targetPath: overFile });
    expect(exact.recorded).toBe(true);
    expect(over.recorded).toBe(false);
    expect(over.reason).toBe("file_too_large");

    const tracker = new FileTimeTracker();
    tracker.recordRead(overFile);
    const { ctx, chatMessages } = createToolContext({
      checkpointId: "cp_tool_block",
      owner,
      fileTimeTracker: tracker,
      args: { path: overFile, target: "xxx", replacement: "yyy" },
    });
    await handleEditFile(ctx);
    const payload = JSON.parse(String(chatMessages[0]?.content));
    expect(payload.applied).toBe(false);
    expect(payload.checkpointBlocked).toBe(true);
    expect(fs.readFileSync(overFile).length).toBe(MAX_SNAPSHOT_BYTES + 1);
  });

  it("rejects stale previewHashes when disk changes while Undo dialog is open", async () => {
    const file = path.join(cwd, "race.txt");
    fs.writeFileSync(file, "A");
    const owner = { conversationId: "c1", userMessageId: "m1" };
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_race", owner, targetPath: file });
    fs.writeFileSync(file, "B");
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_race", owner, targetPath: file });

    const preview = await previewConversationRollback({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
    });
    fs.writeFileSync(file, "EDITED_WHILE_DIALOG_OPEN");

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
      previewHashes: preview.previewHashes,
      forcePaths: [file],
    });
    expect(rb.conflictFiles).toEqual([file]);
    expect(rb.skippedDetails[0]?.reason).toBe("changed_since_preview");
    expect(fs.readFileSync(file, "utf8")).toBe("EDITED_WHILE_DIALOG_OPEN");
  });

  it("saves conflict backup before explicit force-restore", async () => {
    const file = path.join(cwd, "force.txt");
    fs.writeFileSync(file, "ORIGINAL");
    const owner = { conversationId: "c1", userMessageId: "m1" };
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_force", owner, targetPath: file });
    fs.writeFileSync(file, "AGENT");
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_force", owner, targetPath: file });
    fs.writeFileSync(file, "MANUAL");

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1"]), keptMessageIds: new Set(),
      forcePaths: [file],
    });
    expect(rb.restoredFiles).toEqual([file]);
    expect(rb.backupPaths.length).toBe(1);
    expect(fs.readFileSync(file, "utf8")).toBe("ORIGINAL");
    expect(fs.readFileSync(rb.backupPaths[0]!, "utf8")).toBe("MANUAL");
  });

  it("stops 3-turn chain on conflict instead of skipping over the conflicting turn", async () => {
    const file = path.join(cwd, "chain.txt");
    fs.writeFileSync(file, "v0");
    const turns = [
      { id: "m1", cp: "cp_1", next: "v1" },
      { id: "m2", cp: "cp_2", next: "v2" },
      { id: "m3", cp: "cp_3", next: "v3" },
    ];
    for (const t of turns) {
      const owner = { conversationId: "c1", userMessageId: t.id };
      await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: t.cp, owner, targetPath: file });
      fs.writeFileSync(file, t.next);
      await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: t.cp, owner, targetPath: file });
    }
    fs.writeFileSync(file, "v3-manual");
    const blocked = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1", "m2", "m3"]), keptMessageIds: new Set(),
    });
    expect(blocked.restoredFiles).toEqual([]);
    expect(blocked.conflictFiles).toEqual([file]);
    expect(fs.readFileSync(file, "utf8")).toBe("v3-manual");

    fs.writeFileSync(file, "v3");
    const clean = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c1",
      removedMessageIds: new Set(["m1", "m2", "m3"]), keptMessageIds: new Set(),
    });
    expect(clean.status).toBe("completed");
    expect(fs.readFileSync(file, "utf8")).toBe("v0");
  });

  it("detects corrupt backup blob and refuses unsafe rollback", async () => {
    const file = path.join(cwd, "corrupt.txt");
    fs.writeFileSync(file, "GOOD");
    const owner = { conversationId: "c1", userMessageId: "m1" };
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_corrupt", owner, targetPath: file });
    fs.writeFileSync(file, "AGENT");
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_corrupt", owner, targetPath: file });

    const blobsDir = path.join(cpDirFor(cwd), "blobs");
    const blobName = fs.readdirSync(blobsDir)[0]!;
    fs.writeFileSync(path.join(blobsDir, blobName), "CORRUPTED");

    const rb = await rollbackToCheckpoint({ cwd, baseDataDir, checkpointId: "cp_corrupt" });
    expect(rb.restored).toEqual([]);
    expect(rb.skippedDetails?.[0]?.category).toBe("missing_backup");
    expect(fs.readFileSync(file, "utf8")).toBe("AGENT");
  });

  it("recovers pending checkpoints idempotently across restarts without overwriting unknown edits", async () => {
    const untouched = path.join(cwd, "p-untouched.txt");
    const diverged = path.join(cwd, "p-diverged.txt");
    fs.writeFileSync(untouched, "before1");
    fs.writeFileSync(diverged, "before2");
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_crash", targetPath: untouched });
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_crash", targetPath: diverged });
    fs.writeFileSync(diverged, "partial-or-manual");

    const first = await recoverIncompleteCheckpoints({ cwd, baseDataDir });
    expect(first.checked).toBe(2);
    expect(first.recoveredFailed).toBe(1);
    expect(first.flaggedUnknown).toBe(1);
    expect(fs.readFileSync(diverged, "utf8")).toBe("partial-or-manual");

    const second = await recoverIncompleteCheckpoints({ cwd, baseDataDir });
    expect(second.checked).toBe(0);
    expect(fs.readFileSync(diverged, "utf8")).toBe("partial-or-manual");
  });

  it("protects pending checkpoints during retention pruning", async () => {
    const pendingFile = path.join(cwd, "pending.txt");
    fs.writeFileSync(pendingFile, "keep-me");
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_pending_keep", targetPath: pendingFile });
    for (let i = 0; i < MAX_CHECKPOINTS_PER_WORKSPACE + 3; i += 1) {
      const f = path.join(cwd, `f${i}.txt`);
      fs.writeFileSync(f, "v1");
      await ensureTurnCheckpoint({ cwd, baseDataDir, checkpointId: `cp_turn_${i}` });
      await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: `cp_turn_${i}`, targetPath: f });
      fs.writeFileSync(f, "v2");
      await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: `cp_turn_${i}`, targetPath: f });
    }
    const list = await listWorkspaceCheckpoints(cwd, baseDataDir);
    const retention = await getWorkspaceCheckpointRetention(cwd, baseDataDir);
    expect(retention.protectedCount).toBeGreaterThanOrEqual(1);
    const rawIds = fs.readdirSync(cpDirFor(cwd)).filter((n) => n.endsWith(".json"));
    expect(rawIds).toContain("cp_pending_keep.json");
    expect(list.length).toBeLessThanOrEqual(MAX_CHECKPOINTS_PER_WORKSPACE);
  });

  it("real agent tool paths (edit_file, write_file, sub-agent) record complete v2 hashes and protect manual edits", async () => {
    const owner = { conversationId: "c-real", userMessageId: "m-real" };
    const edited = path.join(cwd, "real-edit.ts");
    const written = path.join(cwd, "real-write.ts");
    const subFile = path.join(cwd, "real-sub.ts");
    fs.writeFileSync(edited, "export const x = 1;\n");

    const tracker = new FileTimeTracker();
    tracker.recordRead(edited);
    const editCall = createToolContext({
      checkpointId: "cp_real_tools",
      owner,
      fileTimeTracker: tracker,
      args: { path: edited, target: "x = 1", replacement: "x = 2" },
    });
    await handleEditFile(editCall.ctx);
    expect(fs.readFileSync(edited, "utf8")).toBe("export const x = 2;\n");

    const writeCall = createToolContext({
      checkpointId: "cp_real_tools",
      owner,
      args: { path: written, content: "export const created = true;\n" },
    });
    await handleWriteFile(writeCall.ctx);
    expect(fs.readFileSync(written, "utf8")).toBe("export const created = true;\n");

    await executeSubagentToolCall("write_file", { path: subFile, content: "export const sub = 1;\n" }, {
      canUseLocalFs: true,
      canWrite: true,
      canVerify: false,
      localCwd: cwd,
      fileMap: new Map(),
      role: "builder",
      subCheckpointId: "cp_real_tools",
      checkpointOwner: owner,
      onFileEdited: () => {},
      onProjectVerified: () => {},
    });
    fs.writeFileSync(written, "manual edit after agent write\n");

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: owner.conversationId,
      removedMessageIds: new Set([owner.userMessageId]), keptMessageIds: new Set(),
    });
    expect(rb.status).toBe("partial");
    expect(fs.readFileSync(edited, "utf8")).toBe("export const x = 1;\n");
    expect(fs.existsSync(subFile)).toBe(false);
    expect(fs.readFileSync(written, "utf8")).toBe("manual edit after agent write\n");
  });

  it("keeps original file intact when atomic replacement fails", async () => {
    const targetDir = path.join(cwd, "dir-collision");
    fs.mkdirSync(targetDir);
    await expect(writeFileAtomicBuffer(targetDir, Buffer.from("boom"))).rejects.toThrow();
    expect(fs.statSync(targetDir).isDirectory()).toBe(true);
    const leftTmp = fs.readdirSync(cwd).filter((n) => n.includes(".bitter-tmp-"));
    expect(leftTmp).toEqual([]);

    const safeFile = path.join(cwd, "safe.txt");
    await fsp.writeFile(safeFile, "KEEP");
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_fail", targetPath: safeFile });
    await markFileCheckpointFailed({ cwd, baseDataDir, checkpointId: "cp_fail", targetPath: safeFile, reason: "simulated_io_error" });
    const rb = await rollbackToCheckpoint({ cwd, baseDataDir, checkpointId: "cp_fail" });
    expect(rb.unchangedFiles).toEqual([safeFile]);
    expect(fs.readFileSync(safeFile, "utf8")).toBe("KEEP");
  });

  it("R1 sibling paths: edit_file, write_file, and tournament detect post-write external edit and do not claim success", async () => {
    const owner = { conversationId: "c-r1", userMessageId: "m-r1" };
    const editTarget = path.join(cwd, "edit-r1.ts");
    const writeTarget = path.join(cwd, "write-r1.ts");
    const tourneyTarget = path.join(cwd, "tourney-r1.ts");
    fs.writeFileSync(editTarget, "export const v = 1;\n");

    const origRename = fs.renameSync;
    const origLink = fs.linkSync;
    const fired = new Set<string>();
    const maybeOverwrite = (to: fs.PathLike) => {
      const dest = String(to);
      if ((dest === editTarget || dest === writeTarget || dest === tourneyTarget) && !fired.has(dest)) {
        fired.add(dest);
        fs.writeFileSync(dest, "EXTERNAL_MANUAL_EDIT");
      }
    };
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      origRename(from, to);
      maybeOverwrite(to);
    });
    const linkSpy = vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
      origLink(from, to);
      maybeOverwrite(to);
    });

    const tracker = new FileTimeTracker();
    tracker.recordRead(editTarget);
    const editCall = createToolContext({
      checkpointId: "cp_r1_edit",
      owner,
      fileTimeTracker: tracker,
      args: { path: editTarget, target: "v = 1", replacement: "v = 2" },
    });
    await handleEditFile(editCall.ctx);
    const editPayload = JSON.parse(String(editCall.chatMessages[0]?.content));
    expect(editPayload.applied).toBe(false);
    expect(editPayload.conflict).toBe(true);

    const writeCall = createToolContext({
      checkpointId: "cp_r1_write",
      owner,
      args: { path: writeTarget, content: "agent-write" },
    });
    await handleWriteFile(writeCall.ctx);
    const writePayload = JSON.parse(String(writeCall.chatMessages[0]?.content));
    expect(writePayload.applied).toBe(false);

    const applied = await applyWinningWorktreeDelta({
      winnerDelta: {
        changedFiles: ["tourney-r1.ts"],
        deletedFiles: [],
        diffInsertions: 1,
        diffDeletions: 0,
        diffLines: 1,
        diffText: "",
        fileContents: new Map([["tourney-r1.ts", Buffer.from("tournament-write")]]),
      },
      winnerModelId: "test-model",
      gitTopLevel: cwd,
      cwd,
      checkpointId: "cp_r1_tourney",
      checkpointOwner: owner,
    });
    renameSpy.mockRestore();
    linkSpy.mockRestore();
    expect(fired.size).toBe(3);
    expect(applied).toEqual([]);

    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: owner.conversationId,
      removedMessageIds: new Set([owner.userMessageId]), keptMessageIds: new Set(),
    });
    expect(rb.restoredFiles).toEqual([]);
    expect(rb.deletedFiles).toEqual([]);
    expect(fs.readFileSync(editTarget, "utf8")).toBe("EXTERNAL_MANUAL_EDIT");
    expect(fs.readFileSync(writeTarget, "utf8")).toBe("EXTERNAL_MANUAL_EDIT");
    expect(fs.readFileSync(tourneyTarget, "utf8")).toBe("EXTERNAL_MANUAL_EDIT");
  });

  it("R5/R6/R7 sibling paths: main handleWriteFile and handleEditFile (surgical & batch) protect concurrent manual edits", async () => {
    const owner = { conversationId: "c-r567", userMessageId: "m-r567" };

    // R5 on handleWriteFile
    const createTarget = path.join(cwd, "main-create.txt");
    let r5Injected = false;
    const origOpen = fs.openSync;
    const openSpy = vi.spyOn(fs, "openSync").mockImplementation((p, flags, mode) => {
      const fd = origOpen(p, flags, mode);
      if (!r5Injected && path.dirname(String(p)) === cwd && String(p).includes(".bitter-tmp-")) {
        r5Injected = true;
        fs.writeFileSync(createTarget, "user=manual\n", { flag: "wx" });
      }
      return fd;
    });
    const wCall = createToolContext({
      checkpointId: "cp_main_r5",
      owner,
      args: { path: createTarget, content: "agent\n" },
    });
    await handleWriteFile(wCall.ctx);
    openSpy.mockRestore();
    expect(r5Injected).toBe(true);
    expect(JSON.parse(String(wCall.chatMessages[0]?.content)).applied).toBe(false);
    expect(fs.readFileSync(createTarget, "utf8")).toBe("user=manual\n");
    expect(fs.readdirSync(cwd).filter((n) => n.includes(".bitter-tmp-"))).toEqual([]);

    // R7 on handleEditFile batch mode
    const batchTarget = path.join(cwd, "main-batch.txt");
    fs.writeFileSync(batchTarget, "key=old\n");
    const tracker = new FileTimeTracker();
    tracker.recordRead(batchTarget);
    let r7Injected = false;
    const origRenameAsync = fsp.rename;
    const renameAsyncSpy = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      await origRenameAsync(from, to);
      if (!r7Injected && path.basename(String(to)) === "cp_main_r7.json") {
        r7Injected = true;
        fs.appendFileSync(batchTarget, "user=manual\n");
      }
    });
    const bCall = createToolContext({
      checkpointId: "cp_main_r7",
      owner,
      fileTimeTracker: tracker,
      args: { path: batchTarget, edits: [{ target: "key=old", replacement: "key=new" }] },
    });
    await handleEditFile(bCall.ctx);
    renameAsyncSpy.mockRestore();
    expect(r7Injected).toBe(true);
    const bPayload = JSON.parse(String(bCall.chatMessages[0]?.content));
    expect(bPayload.applied).toBe(false);
    expect(bPayload.conflict).toBe(true);
    expect(fs.readFileSync(batchTarget, "utf8")).toBe("key=old\nuser=manual\n");
  });

  it("R2 sibling path: force-restore aborts and preserves manual edit saved after conflict backup", async () => {
    const file = path.join(cwd, "force-race.txt");
    fs.writeFileSync(file, "ORIGINAL");
    const owner = { conversationId: "c-r2f", userMessageId: "m-r2f" };
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_r2f", owner, targetPath: file });
    fs.writeFileSync(file, "AGENT");
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_r2f", owner, targetPath: file, expectedAfterContent: "AGENT" });
    fs.writeFileSync(file, "MANUAL_1");

    const open = fsp.open;
    let raced = false;
    const spy = vi.spyOn(fsp, "open").mockImplementation(async (p, flags, mode) => {
      const h = await open(p, flags, mode);
      if (!raced && path.dirname(String(p)) === cwd && String(p).includes(".bitter-tmp-")) {
        raced = true;
        fs.writeFileSync(file, "MANUAL_2_NEWEST");
      }
      return h;
    });
    const rb = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: owner.conversationId,
      removedMessageIds: new Set([owner.userMessageId]), keptMessageIds: new Set(),
      forcePaths: [file],
    });
    spy.mockRestore();
    expect(raced).toBe(true);
    expect(rb.restoredFiles).toEqual([]);
    expect(rb.conflictFiles).toEqual([file]);
    expect(fs.readFileSync(file, "utf8")).toBe("MANUAL_2_NEWEST");
    expect(fs.readdirSync(cwd).filter((n) => n.includes(".bitter-tmp-"))).toEqual([]);
  });

  it("R3 multi-turn planner: multiple edits on existing file, mid-chain conflict, and single-turn undo agree between preview and apply", async () => {
    const existing = path.join(cwd, "multi-existing.txt");
    fs.writeFileSync(existing, "v0");
    for (const [id, next] of [["m1", "v1"], ["m2", "v2"], ["m3", "v3"]] as const) {
      const owner = { conversationId: "c-r3a", userMessageId: id };
      await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: `cp_${id}`, owner, targetPath: existing });
      fs.writeFileSync(existing, next);
      await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: `cp_${id}`, owner, targetPath: existing, expectedAfterContent: next });
    }
    const prevAll = await previewConversationRollback({
      cwd, baseDataDir, conversationId: "c-r3a",
      removedMessageIds: new Set(["m1", "m2", "m3"]), keptMessageIds: new Set(),
    });
    expect(prevAll.entries[0]?.category).toBe("restore");
    expect(prevAll.entries[0]?.diffPreview).toContain("-v3");
    expect(prevAll.entries[0]?.diffPreview).toContain("+v0");

    // Single-turn undo of m3 only -> restores v2
    const prevOne = await previewConversationRollback({
      cwd, baseDataDir, conversationId: "c-r3a",
      removedMessageIds: new Set(["m3"]), keptMessageIds: new Set(["m1", "m2"]),
    });
    expect(prevOne.entries[0]?.category).toBe("restore");
    expect(prevOne.entries[0]?.diffPreview).toContain("+v2");
    const rbOne = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c-r3a",
      removedMessageIds: new Set(["m3"]), keptMessageIds: new Set(["m1", "m2"]),
      previewHashes: prevOne.previewHashes, previewScope: prevOne.previewScope,
    });
    expect(rbOne.restoredFiles).toEqual([existing]);
    expect(fs.readFileSync(existing, "utf8")).toBe("v2");

    // Mid-chain conflict: t1 (a0 -> a1), manual edit (a1 -> a1_manual), t2 (a1_manual -> a2)
    const mid = path.join(cwd, "mid-conflict.txt");
    fs.writeFileSync(mid, "a0");
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_t1", owner: { conversationId: "c-r3b", userMessageId: "t1" }, targetPath: mid });
    fs.writeFileSync(mid, "a1");
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_t1", owner: { conversationId: "c-r3b", userMessageId: "t1" }, targetPath: mid, expectedAfterContent: "a1" });
    fs.writeFileSync(mid, "a1_manual");
    await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_t2", owner: { conversationId: "c-r3b", userMessageId: "t2" }, targetPath: mid });
    fs.writeFileSync(mid, "a2");
    await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: "cp_t2", owner: { conversationId: "c-r3b", userMessageId: "t2" }, targetPath: mid, expectedAfterContent: "a2" });

    const prevMid = await previewConversationRollback({
      cwd, baseDataDir, conversationId: "c-r3b",
      removedMessageIds: new Set(["t1", "t2"]), keptMessageIds: new Set(),
    });
    expect(prevMid.entries[0]?.category).toBe("restore");
    expect(prevMid.entries[0]?.partialConflict).toBe(true);
    expect(prevMid.entries[0]?.diffPreview).toContain("+a1_manual");
    const rbMid = await rollbackConversationCheckpoints({
      cwd, baseDataDir, conversationId: "c-r3b",
      removedMessageIds: new Set(["t1", "t2"]), keptMessageIds: new Set(),
      previewHashes: prevMid.previewHashes, previewScope: prevMid.previewScope,
    });
    expect(rbMid.status).toBe("partial");
    expect(rbMid.restoredFiles).toEqual([mid]);
    expect(rbMid.conflictFiles).toEqual([mid]);
    expect(fs.readFileSync(mid, "utf8")).toBe("a1_manual");
  });
});
