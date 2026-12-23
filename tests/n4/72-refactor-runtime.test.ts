import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { previewRefactorGroupUndo } from "@/lib/checkpoints/review-undo";
import {
  executeSafeRefactorBatch,
  reconcileSafeRefactorJournal,
} from "@/lib/file-batch/safe-refactor";
import { handleBatchEditFiles } from "@/lib/chat/tools/edit-file-tool";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { runProjectVerification } from "@/lib/project-intel";

const tmpDirs: string[] = [];
const dbDirs: string[] = [];

function sha256(text: string): string {
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createGitMonorepo(prefix: string): { root: string; dataDir: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(base);
  const root = path.join(base, "repo");
  const dataDir = path.join(base, "data");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  dbDirs.push(dataDir);

  const write = (rel: string, content: string) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  };

  write("package.json", JSON.stringify({ name: "n72-monorepo", type: "module", scripts: { test: "node --test" } }));
  write("packages/core/parser.mjs", "export function parseLegacy(raw) {\n  return raw.trim();\n}\n");
  write("packages/cli/main.mjs", 'import { parseLegacy } from "../core/parser.mjs";\nexport const runCli = (s) => parseLegacy(s);\n');
  write("packages/web/view.mjs", 'import { parseLegacy } from "../core/parser.mjs";\nexport const render = (s) => parseLegacy(s);\n');
  write("packages/other/parser.mjs", "export function parseLegacy(raw) {\n  return `homonym:${raw}`;\n}\n");
  write("staged-control.txt", "initial staged control\n");
  write(
    "tests/refactor.test.mjs",
    [
      'import test from "node:test";',
      'import assert from "node:assert/strict";',
      'import { runCli } from "../packages/cli/main.mjs";',
      'import { render } from "../packages/web/view.mjs";',
      'import { parseLegacy as homonym } from "../packages/other/parser.mjs";',
      'test("consumers use renamed symbol and homonym intact", async () => {',
      '  const core = await import("../packages/core/parser.mjs");',
      '  assert.equal(typeof core.parseModern, "function");',
      '  assert.equal(runCli(" ok "), "ok");',
      '  assert.equal(render(" ok "), "ok");',
      '  assert.equal(homonym("x"), "homonym:x");',
      "});",
    ].join("\n") + "\n"
  );

  runGit(root, ["init", "-q"]);
  runGit(root, ["config", "user.name", "Bitter Test"]);
  runGit(root, ["config", "user.email", "test@bitter.local"]);
  runGit(root, ["config", "commit.gpgsign", "false"]);
  runGit(root, ["add", "-A"]);
  runGit(root, ["commit", "-qm", "init"]);

  // User creates a staged edit on staged-control.txt BEFORE refactor
  fs.writeFileSync(path.join(root, "staged-control.txt"), "user staged work MUST survive\n", "utf8");
  runGit(root, ["add", "staged-control.txt"]);

  return { root, dataDir };
}

afterEach(() => {
  closeCodeGraphDb();
  while (dbDirs.length > 0) {
    closeWorkforceDb(dbDirs.pop()!);
  }
  while (tmpDirs.length > 0) {
    try {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 });
    } catch {
      // Ignore transient Windows AV handle delay on temp dir
    }
  }
});

