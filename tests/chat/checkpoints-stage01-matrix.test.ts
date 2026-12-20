import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_CHECKPOINTS_PER_WORKSPACE,
  completeFileCheckpointSnapshot,
  ensureTurnCheckpoint,
  listWorkspaceCheckpoints,
  previewConversationRollback,
  readStartupRecoveryLog,
  recordFileCheckpointSnapshot,
  rollbackConversationCheckpoints,
} from "@/lib/checkpoints";
import { POST as applyProposal } from "@/app/api/proposals/apply/route";
import { executeSubagentToolCall } from "@/lib/subagents/tool-executor";

let root: string;
let cwd: string;
let baseDataDir: string;

const { resolveAuth } = vi.hoisted(() => ({ resolveAuth: vi.fn() }));
vi.mock("@/lib/auth", () => ({ resolveAuth }));
vi.mock("@/lib/mcp-store", () => ({ getBitterDataDir: () => baseDataDir }));
vi.mock("@/lib/lsp-diagnostics", () => ({
  getFileDiagnostics: async () => ({ diagnostics: [], summary: "" }),
  invalidateDiagnosticsCache: () => {},
}));
vi.mock("@/lib/code-graph", () => ({ reindexFileInCodeGraph: () => {} }));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-stage01-matrix-"));
  cwd = path.join(root, "Proyek Ω 01");
  baseDataDir = path.join(root, "state");
  fs.mkdirSync(cwd, { recursive: true });
  process.env.BITTER_LOCAL_MODE = "1";
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function cpDirFor(workspace: string): string {
  const h = crypto.createHash("sha1").update(path.resolve(workspace).toLowerCase()).digest("hex").slice(0, 12);
  return path.join(baseDataDir, "checkpoints", h);
}

