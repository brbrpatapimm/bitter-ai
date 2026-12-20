// Review PR #11 (bd23c20). Simpan di tests/pr11-undo-review.test.ts.
// npm run test:unit -- tests/pr11-undo-review.test.ts
// Semua file berada di direktori sementara. Tidak memakai model atau akun asli.
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { previewConversationRollback, rollbackConversationCheckpoints } from "@/lib/checkpoints";
import { executeSubagentToolCall } from "@/lib/subagents/tool-executor";

let root: string, cwd: string, baseDataDir: string, file: string;
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => baseDataDir }));
vi.mock("@/lib/lsp-diagnostics", () => ({
  getFileDiagnostics: async () => ({ diagnostics: [], summary: "" }),
  invalidateDiagnosticsCache: () => {},
}));
vi.mock("@/lib/code-graph", () => ({ reindexFileInCodeGraph: () => {} }));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-pr11-"));
  cwd = path.join(root, "workspace");
  baseDataDir = path.join(root, "state");
  fs.mkdirSync(cwd);
  file = path.join(cwd, "note.txt");
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function scope(...ids: string[]) {
  return { cwd, baseDataDir, conversationId: "review", removedMessageIds: new Set(ids), keptMessageIds: new Set<string>() };
}

async function agent(id: string, destination: string, next: string, previous?: string) {
  const edit = previous !== undefined;
  return executeSubagentToolCall(
    edit ? "edit_file" : "write_file",
    edit ? { path: destination, target: previous, replacement: next } : { path: destination, content: next },
    {
      canUseLocalFs: true, canWrite: true, canVerify: false, localCwd: cwd,
      fileMap: new Map(), role: "builder", subCheckpointId: "cp_" + id,
      checkpointOwner: { conversationId: "review", userMessageId: id },
      onFileEdited: () => {}, onProjectVerified: () => {},
    }
  );
}

function contents(p: string) {
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
}

test("Control: untouched agent edit restores original bytes", async () => {
  fs.writeFileSync(file, "original");
  await agent("m1", file, "agent", "original");
  expect(contents(file)).toBe("agent");
  const s = scope("m1");
  const preview = await previewConversationRollback(s);
  expect(preview.summary.restore).toBe(1);
  const result = await rollbackConversationCheckpoints({ ...s, previewHashes: preview.previewHashes });
  expect(result.restoredFiles).toEqual([file]);
  expect(contents(file)).toBe("original");
});

test("Control: manual edit after completion survives Undo", async () => {
  await agent("m1", file, "agent");
  expect(contents(file)).toBe("agent");
  fs.writeFileSync(file, "manual");
  const s = scope("m1");
  const preview = await previewConversationRollback(s);
  expect(preview.summary.conflict).toBe(1);
  await rollbackConversationCheckpoints({ ...s, previewHashes: preview.previewHashes });
  expect(contents(file)).toBe("manual");
});

test("R1: manual save after agent rename but before checkpoint completion survives Undo", async () => {
  // Simulate an external editor at a precise point, without timing-dependent sleeps.
  const rename = fs.renameSync;
  const link = fs.linkSync;
  let saved = false;
  const renameHook = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    rename(from, to);
    if (String(to) === file && !saved) {
      saved = true;
      fs.writeFileSync(file, "manual");
    }
  });
  const linkHook = vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
    link(from, to);
    if (String(to) === file && !saved) {
      saved = true;
      fs.writeFileSync(file, "manual");
    }
  });
  await agent("m1", file, "agent");
  renameHook.mockRestore();
  linkHook.mockRestore();
  expect(saved).toBe(true);
  expect(contents(file)).toBe("manual");
  const s = scope("m1");
  const preview = await previewConversationRollback(s);
  const result = await rollbackConversationCheckpoints({ ...s, previewHashes: preview.previewHashes });
  expect(contents(file), JSON.stringify({ preview: preview.summary, status: result.status, deleted: result.deletedFiles.length })).toBe("manual");
});

test("R2: manual save during preparation of a restore survives Undo", async () => {
  fs.writeFileSync(file, "original");
  await agent("m1", file, "agent", "original");
  expect(contents(file)).toBe("agent");
  const s = scope("m1");
  const preview = await previewConversationRollback(s);
  expect(preview.summary.restore).toBe(1);
  const open = fsp.open;
  let saved = false;
  const hook = vi.spyOn(fsp, "open").mockImplementation(async (p, flags, mode) => {
    const handle = await open(p, flags, mode);
    if (!saved && path.dirname(String(p)) === cwd && String(p).includes(".bitter-tmp-")) {
      saved = true;
      fs.writeFileSync(file, "manual");
    }
    return handle;
  });
  const result = await rollbackConversationCheckpoints({ ...s, previewHashes: preview.previewHashes });
  hook.mockRestore();
  expect(saved).toBe(true);
  expect(contents(file), JSON.stringify({ status: result.status, restored: result.restoredFiles.length })).toBe("manual");
});

test("R3: preview describes the final effect of undoing creation and a later edit together", async () => {
  await agent("m1", file, "first");
  expect(contents(file)).toBe("first");
  await agent("m2", file, "second", "first");
  expect(contents(file)).toBe("second");
  const s = scope("m1", "m2");
  const preview = await previewConversationRollback(s);
  expect(preview.matchedCheckpoints).toBe(2);
  const result = await rollbackConversationCheckpoints({ ...s, previewHashes: preview.previewHashes });
  expect(result.deletedFiles).toEqual([file]);
  expect(contents(file)).toBeNull();
  expect(preview.entries.map(e => e.category), "Undo deleted the file").toEqual(["delete"]);
});

test("R4: a file added to the same turn after preview must not be silently rolled back", async () => {
  await agent("m1", file, "one");
  const s = scope("m1");
  const preview = await previewConversationRollback(s);
  expect(preview.entries.map(e => e.targetPath)).toEqual([file]);
  const late = path.join(cwd, "late.txt");
  await agent("m1", late, "two");
  expect(contents(late)).toBe("two");
  const result = await rollbackConversationCheckpoints({ ...s, previewHashes: preview.previewHashes });
  expect(contents(late), JSON.stringify({ status: result.status, deleted: result.deletedFiles.map(p => path.basename(p)) })).toBe("two");
});
