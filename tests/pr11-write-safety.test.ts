// Review PR #11 (17e23f4). Simpan di tests/pr11-write-safety.test.ts.
// npm run test:unit -- tests/pr11-write-safety.test.ts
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

async function undoOne() {
  const s = scope("m1");
  const { previewHashes, previewScope } = await previewConversationRollback(s);
  return rollbackConversationCheckpoints({ ...s, previewHashes, previewScope });
}

const initial = "key=old\n";
const manual = "user=manual\n";

test("Control: two valid edits in one turn restore the first pre-image", async () => {
  fs.writeFileSync(file, initial);
  await agent("m1", file, "key=middle", "key=old");
  await agent("m1", file, "key=new", "key=middle");
  expect(contents(file)).toBe("key=new\n");
  const result = await undoOne();
  expect(result.status).toBe("completed");
  expect(contents(file)).toBe(initial);
});

test("Control: a retry after a failed edit is safe when the original has not changed", async () => {
  fs.writeFileSync(file, initial);
  await agent("m1", file, "irrelevant", "noSuchToken");
  expect(contents(file)).toBe(initial);
  await agent("m1", file, "key=new", "key=old");
  expect(contents(file)).toBe("key=new\n");
  await undoOne();
  expect(contents(file)).toBe(initial);
});

test("R5: file created by the user while write_file is preparing its temp file survives", async () => {
  // The editor creates a file when the temp opens, before the agent writes bytes or fsyncs.
  let injected = false;
  const originalOpen = fs.openSync;
  const hook = vi.spyOn(fs, "openSync").mockImplementation((p, flags, mode) => {
    const fd = originalOpen(p, flags, mode);
    if (!injected && path.dirname(String(p)) === cwd && String(p).includes(".bitter-tmp-")) {
      injected = true;
      fs.writeFileSync(file, manual, { flag: "wx" });
    }
    return fd;
  });
  const reply = await agent("m1", file, "agent\n");
  hook.mockRestore();
  expect(injected).toBe(true);
  expect(contents(file), String(reply)).toBe(manual);
});

test("R6: failed edit, manual addition, same-turn retry, then Undo preserves the manual addition", async () => {
  fs.writeFileSync(file, initial);
  const first = await agent("m1", file, "irrelevant", "noSuchToken");
  expect(JSON.parse(String(first))).toMatchObject({ applied: false });
  expect(contents(file)).toBe(initial);
  // No race and no mock for file operations. The user's save finishes before retry.
  fs.appendFileSync(file, manual);
  const retry = await agent("m1", file, "key=new", "key=old");
  const afterRetry = contents(file);
  const result = await undoOne();
  expect(contents(file), JSON.stringify({ retry, afterRetry, status: result.status })).toBe(initial + manual);
});

test("R7: user content added after snapshot but before edit_file reads the source survives Undo", async () => {
  fs.writeFileSync(file, initial);
  let injected = false;
  const originalRename = fsp.rename;
  const hook = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    await originalRename(from, to);
    if (!injected && path.basename(String(to)) === "cp_m1.json") {
      injected = true;
      fs.appendFileSync(file, manual);
    }
  });
  const reply = await agent("m1", file, "key=new", "key=old");
  hook.mockRestore();
  expect(injected).toBe(true);
  const afterEdit = contents(file);
  const result = await undoOne();
  expect(contents(file), JSON.stringify({ reply, afterEdit, status: result.status })).toBe(initial + manual);
});