describe("Stage 01 matrix (01.01, T14, proposals/apply, rename, 01.10 startup boot recovery)", () => {
  it("01.01 & T14: handles Unicode/space paths, create, edit, rename, delete, sub-agent, local proposal apply, and leaves shell writes unclaimed", async () => {
    const owner = { conversationId: "conv-omega", userMessageId: "00000000-0000-4000-8000-000000000010" };
    const subDir = path.join(cwd, "sub folder Ω");
    fs.mkdirSync(subDir, { recursive: true });

    // 1. Sub-agent create & edit inside Unicode+space path
    const subFile = path.join(subDir, "catatan Ω.txt");
    const createReply = JSON.parse(await executeSubagentToolCall("write_file", { path: subFile, content: "v1\r\n" }, {
      canUseLocalFs: true, canWrite: true, canVerify: false, localCwd: cwd, fileMap: new Map(),
      role: "builder", subCheckpointId: "cp_omega_sub", checkpointOwner: owner,
      onFileEdited: () => {}, onProjectVerified: () => {},
    }));
    expect(createReply.ok).toBe(true);

    // 2. Coordinated rename checkpoint (old -> new)
    const oldRename = path.join(subDir, "before rename Ω.txt");
    const newRename = path.join(subDir, "after rename Ω.txt");
    fs.writeFileSync(oldRename, "rename-payload\r\n");
    const snapOld = await recordFileCheckpointSnapshot({
      cwd, baseDataDir, checkpointId: "cp_omega_rename", owner,
      targetPath: oldRename, operation: "rename", renamedTo: newRename, expectedAfterExisted: false,
    });
    const snapNew = await recordFileCheckpointSnapshot({
      cwd, baseDataDir, checkpointId: "cp_omega_rename", owner,
      targetPath: newRename, operation: "rename", renamedFrom: oldRename, expectedAfterContent: "rename-payload\r\n",
    });
    fs.renameSync(oldRename, newRename);
    expect((await completeFileCheckpointSnapshot({
      cwd, baseDataDir, checkpointId: "cp_omega_rename", owner, targetPath: oldRename,
      operation: "rename", operationId: snapOld.operationId, expectedAfterExisted: false,
    })).completed).toBe(true);
    expect((await completeFileCheckpointSnapshot({
      cwd, baseDataDir, checkpointId: "cp_omega_rename", owner, targetPath: newRename,
      operation: "rename", operationId: snapNew.operationId, expectedAfterContent: "rename-payload\r\n",
    })).completed).toBe(true);

    // 3. External/shell write (no checkpoint recorded -> never claimed as agent-owned)
    const shellFile = path.join(subDir, "shell-created.txt");
    fs.writeFileSync(shellFile, "created-by-shell\n");

    // 4. Local proposal apply via POST /api/proposals/apply (clean + 409 conflict)
    const propFile = path.join(subDir, "proposal target Ω.txt");
    const conflictPropFile = path.join(subDir, "proposal conflict Ω.txt");
    fs.writeFileSync(propFile, "prop-before\n");
    fs.writeFileSync(conflictPropFile, "prop-manual-override\n");
    const msgId = "00000000-0000-4000-8000-000000000011";
    const toolCalls = [
      { id: "prop-clean", kind: "write_file", path: propFile, originalContent: "prop-before\n", proposedContent: "prop-after\n", status: "pending" },
      { id: "prop-stale", kind: "write_file", path: conflictPropFile, originalContent: "prop-stale-base\n", proposedContent: "prop-should-fail\n", status: "pending" },
    ];
    const updates: unknown[] = [];
    resolveAuth.mockResolvedValue({
      userId: "user-1",
      db: {
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: msgId, conversation_id: owner.conversationId, tool_calls: toolCalls, conversations: { workspace_id: "ws-1", user_id: "user-1" } },
                error: null,
              }),
            }),
          }),
          update: (payload: unknown) => ({
            eq: async () => {
              updates.push(payload);
              return { error: null };
            },
          }),
        }),
      },
    });

    const cleanRes = await applyProposal(new Request("http://localhost/api/proposals/apply", {
      method: "POST",
      body: JSON.stringify({ messageId: msgId, proposalId: "prop-clean", action: "apply", localCwd: cwd }),
    }));
    expect(cleanRes.status).toBe(200);
    expect(fs.readFileSync(propFile, "utf8")).toBe("prop-after\n");

    const staleRes = await applyProposal(new Request("http://localhost/api/proposals/apply", {
      method: "POST",
      body: JSON.stringify({ messageId: msgId, proposalId: "prop-stale", action: "apply", localCwd: cwd }),
    }));
    expect(staleRes.status).toBe(409);
    expect(fs.readFileSync(conflictPropFile, "utf8")).toBe("prop-manual-override\n");

    // 5. Undo both user message + assistant proposal message
    const scope = {
      cwd, baseDataDir, conversationId: owner.conversationId,
      removedMessageIds: new Set([owner.userMessageId, msgId]),
      keptMessageIds: new Set<string>(),
    };
    const preview = await previewConversationRollback(scope);
    expect(preview.summary.restore).toBe(2); // oldRename + propFile
    expect(preview.summary.delete).toBe(2);  // subFile + newRename
    const rb = await rollbackConversationCheckpoints({
      ...scope, previewHashes: preview.previewHashes, previewScope: preview.previewScope,
    });
    expect(rb.status).toBe("completed");
    expect(fs.existsSync(subFile)).toBe(false);
    expect(fs.existsSync(newRename)).toBe(false);
    expect(fs.readFileSync(oldRename, "utf8")).toBe("rename-payload\r\n");
    expect(fs.readFileSync(propFile, "utf8")).toBe("prop-before\n");
    // Shell-created file and stale-proposal file were never claimed or overwritten
    expect(fs.readFileSync(shellFile, "utf8")).toBe("created-by-shell\n");
    expect(fs.readFileSync(conflictPropFile, "utf8")).toBe("prop-manual-override\n");
  });

  it("01.10 & T06: controlled mid-write crash recovers automatically on two fresh process boots via instrumentation.ts and protects blobs during retention", async () => {
    const fileCommitted = path.join(cwd, "crash-committed.txt");
    const fileUnwritten = path.join(cwd, "crash-unwritten.txt");
    const fileDiverged = path.join(cwd, "crash-diverged.txt");
    fs.writeFileSync(fileCommitted, "before-1\n");
    fs.writeFileSync(fileUnwritten, "before-2\n");
    fs.writeFileSync(fileDiverged, "before-3\n");

    const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
    const checkpointsPath = path.resolve(process.cwd(), "lib/checkpoints.ts");
    const instrumentationPath = path.resolve(process.cwd(), "instrumentation.ts");
    const crashScript = path.join(root, "simulate-crash.ts");
    const bootScript = path.join(root, "simulate-boot.ts");
    fs.writeFileSync(crashScript, [
      'import fs from "node:fs";',
      `import { recordFileCheckpointSnapshot } from ${JSON.stringify(checkpointsPath)};`,
      'async function run() {',
      '  const cwd = process.env.TEST_WS!;',
      '  const f1 = process.env.F1!; const f2 = process.env.F2!; const f3 = process.env.F3!;',
      '  await recordFileCheckpointSnapshot({ checkpointId: "cp_crash_boot", cwd, targetPath: f1, expectedAfterContent: "after-1\\n" });',
      '  fs.writeFileSync(f1, "after-1\\n");',
      '  await recordFileCheckpointSnapshot({ checkpointId: "cp_crash_boot", cwd, targetPath: f2, expectedAfterContent: "after-2\\n" });',
      '  await recordFileCheckpointSnapshot({ checkpointId: "cp_crash_boot", cwd, targetPath: f3, expectedAfterContent: "after-3\\n" });',
      '  fs.writeFileSync(f3, "unknown-manual-during-crash\\n");',
      '  process.exit(137);',
      '}',
      'void run();',
    ].join("\n"));
    fs.writeFileSync(bootScript, [
      `import { register } from ${JSON.stringify(instrumentationPath)};`,
      'async function run() {',
      '  await register();',
      '}',
      'void run();',
    ].join("\n"));

    const tsconfigPath = path.resolve(process.cwd(), "tsconfig.json");
    const childEnv = {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, "--conditions=react-server"].filter(Boolean).join(" "),
      BITTER_LOCAL_MODE: "1",
      BITTER_DATA_DIR: baseDataDir,
      NEXT_RUNTIME: "nodejs",
      TEST_WS: cwd,
      F1: fileCommitted,
      F2: fileUnwritten,
      F3: fileDiverged,
    };

    // 1. Controlled crash (exit code 137 before completeFileCheckpointSnapshot)
    let crashCode = 0;
    let crashStderr = "";
    try {
      execFileSync(process.execPath, [tsxCli, "--tsconfig", tsconfigPath, crashScript], {
        cwd: process.cwd(), env: childEnv, stdio: "pipe",
      });
    } catch (err) {
      const e = err as { status?: number; stderr?: Buffer | string };
      crashCode = e.status ?? 1;
      crashStderr = e.stderr ? String(e.stderr) : "";
    }
    expect(crashCode, crashStderr).toBe(137);

    // 2. First fresh startup boot (runs instrumentation.ts register() automatically)
    execFileSync(process.execPath, [tsxCli, "--tsconfig", tsconfigPath, bootScript], {
      cwd: process.cwd(), env: childEnv, stdio: "pipe",
    });
    const logAfterBoot1 = await readStartupRecoveryLog(baseDataDir);
    expect(logAfterBoot1).toHaveLength(1);
    expect(logAfterBoot1[0]).toMatchObject({
      workspacesScanned: 1,
      checked: 3,
      recoveredCommitted: 1,
      recoveredFailed: 1,
      flaggedUnknown: 1,
    });
    expect(fs.readFileSync(fileCommitted, "utf8")).toBe("after-1\n");
    expect(fs.readFileSync(fileUnwritten, "utf8")).toBe("before-2\n");
    expect(fs.readFileSync(fileDiverged, "utf8")).toBe("unknown-manual-during-crash\n");

    // 3. Second fresh startup boot (must be idempotent: 0 duplicate operations)
    execFileSync(process.execPath, [tsxCli, "--tsconfig", tsconfigPath, bootScript], {
      cwd: process.cwd(), env: childEnv, stdio: "pipe",
    });
    const logAfterBoot2 = await readStartupRecoveryLog(baseDataDir);
    expect(logAfterBoot2).toHaveLength(2);
    expect(logAfterBoot2[1]!.pid).not.toBe(logAfterBoot2[0]!.pid);
    expect(logAfterBoot2[1]).toMatchObject({
      workspacesScanned: 1,
      checked: 0,
      recoveredCommitted: 0,
      recoveredFailed: 0,
      flaggedUnknown: 0,
    });
    expect(fs.readFileSync(fileDiverged, "utf8")).toBe("unknown-manual-during-crash\n");

    // 4. Trigger retention pruning (>15 new checkpoints): crashed/conflict checkpoint & its blobs survive
    const beforeBlobs = fs.readdirSync(path.join(cpDirFor(cwd), "blobs"));
    for (let i = 0; i < MAX_CHECKPOINTS_PER_WORKSPACE + 2; i += 1) {
      const f = path.join(cwd, `rot_${i}.txt`);
      fs.writeFileSync(f, `orig-${i}`);
      await ensureTurnCheckpoint({ cwd, baseDataDir, checkpointId: `cp_rot_${i}` });
      await recordFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: `cp_rot_${i}`, targetPath: f, expectedAfterContent: `next-${i}` });
      fs.writeFileSync(f, `next-${i}`);
      await completeFileCheckpointSnapshot({ cwd, baseDataDir, checkpointId: `cp_rot_${i}`, targetPath: f, expectedAfterContent: `next-${i}` });
    }
    const jsonFiles = fs.readdirSync(cpDirFor(cwd)).filter((n) => n.endsWith(".json"));
    expect(jsonFiles).toContain("cp_crash_boot.json");
    const afterBlobs = fs.readdirSync(path.join(cpDirFor(cwd), "blobs"));
    for (const b of beforeBlobs) expect(afterBlobs).toContain(b);
    expect((await listWorkspaceCheckpoints(cwd, baseDataDir)).length).toBeLessThanOrEqual(MAX_CHECKPOINTS_PER_WORKSPACE);
  }, 45_000);
});