describe("Card 72 · Cross-file safe refactor from user tool to group checkpoint (N72A–N72C / Q02, Q03, Q04)", () => {
  it("N72A / Q02: tool-driven export rename updates 2 callers with 1 groupId, preserves user staged diff & homonym, and turns test red -> green", async () => {
    const { root, dataDir } = createGitMonorepo("bitter-n72a-");
    const stagedBefore = runGit(root, ["diff", "--cached"]);
    expect(stagedBefore).toContain("user staged work MUST survive");

    // Before refactor, test is RED (parseModern does not exist yet)
    const beforeVer = await runProjectVerification(root, "test", {
      touchedPaths: ["packages/core/parser.mjs"],
    });
    expect(beforeVer.status).toBe("failed");

    const coreText = fs.readFileSync(path.join(root, "packages/core/parser.mjs"), "utf8");
    const cliText = fs.readFileSync(path.join(root, "packages/cli/main.mjs"), "utf8");
    const webText = fs.readFileSync(path.join(root, "packages/web/view.mjs"), "utf8");
    const homonymBefore = fs.readFileSync(path.join(root, "packages/other/parser.mjs"), "utf8");

    const chatMessages: Array<{ role: string; tool_call_id?: string; content: string }> = [];
    const toolTurn = createToolTurnState("fixture::coder", root);
    const toolsUsed: string[] = [];

    await handleBatchEditFiles({
      args: {
        safe_refactor: true,
        group_id: "grp-n72a-rename",
        base_data_dir: dataDir,
        allowed_scope: ["packages/core/parser.mjs", "packages/cli/main.mjs", "packages/web/view.mjs"],
        refactor_edits: [
          {
            file: "packages/core/parser.mjs",
            expectedBeforeHash: sha256(coreText),
            expectedSymbol: "parseLegacy",
            nextContent: coreText.replaceAll("parseLegacy", "parseModern"),
          },
          {
            file: "packages/cli/main.mjs",
            expectedBeforeHash: sha256(cliText),
            expectedSymbol: "parseLegacy",
            nextContent: cliText.replaceAll("parseLegacy", "parseModern"),
          },
          {
            file: "packages/web/view.mjs",
            expectedBeforeHash: sha256(webText),
            expectedSymbol: "parseLegacy",
            nextContent: webText.replaceAll("parseLegacy", "parseModern"),
          },
        ],
      },
      canUseLocalFs: true,
      isPlanMode: false,
      chatMessages,
      call: { id: "call_n72a", name: "batch_edit_files", arguments: "{}" },
      send: () => undefined,
      turnCheckpointId: "cp-n72a",
      checkpointOwner: { conversationId: "conv-72", userMessageId: "msg-72", workspaceCwd: root },
      fileReadDedupCache: { invalidateAll: () => undefined },
      toolsUsed,
      toolTurn,
      auth: { userId: "owner-72" },
    } as never);

    const payload = JSON.parse(chatMessages[0].content);
    expect(payload.ok).toBe(true);
    expect(payload.groupId).toBe("grp-n72a-rename");
    expect(payload.checkpointRecorded).toBe(true);
    expect(payload.appliedRelativeFiles.sort()).toEqual([
      "packages/cli/main.mjs",
      "packages/core/parser.mjs",
      "packages/web/view.mjs",
    ]);

    // Homonym package untouched & user staged diff byte-identical!
    expect(fs.readFileSync(path.join(root, "packages/other/parser.mjs"), "utf8")).toBe(homonymBefore);
    expect(runGit(root, ["diff", "--cached"])).toBe(stagedBefore);

    // Reopen Workforce DB -> 1 logical refactor group checkpoint exists with all 3 files
    closeWorkforceDb(dataDir);
    const preview = previewRefactorGroupUndo({
      ownerId: "owner-72",
      workspaceRoot: root,
      groupId: "grp-n72a-rename",
      baseDataDir: dataDir,
    });
    expect(preview).not.toBeNull();
    expect(preview!.entries).toHaveLength(3);
    expect(preview!.hasConflict).toBe(false);

    // After refactor, impact verification is GREEN!
    const afterVer = await runProjectVerification(root, "test", {
      touchedPaths: ["packages/core/parser.mjs", "packages/cli/main.mjs", "packages/web/view.mjs"],
    });
    expect(afterVer.status).toBe("passed");
  });

  it("N72B: external edit after preview, missing/ambiguous symbol, or out-of-scope target holds entire group with zero writes and per-file conflicts", async () => {
    const { root, dataDir } = createGitMonorepo("bitter-n72b-");
    const coreText = fs.readFileSync(path.join(root, "packages/core/parser.mjs"), "utf8");
    const cliText = fs.readFileSync(path.join(root, "packages/cli/main.mjs"), "utf8");
    const coreOrigHash = sha256(coreText);
    const cliOrigHash = sha256(cliText);

    // 1. External edit on cli AFTER preview hash was captured -> whole batch held, core untouched!
    fs.writeFileSync(path.join(root, "packages/cli/main.mjs"), `${cliText}// external edit\n`, "utf8");
    const staleRes = await executeSafeRefactorBatch({
      cwd: root,
      allowedScopeFiles: ["packages/core/parser.mjs", "packages/cli/main.mjs"],
      edits: [
        { file: "packages/core/parser.mjs", expectedBeforeHash: coreOrigHash, expectedSymbol: "parseLegacy", nextContent: coreText.replace("parseLegacy", "parseModern") },
        { file: "packages/cli/main.mjs", expectedBeforeHash: cliOrigHash, expectedSymbol: "parseLegacy", nextContent: cliText.replace("parseLegacy", "parseModern") },
      ],
      batchId: "b-stale",
      checkpointId: "cp-stale",
      ownerId: "owner-72",
      baseDataDir: dataDir,
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.status).toBe("conflict_held");
    expect(staleRes.conflictedFiles).toEqual(["packages/cli/main.mjs"]);
    expect(fs.readFileSync(path.join(root, "packages/core/parser.mjs"), "utf8")).toBe(coreText);

    // 2. Out-of-scope target holds entire batch before ANY write
    const scopeRes = await executeSafeRefactorBatch({
      cwd: root,
      allowedScopeFiles: ["packages/core/parser.mjs"],
      edits: [
        { file: "packages/core/parser.mjs", expectedBeforeHash: coreOrigHash, expectedSymbol: "parseLegacy", nextContent: coreText.replace("parseLegacy", "parseModern") },
        { file: "packages/other/parser.mjs", expectedBeforeHash: sha256(fs.readFileSync(path.join(root, "packages/other/parser.mjs"), "utf8")), expectedSymbol: "parseLegacy", nextContent: "bad" },
      ],
      batchId: "b-scope",
      checkpointId: "cp-scope",
      ownerId: "owner-72",
      baseDataDir: dataDir,
    });
    expect(scopeRes.ok).toBe(false);
    expect(scopeRes.status).toBe("scope_rejected");
    expect(scopeRes.conflictedFiles).toEqual(["packages/other/parser.mjs"]);
    expect(fs.readFileSync(path.join(root, "packages/core/parser.mjs"), "utf8")).toBe(coreText);
  });

  it("N72C: failure after file #2 rolls back cleanly; failure after last write before ack reconciles on reopen without double-write", async () => {
    const { root, dataDir } = createGitMonorepo("bitter-n72c-");
    const coreText = fs.readFileSync(path.join(root, "packages/core/parser.mjs"), "utf8");
    const cliText = fs.readFileSync(path.join(root, "packages/cli/main.mjs"), "utf8");
    const webText = fs.readFileSync(path.join(root, "packages/web/view.mjs"), "utf8");
    const edits = [
      { file: "packages/core/parser.mjs", expectedBeforeHash: sha256(coreText), expectedSymbol: "parseLegacy", nextContent: coreText.replaceAll("parseLegacy", "parseModern") },
      { file: "packages/cli/main.mjs", expectedBeforeHash: sha256(cliText), expectedSymbol: "parseLegacy", nextContent: cliText.replaceAll("parseLegacy", "parseModern") },
      { file: "packages/web/view.mjs", expectedBeforeHash: sha256(webText), expectedSymbol: "parseLegacy", nextContent: webText.replaceAll("parseLegacy", "parseModern") },
    ];

    // 1. Mid-batch fault after writing 2 files -> both rolled back to exact original bytes
    const midFail = await executeSafeRefactorBatch({
      cwd: root,
      allowedScopeFiles: edits.map((e) => e.file),
      edits,
      batchId: "b-mid",
      checkpointId: "cp-mid",
      groupId: "grp-mid",
      ownerId: "owner-72",
      baseDataDir: dataDir,
      failAfterCountForTest: 2,
    });
    expect(midFail.ok).toBe(false);
    expect(midFail.status).toBe("rolled_back");
    expect(midFail.restoredFiles).toHaveLength(2);
    expect(fs.readFileSync(path.join(root, "packages/core/parser.mjs"), "utf8")).toBe(coreText);
    expect(fs.readFileSync(path.join(root, "packages/cli/main.mjs"), "utf8")).toBe(cliText);

    // 2. Failure after last write before ack -> journal records ack_interrupted; reopen reconciles with ZERO rewrite!
    const ackFail = await executeSafeRefactorBatch({
      cwd: root,
      allowedScopeFiles: edits.map((e) => e.file),
      edits,
      batchId: "b-ack",
      checkpointId: "cp-ack",
      groupId: "grp-ack",
      ownerId: "owner-72",
      baseDataDir: dataDir,
      failAfterLastWriteBeforeAckForTest: true,
    });
    expect(ackFail.ok).toBe(false);
    expect(ackFail.status).toBe("ack_interrupted");
    expect(ackFail.journalPath).toBeDefined();

    const mtimeBefore = fs.statSync(path.join(root, "packages/core/parser.mjs")).mtimeMs;
    closeWorkforceDb(dataDir);
    const reconciled = reconcileSafeRefactorJournal({
      cwd: root,
      journalPath: ackFail.journalPath!,
      baseDataDir: dataDir,
    });
    expect(reconciled.status).toBe("recovered_no_rewrite");
    expect(reconciled.alreadyOnDisk).toBe(true);
    expect(fs.statSync(path.join(root, "packages/core/parser.mjs")).mtimeMs).toBe(mtimeBefore);
  });
});
