import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  applyRefactorGroupUndo,
  previewRefactorGroupUndo,
  recordRefactorGroupCheckpoint,
} from "@/lib/checkpoints/review-undo";

describe("Card 54 · Refactor group diff review & 3-state safe Undo (FK54A–FK54C)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let repoDir: string;

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repoDir, encoding: "utf8", windowsHide: true });

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk54-"));
    dataDir = path.join(tmpRoot, "data");
    repoDir = path.join(tmpRoot, "repo");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });

    git("init", "-q");
    git("config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(repoDir, "src/a.ts"), "export const a = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src/b.ts"), "export const b = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src/c.ts"), "export const c = 1;\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src/user-staged.ts"), "export const staged = 1;\n", "utf8");
    git("add", "-A");
    git("-c", "user.name=Fixture", "-c", "user.email=fix@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "init");

    // User stages an unrelated edit BEFORE refactor Undo
    fs.writeFileSync(path.join(repoDir, "src/user-staged.ts"), "export const staged = 2;\n", "utf8");
    git("add", "src/user-staged.ts");
  });

  afterEach(() => {
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function applyAndRecordRefactorGroup() {
    const beforeA = "export const a = 1;\n";
    const beforeB = "export const b = 1;\n";
    const beforeC = "export const c = 1;\n";
    const afterA = "export const a = 2;\n";
    const afterB = "export const b = 2;\n";
    const afterC = "export const c = 2;\n";

    fs.writeFileSync(path.join(repoDir, "src/a.ts"), afterA, "utf8");
    fs.writeFileSync(path.join(repoDir, "src/b.ts"), afterB, "utf8");
    fs.writeFileSync(path.join(repoDir, "src/c.ts"), afterC, "utf8");

    recordRefactorGroupCheckpoint({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      taskId: "task-54",
      protectingTests: ["tests/a.test.ts", "tests/b.test.ts"],
      files: [
        { relativePath: "src/a.ts", changeKind: "modified", beforeContent: beforeA, afterContent: afterA, author: "coder" },
        { relativePath: "src/b.ts", changeKind: "modified", beforeContent: beforeB, afterContent: afterB, author: "coder" },
        { relativePath: "src/c.ts", changeKind: "modified", beforeContent: beforeC, afterContent: afterC, author: "coder" },
      ],
      baseDataDir: dataDir,
    });
  }

  test("FK54A: Reviews 3-file refactor group with protecting tests and Undo restores originals while keeping user Git staging intact", () => {
    applyAndRecordRefactorGroup();
    const stagedBefore = git("diff", "--cached");

    const preview = previewRefactorGroupUndo({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      baseDataDir: dataDir,
    });
    expect(preview).not.toBeNull();
    expect(preview!.entries).toHaveLength(3);
    expect(preview!.protectingTests).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
    expect(preview!.hasConflict).toBe(false);

    const undone = applyRefactorGroupUndo({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      previewFingerprint: preview!.previewFingerprint,
      receiptKey: "rcpt-54a",
      baseDataDir: dataDir,
    });
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.receipt.restoredPaths).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(undone.receipt.evidenceInvalidated).toBe(true);

    // Originals restored cleanly
    expect(fs.readFileSync(path.join(repoDir, "src/a.ts"), "utf8")).toBe("export const a = 1;\n");
    expect(fs.readFileSync(path.join(repoDir, "src/b.ts"), "utf8")).toBe("export const b = 1;\n");
    expect(fs.readFileSync(path.join(repoDir, "src/c.ts"), "utf8")).toBe("export const c = 1;\n");

    // User's staged diff is byte-for-byte identical!
    expect(git("diff", "--cached")).toBe(stagedBefore);
  });

  test("FK54B: Editing a target file after preview rejects stale Undo confirmation and returns 3-state comparison", () => {
    applyAndRecordRefactorGroup();
    const stalePreview = previewRefactorGroupUndo({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      baseDataDir: dataDir,
    })!;

    // User manually edits src/b.ts after preview was generated
    fs.writeFileSync(path.join(repoDir, "src/b.ts"), "export const b = 999; // manual user edit\n", "utf8");

    const rejected = applyRefactorGroupUndo({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      previewFingerprint: stalePreview.previewFingerprint,
      receiptKey: "rcpt-54b",
      baseDataDir: dataDir,
    });
    expect(rejected.ok).toBe(false);
    if (rejected.ok) return;
    expect(rejected.status).toBe(409);
    expect(rejected.reason).toMatch(/Stale Undo preview/i);
    const bEntry = rejected.preview?.entries.find((e) => e.relativePath === "src/b.ts");
    expect(bEntry?.status).toBe("conflict_manual_edit");
    expect(bEntry?.beforePreview).toContain("b = 1");
    expect(bEntry?.agentPreview).toContain("b = 2");
    expect(bEntry?.currentPreview).toContain("b = 999");

    // Manual edit preserved on disk
    expect(fs.readFileSync(path.join(repoDir, "src/b.ts"), "utf8")).toContain("manual user edit");
  });

  test("FK54C: Retry after disconnect returns the exact same receipt and never deletes a new user file", () => {
    applyAndRecordRefactorGroup();
    const preview = previewRefactorGroupUndo({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      baseDataDir: dataDir,
    })!;

    // User creates a brand-new unrelated file
    const newUserFile = path.join(repoDir, "src/my-new-notes.txt");
    fs.writeFileSync(newUserFile, "keep my file\n", "utf8");

    const first = applyRefactorGroupUndo({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      previewFingerprint: preview.previewFingerprint,
      receiptKey: "rcpt-54c-same",
      baseDataDir: dataDir,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Simulate disconnect & DB reopen before client received response
    closeWorkforceDb(dataDir);

    const retry = applyRefactorGroupUndo({
      ownerId: "owner-1",
      workspaceRoot: repoDir,
      groupId: "grp-refactor-1",
      previewFingerprint: preview.previewFingerprint,
      receiptKey: "rcpt-54c-same",
      baseDataDir: dataDir,
    });
    expect(retry.ok).toBe(true);
    if (!retry.ok) return;
    expect(retry.receipt.idempotent).toBe(true);
    expect(retry.receipt.receiptId).toBe(first.receipt.receiptId);

    // Brand-new user file was NEVER deleted
    expect(fs.existsSync(newUserFile)).toBe(true);
    expect(fs.readFileSync(newUserFile, "utf8")).toBe("keep my file\n");
  });
});
