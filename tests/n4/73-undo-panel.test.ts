import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeCodeGraphDb } from "@/lib/code-graph/db";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { executeSafeRefactorBatch } from "@/lib/file-batch/safe-refactor";
import {
  applyRefactorGroupUndo,
  listRefactorGroupsForWorkspace,
  previewRefactorGroupUndo,
} from "@/lib/checkpoints/review-undo";
import { openWorkforceDb } from "@/lib/workforce/agent-profiles";

function sha256(content: string): string {
  return crypto.createHash("sha256").update(content, "utf8").digest("hex");
}

describe("Card 73 · Undo group lookup, active-proposal visibility, 2-tab sync & idempotent recovery (N73A–N73C / Q02)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let repoA: string;
  let repoB: string;

  const gitIn = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });

  function initFixtureRepo(dir: string) {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    gitIn(dir, "init", "-q");
    gitIn(dir, "config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(dir, "src/parser.ts"), "export function parseFmt(x: string) { return x.trim(); }\n", "utf8");
    fs.writeFileSync(path.join(dir, "src/a.ts"), "import { parseFmt } from './parser';\nexport const a = () => parseFmt('a');\n", "utf8");
    fs.writeFileSync(path.join(dir, "src/b.ts"), "import { parseFmt } from './parser';\nexport const b = () => parseFmt('b');\n", "utf8");
    fs.writeFileSync(path.join(dir, "src/staged-control.ts"), "export const keepStaged = 1;\n", "utf8");
    gitIn(dir, "add", "-A");
    gitIn(dir, "-c", "user.name=Fixture", "-c", "user.email=fix@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "init");

    // Stage an unrelated user change before refactor
    fs.writeFileSync(path.join(dir, "src/staged-control.ts"), "export const keepStaged = 2;\n", "utf8");
    gitIn(dir, "add", "src/staged-control.ts");
  }

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n73-"));
    dataDir = path.join(tmpRoot, "data");
    repoA = path.join(tmpRoot, "ws-alpha");
    repoB = path.join(tmpRoot, "ws-beta");
    fs.mkdirSync(dataDir, { recursive: true });
    initFixtureRepo(repoA);
    initFixtureRepo(repoB);
  });

  afterEach(() => {
    closeCodeGraphDb();
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  async function runCard72Refactor(repo: string, ownerId: string, taskId: string, suffix: string) {
    const parserBefore = fs.readFileSync(path.join(repo, "src/parser.ts"), "utf8");
    const aBefore = fs.readFileSync(path.join(repo, "src/a.ts"), "utf8");
    const bBefore = fs.readFileSync(path.join(repo, "src/b.ts"), "utf8");
    const res = await executeSafeRefactorBatch({
      cwd: repo,
      batchId: `batch-${suffix}`,
      checkpointId: `cp-${suffix}`,
      ownerId,
      taskId,
      baseDataDir: dataDir,
      allowedScopeFiles: ["src/parser.ts", "src/a.ts", "src/b.ts"],
      edits: [
        {
          file: "src/parser.ts",
          expectedBeforeHash: sha256(parserBefore),
          expectedSymbol: "parseFmt",
          nextContent: parserBefore.replaceAll("parseFmt", "parseRecord"),
        },
        {
          file: "src/a.ts",
          expectedBeforeHash: sha256(aBefore),
          expectedSymbol: "parseFmt",
          nextContent: aBefore.replaceAll("parseFmt", "parseRecord"),
        },
        {
          file: "src/b.ts",
          expectedBeforeHash: sha256(bBefore),
          expectedSymbol: "parseFmt",
          nextContent: bBefore.replaceAll("parseFmt", "parseRecord"),
        },
      ],
    });
    expect(res.ok).toBe(true);
    expect(res.groupId).toBeTruthy();
    return res.groupId;
  }

  test("N73A: Tool-created refactor group is discovered via server read-model after DB reopen, scoped per owner/workspace/task, and Undo restores 3 files while preserving Git staging", async () => {
    const beforeHashes = {
      parser: sha256(fs.readFileSync(path.join(repoA, "src/parser.ts"), "utf8")),
      a: sha256(fs.readFileSync(path.join(repoA, "src/a.ts"), "utf8")),
      b: sha256(fs.readFileSync(path.join(repoA, "src/b.ts"), "utf8")),
    };
    const stagedBefore = gitIn(repoA, "diff", "--cached");

    const groupA = await runCard72Refactor(repoA, "owner-alpha", "conv-task-1", "a1");
    await runCard72Refactor(repoB, "owner-alpha", "conv-task-other-ws", "b1");

    // Simulate closing panel and reopening DB on fresh load
    closeWorkforceDb(dataDir);

    // Different conversation in same workspace must NOT auto-select conv-task-1's group
    const otherConvListing = listRefactorGroupsForWorkspace({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      taskId: "conv-task-other",
      baseDataDir: dataDir,
    });
    expect(otherConvListing.restorable.map((g) => g.groupId)).toEqual([groupA]);
    expect(otherConvListing.recommendedGroupId).toBeNull();

    // Another owner cannot see owner-alpha's groups
    const otherOwnerListing = listRefactorGroupsForWorkspace({
      ownerId: "owner-beta",
      workspaceRoot: repoA,
      baseDataDir: dataDir,
    });
    expect(otherOwnerListing.groups).toHaveLength(0);

    // Matching conversation discovers groupA automatically without fake prop injection
    const listing = listRefactorGroupsForWorkspace({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      taskId: "conv-task-1",
      baseDataDir: dataDir,
    });
    expect(listing.recommendedGroupId).toBe(groupA);
    expect(listing.restorable).toHaveLength(1);
    expect(listing.conflict).toHaveLength(0);
    expect(listing.restored).toHaveLength(0);

    const preview = previewRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: listing.recommendedGroupId!,
      baseDataDir: dataDir,
    })!;
    expect(preview.entries).toHaveLength(3);
    expect(preview.groupVersion).toBeGreaterThan(0);

    const undone = applyRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: preview.groupId,
      previewFingerprint: preview.previewFingerprint,
      expectedGroupVersion: preview.groupVersion,
      receiptKey: `undo-${preview.groupId}-${preview.previewFingerprint}`,
      baseDataDir: dataDir,
    });
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.receipt.restoredPaths.sort()).toEqual(["src/a.ts", "src/b.ts", "src/parser.ts"]);

    // Verify exact disk hashes restored and Git staging untouched
    expect(sha256(fs.readFileSync(path.join(repoA, "src/parser.ts"), "utf8"))).toBe(beforeHashes.parser);
    expect(sha256(fs.readFileSync(path.join(repoA, "src/a.ts"), "utf8"))).toBe(beforeHashes.a);
    expect(sha256(fs.readFileSync(path.join(repoA, "src/b.ts"), "utf8"))).toBe(beforeHashes.b);
    expect(gitIn(repoA, "diff", "--cached")).toBe(stagedBefore);

    // Reopen DB and verify Tab A sees the group categorized as "restored" with receipt
    closeWorkforceDb(dataDir);
    const afterListing = listRefactorGroupsForWorkspace({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      taskId: "conv-task-1",
      baseDataDir: dataDir,
    });
    expect(afterListing.restored).toHaveLength(1);
    expect(afterListing.restored[0].latestReceipt?.receiptId).toBe(undone.receipt.receiptId);
  });

  test("N73B: Manual edit after preview or workspace mismatch rejects stale confirmation with 409 conflict details and preserves user edit", async () => {
    const groupA = await runCard72Refactor(repoA, "owner-alpha", "conv-task-2", "a2");
    const stalePreview = previewRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: groupA,
      baseDataDir: dataDir,
    })!;

    // 1. Applying groupA preview against switched workspace repoB is rejected (404)
    const wrongWs = applyRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoB,
      groupId: groupA,
      previewFingerprint: stalePreview.previewFingerprint,
      expectedGroupVersion: stalePreview.groupVersion,
      receiptKey: "undo-wrong-ws",
      baseDataDir: dataDir,
    });
    expect(wrongWs.ok).toBe(false);
    if (!wrongWs.ok) expect(wrongWs.status).toBe(404);

    // 2. Manual user edit in editor after preview triggers 409 conflict with 3-state diff
    const manualContent = "import { parseRecord } from './parser';\nexport const b = () => parseRecord('manual-edit');\n";
    fs.writeFileSync(path.join(repoA, "src/b.ts"), manualContent, "utf8");

    const listingConflict = listRefactorGroupsForWorkspace({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      taskId: "conv-task-2",
      baseDataDir: dataDir,
    });
    expect(listingConflict.conflict.map((g) => g.groupId)).toEqual([groupA]);

    const rejected = applyRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: groupA,
      previewFingerprint: stalePreview.previewFingerprint,
      expectedGroupVersion: stalePreview.groupVersion,
      receiptKey: "undo-stale-after-edit",
      baseDataDir: dataDir,
    });
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.status).toBe(409);
    expect(rejected.preview?.hasConflict).toBe(true);
    const conflictEntry = rejected.preview?.entries.find((e) => e.relativePath === "src/b.ts");
    expect(conflictEntry?.status).toBe("conflict_manual_edit");
    expect(conflictEntry?.currentPreview).toContain("manual-edit");

    // Manual edit on disk is completely preserved
    expect(fs.readFileSync(path.join(repoA, "src/b.ts"), "utf8")).toBe(manualContent);
  });

  test("N73C: Disconnect after restore before response, reload, and retry emits single idempotent receipt and keeps post-restore edits intact", async () => {
    const groupA = await runCard72Refactor(repoA, "owner-alpha", "conv-task-3", "a3");
    const preview = previewRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: groupA,
      baseDataDir: dataDir,
    })!;

    // First apply commits to disk & DB, then client disconnects before receiving response
    const first = applyRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: groupA,
      previewFingerprint: preview.previewFingerprint,
      expectedGroupVersion: preview.groupVersion,
      receiptKey: `undo-${groupA}-${preview.previewFingerprint}`,
      baseDataDir: dataDir,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // User makes a brand-new edit AFTER restore completed
    const postRestoreEdit = "export function parseFmt(x: string) { return x.trim().toUpperCase(); } // post-restore edit\n";
    fs.writeFileSync(path.join(repoA, "src/parser.ts"), postRestoreEdit, "utf8");

    // Simulate reload (DB reopen) and retry both with same key and new key on stale fingerprint
    closeWorkforceDb(dataDir);

    const retrySameKey = applyRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: groupA,
      previewFingerprint: preview.previewFingerprint,
      expectedGroupVersion: preview.groupVersion,
      receiptKey: `undo-${groupA}-${preview.previewFingerprint}`,
      baseDataDir: dataDir,
    });
    expect(retrySameKey.ok).toBe(true);
    if (!retrySameKey.ok) return;
    expect(retrySameKey.receipt.idempotent).toBe(true);
    expect(retrySameKey.receipt.receiptId).toBe(first.receipt.receiptId);

    const retryAfterReloadDifferentKey = applyRefactorGroupUndo({
      ownerId: "owner-alpha",
      workspaceRoot: repoA,
      groupId: groupA,
      previewFingerprint: preview.previewFingerprint,
      expectedGroupVersion: preview.groupVersion,
      receiptKey: "undo-retry-new-key-after-reload",
      baseDataDir: dataDir,
    });
    expect(retryAfterReloadDifferentKey.ok).toBe(true);
    if (!retryAfterReloadDifferentKey.ok) return;
    expect(retryAfterReloadDifferentKey.receipt.idempotent).toBe(true);
    expect(retryAfterReloadDifferentKey.receipt.receiptId).toBe(first.receipt.receiptId);

    // Exactly ONE receipt row exists in SQLite
    const db = openWorkforceDb(dataDir);
    const countRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM refactor_undo_receipts WHERE group_id = ?")
      .get(groupA) as { cnt: number };
    expect(Number(countRow.cnt)).toBe(1);

    // Post-restore user edit was NOT overwritten!
    expect(fs.readFileSync(path.join(repoA, "src/parser.ts"), "utf8")).toBe(postRestoreEdit);
  });
});
