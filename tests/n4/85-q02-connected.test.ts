import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as reviewUndoGET, POST as reviewUndoPOST } from "@/app/api/checkpoints/review-undo/route";
import { handleBatchEditFiles } from "@/lib/chat/tools/edit-file-tool";
import type { ToolExecutionContext, ToolTurnState } from "@/lib/chat/tools/context";
import { closeCodeGraphDb } from "@/lib/code-graph/db";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { removeOwnedTempDirBounded } from "@/lib/testing/temp-cleanup";
import {
  computeQualityMetrics,
  evaluateJourneyEvidenceRecord,
  type JourneyEvidenceRecord,
} from "@/lib/testing/journey-evidence";

const activeUserId = "owner-q02";

vi.mock("@/lib/auth", () => ({
  resolveAuth: vi.fn(async () => ({ userId: activeUserId })),
}));

vi.mock("@/lib/local-fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/local-fs")>();
  return {
    ...actual,
    isLocalDesktopRuntime: () => true,
  };
});

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function makeToolContext(params: {
  cwd: string;
  callId: string;
  args: Record<string, unknown>;
  baseDataDir: string;
}): {
  context: ToolExecutionContext;
  chatMessages: Array<{ role: string; tool_call_id?: string; content: string }>;
  toolTurn: ToolTurnState;
} {
  const chatMessages: Array<{ role: string; tool_call_id?: string; content: string }> = [];
  const toolTurn: ToolTurnState = {
    currentPlanSteps: [],
    turnEmittedInteractivePlan: false,
    assistantText: "",
    currentLocalCwd: params.cwd,
    hadDeepResearch: false,
    modelUsed: "fixture-model",
    verification: { status: "pending" },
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

  const context = {
    args: params.args,
    call: { id: params.callId, name: "batch_edit_files", arguments: params.args },
    send: () => undefined,
    chatMessages,
    toolsUsed: [],
    canUseLocalFs: true,
    isPlanMode: false,
    turnCheckpointId: `cp-${params.callId}`,
    checkpointOwner: {
      conversationId: "conv-q02",
      userMessageId: `msg-${params.callId}`,
      workspaceCwd: params.cwd,
    },
    fileReadDedupCache: { invalidateAll: () => undefined },
    auth: { userId: activeUserId },
    toolTurn,
  } as unknown as ToolExecutionContext;

  return { context, chatMessages, toolTurn };
}

function runNodeTest(cwd: string, testFile: string): { status: number; output: string } {
  try {
    const out = execFileSync(process.execPath, ["--test", testFile], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, output: out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      status: typeof e.status === "number" ? e.status : 1,
      output: `${e.stdout ?? ""}\n${e.stderr ?? ""}`,
    };
  }
}

describe("Q02 connected journey · tool safe_refactor -> SQLite checkpoint -> reload -> review-undo GET/POST -> Undo & conflict guard", () => {
  let tmpRoot: string;
  let repoDir: string;
  let dataDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-q02-connected-"));
    repoDir = path.join(tmpRoot, "repo");
    dataDir = path.join(tmpRoot, "data");
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "tests"), { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dataDir);

    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true });

    git("init");
    git("config", "user.email", "q02-fixture@bitter.local");
    git("config", "user.name", "Q02 Fixture");

    fs.writeFileSync(
      path.join(repoDir, "src/parser.mjs"),
      "export function parseLegacy(input) { return String(input).trim(); }\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "src/consumer.mjs"),
      "import { parseLegacy } from './parser.mjs';\nexport function run(x) { return parseLegacy(x); }\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "src/homonym.mjs"),
      "// Unrelated homonym must never be touched\nexport function parseLegacy() { return 'unrelated'; }\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "src/user-staged.mjs"),
      "export const staged = 1;\n",
      "utf8"
    );
    fs.writeFileSync(
      path.join(repoDir, "tests/parser.test.mjs"),
      [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        "import { run } from '../src/consumer.mjs';",
        "import { parseRecord } from '../src/parser.mjs';",
        "",
        "test('parseRecord and consumer work after refactor', () => {",
        "  assert.equal(parseRecord('  hi  '), 'hi');",
        "  assert.equal(run('  ok  '), 'ok');",
        "});",
        "",
      ].join("\n"),
      "utf8"
    );

    git("add", ".");
    git("commit", "-m", "initial q02 fixture");

    // User stages a separate manual edit before the agent runs
    fs.writeFileSync(
      path.join(repoDir, "src/user-staged.mjs"),
      "export const staged = 2; // manual user staged edit\n",
      "utf8"
    );
    git("add", "src/user-staged.mjs");
  });

  afterEach(() => {
    closeWorkforceDb(dataDir);
    closeWorkforceDb();
    closeCodeGraphDb(repoDir, dataDir);
    closeCodeGraphDb(repoDir);
    vi.unstubAllEnvs();
    removeOwnedTempDirBounded(tmpRoot, { maxAttempts: 10, retryDelayMs: 80 });
  });

  test("chains real handleBatchEditFiles safe_refactor -> reload -> GET/POST review-undo -> exact disk restore & conflict preservation", async () => {
    const beforeParser = fs.readFileSync(path.join(repoDir, "src/parser.mjs"), "utf8");
    const beforeConsumer = fs.readFileSync(path.join(repoDir, "src/consumer.mjs"), "utf8");
    const beforeHomonym = fs.readFileSync(path.join(repoDir, "src/homonym.mjs"), "utf8");
    const stagedBefore = execFileSync("git", ["diff", "--cached"], {
      cwd: repoDir,
      encoding: "utf8",
      windowsHide: true,
    });

    // 1. Red phase: before refactor, test fails because parseRecord does not exist yet
    const red = runNodeTest(repoDir, "tests/parser.test.mjs");
    expect(red.status).not.toBe(0);

    // 2. Real production tool call (handleBatchEditFiles safe_refactor) — zero pre-seeded API checkpoint!
    const afterParser = "export function parseRecord(input) { return String(input).trim(); }\n";
    const afterConsumer =
      "import { parseRecord } from './parser.mjs';\nexport function run(x) { return parseRecord(x); }\n";

    const { context, chatMessages, toolTurn } = makeToolContext({
      cwd: repoDir,
      callId: "q02-call-1",
      baseDataDir: dataDir,
      args: {
        safe_refactor: true,
        base_data_dir: dataDir,
        task_id: "task-q02-1",
        allowed_scope: ["src/parser.mjs", "src/consumer.mjs"],
        protecting_tests: ["tests/parser.test.mjs"],
        refactor_edits: [
          {
            file: "src/parser.mjs",
            expectedBeforeHash: sha256(beforeParser),
            expectedSymbol: "parseLegacy",
            nextContent: afterParser,
          },
          {
            file: "src/consumer.mjs",
            expectedBeforeHash: sha256(beforeConsumer),
            expectedSymbol: "parseLegacy",
            nextContent: afterConsumer,
          },
        ],
      },
    });

    await handleBatchEditFiles(context);
    expect(toolTurn.hadFileEdits).toBe(true);
    const toolRes = JSON.parse(chatMessages[0]!.content) as {
      ok: boolean;
      status: string;
      groupId: string;
      checkpointRecorded: boolean;
      appliedFiles: string[];
    };
    expect(toolRes.ok).toBe(true);
    expect(toolRes.status).toBe("applied");
    expect(toolRes.checkpointRecorded).toBe(true);
    expect(toolRes.groupId).toBe("rfg_q02-call-1");
    expect(toolRes.appliedFiles).toHaveLength(2);

    // 3. Green phase: real node --test now passes on disk
    const green = runNodeTest(repoDir, "tests/parser.test.mjs");
    expect(green.status).toBe(0);

    // 4. Simulate reload: close SQLite handle and read back via real GET /api/checkpoints/review-undo route
    closeWorkforceDb(dataDir);

    const listRes = await reviewUndoGET(
      new Request(
        `http://127.0.0.1:3000/api/checkpoints/review-undo?workspaceRoot=${encodeURIComponent(repoDir)}`
      )
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      restorable: Array<{ groupId: string; taskId: string; fileCount: number; protectingTests: string[] }>;
    };
    const found = listJson.restorable.find((g) => g.groupId === toolRes.groupId);
    expect(found).toBeDefined();
    expect(found?.taskId).toBe("task-q02-1");
    expect(found?.fileCount).toBe(2);
    expect(found?.protectingTests).toEqual(["tests/parser.test.mjs"]);

    const previewRes = await reviewUndoGET(
      new Request(
        `http://127.0.0.1:3000/api/checkpoints/review-undo?workspaceRoot=${encodeURIComponent(repoDir)}&groupId=${encodeURIComponent(toolRes.groupId)}`
      )
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      preview: {
        groupId: string;
        previewFingerprint: string;
        groupVersion: number;
        hasConflict: boolean;
      };
    };
    expect(previewJson.preview.hasConflict).toBe(false);

    // 5. Undo via real POST /api/checkpoints/review-undo route
    const undoRes = await reviewUndoPOST(
      new Request("http://127.0.0.1:3000/api/checkpoints/review-undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_undo",
          workspaceRoot: repoDir,
          groupId: toolRes.groupId,
          previewFingerprint: previewJson.preview.previewFingerprint,
          expectedGroupVersion: previewJson.preview.groupVersion,
          receiptKey: "q02-undo-1",
        }),
      })
    );
    expect(undoRes.status).toBe(200);
    const undoJson = (await undoRes.json()) as { ok: boolean; receipt: { status: string; restoredPaths: string[] } };
    expect(undoJson.ok).toBe(true);
    expect(undoJson.receipt.status).toBe("restored");

    // Verify exact byte restoration on disk + homonym & user staged diff untouched
    expect(sha256(fs.readFileSync(path.join(repoDir, "src/parser.mjs"), "utf8"))).toBe(sha256(beforeParser));
    expect(sha256(fs.readFileSync(path.join(repoDir, "src/consumer.mjs"), "utf8"))).toBe(sha256(beforeConsumer));
    expect(fs.readFileSync(path.join(repoDir, "src/homonym.mjs"), "utf8")).toBe(beforeHomonym);
    const stagedAfter = execFileSync("git", ["diff", "--cached"], {
      cwd: repoDir,
      encoding: "utf8",
      windowsHide: true,
    });
    expect(stagedAfter).toBe(stagedBefore);

    // 6. Second refactor -> manual user edit creates conflict -> Undo blocked (409) & manual edit preserved
    const call2 = makeToolContext({
      cwd: repoDir,
      callId: "q02-call-2",
      baseDataDir: dataDir,
      args: {
        safe_refactor: true,
        base_data_dir: dataDir,
        task_id: "task-q02-2",
        allowed_scope: ["src/parser.mjs", "src/consumer.mjs"],
        protecting_tests: ["tests/parser.test.mjs"],
        refactor_edits: [
          {
            file: "src/parser.mjs",
            expectedBeforeHash: sha256(beforeParser),
            expectedSymbol: "parseLegacy",
            nextContent: afterParser,
          },
          {
            file: "src/consumer.mjs",
            expectedBeforeHash: sha256(beforeConsumer),
            expectedSymbol: "parseLegacy",
            nextContent: afterConsumer,
          },
        ],
      },
    });
    await handleBatchEditFiles(call2.context);
    const toolRes2 = JSON.parse(call2.chatMessages[0]!.content) as { ok: boolean; groupId: string };
    expect(toolRes2.ok).toBe(true);

    const manualUserEdit = "export function parseRecord(input) { return String(input).trim().toUpperCase(); } // manual\n";
    fs.writeFileSync(path.join(repoDir, "src/parser.mjs"), manualUserEdit, "utf8");

    const conflictPreviewRes = await reviewUndoGET(
      new Request(
        `http://127.0.0.1:3000/api/checkpoints/review-undo?workspaceRoot=${encodeURIComponent(repoDir)}&groupId=${encodeURIComponent(toolRes2.groupId)}`
      )
    );
    expect(conflictPreviewRes.status).toBe(200);
    const conflictPreview = (await conflictPreviewRes.json()) as {
      preview: { hasConflict: boolean; previewFingerprint: string; groupVersion: number };
    };
    expect(conflictPreview.preview.hasConflict).toBe(true);

    const conflictUndoRes = await reviewUndoPOST(
      new Request("http://127.0.0.1:3000/api/checkpoints/review-undo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply_undo",
          workspaceRoot: repoDir,
          groupId: toolRes2.groupId,
          previewFingerprint: conflictPreview.preview.previewFingerprint,
          expectedGroupVersion: conflictPreview.preview.groupVersion,
          receiptKey: "q02-undo-conflict",
        }),
      })
    );
    expect(conflictUndoRes.status).toBe(409);
    expect(fs.readFileSync(path.join(repoDir, "src/parser.mjs"), "utf8")).toBe(manualUserEdit);

    // 7. Record connected backend Q02 evidence and validate via anti-false-claim evaluator
    const currentSha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
    const evidenceFile = path.join(tmpRoot, "q02-connected.json");
    fs.writeFileSync(
      evidenceFile,
      JSON.stringify({ groupId: toolRes.groupId, conflictGroupId: toolRes2.groupId, restored: true, conflictStatus: 409 }),
      "utf8"
    );
    const record: JourneyEvidenceRecord = {
      id: "Q02",
      journeyId: "q02-connected-backend",
      rootRunId: "q02-call-1",
      childRunIds: ["q02-call-2"],
      childLinks: [{ childRunId: "q02-call-2", parentRunId: "q02-call-1", relation: "retry" }],
      sha: currentSha,
      environment: "node-fixture",
      attempt: 1,
      expected: "Red-to-green refactor via tool records group, survives DB reload, Undo restores bytes, conflict preserves manual edit",
      observed: `restored=${undoJson.receipt.restoredPaths.length}, conflictStatus=${conflictUndoRes.status}`,
      oracle: {
        checked: true,
        passed: true,
        summary: "Verified red->green node --test, SQLite reopen, disk byte hashes, staged diff, and 409 conflict preservation",
        source: "disk",
      },
      assertions: { executed: 12, passed: 12, failed: 0, skipped: 0 },
      exitCode: 0,
      claimedStatus: "PASS",
      status: "PASS",
      evidenceTier: "connected",
      scopeOk: true,
      writerIncidents: 0,
      artifacts: [evidenceFile],
      limitations: [
        "Backend tool->SQLite->API->disk connected flow; browser UI click confirmation remains separately exercised in tests/e2e/n4-73-undo-panel.spec.ts.",
      ],
    };
    const audit = evaluateJourneyEvidenceRecord(record, { expectedSha: currentSha, checkArtifactsOnDisk: true });
    expect(audit.valid).toBe(true);
    const metrics = computeQualityMetrics([record]);
    expect(metrics.connectedCount).toBe(1);
    expect(metrics.verifiedCompletionRate).toBe(1);
  });
});
