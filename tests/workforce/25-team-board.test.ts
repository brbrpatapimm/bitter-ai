import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  applyTeamBoardUpdate,
  getTeamBoardSnapshot,
  inspectTeamArtifact,
  reconcileBoardStreamSeq,
  recordTeamArtifact,
  upsertTeamBoardItem,
} from "@/lib/workforce/team-board";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 25 · Shared team board and inspectable versioned results (WF25A–WF25C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-wf25-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("WF25A: Two workers (one succeeded, one failed) report partial group status with separate outcomes and revision-matched diff/test evidence", () => {
    const up = upsertTeamBoardItem({
      taskId: "task-board-25a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Fix CRLF parser & update docs",
      assigneeAgentId: "lead",
      threadId: "thr-1",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(up.eventSeq).toBeGreaterThan(0);

    const diffPath = path.join(fx.rootDir, "rev1.diff");
    fs.writeFileSync(diffPath, "--- a/src/parser.ts\n+++ b/src/parser.ts\n", "utf8");

    const diffArt = recordTeamArtifact({
      taskId: "task-board-25a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      revision: 1,
      kind: "diff",
      baselineSha: fx.headSha,
      targetSha: "rev1-sha",
      locatorPath: diffPath,
      preview: "Changed split to handle CRLF",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });

    const testArt = recordTeamArtifact({
      taskId: "task-board-25a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      revision: 1,
      kind: "test",
      command: "npm run test:unit -- parser.test.ts",
      exitCode: 1,
      passedCount: 1,
      failedCount: 1,
      skippedCount: 0,
      durationMs: 420,
      preview: "1 passed, 1 failed (docs check failed)",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 150,
      baseDataDir: fx.dataDir,
    });

    const upd = applyTeamBoardUpdate({
      taskId: "task-board-25a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      revision: 1,
      attempt: 1,
      verificationStatus: "failed",
      requestedApplyStatus: "awaiting_approval",
      childOutcomes: [
        {
          childId: "w-coder",
          agentId: "coder",
          role: "coder",
          attempt: 1,
          status: "succeeded",
          summary: "Parser updated in isolated worktree",
          unappliedChanges: ["src/parser.ts"],
          updatedAt: WORKFORCE_SIMULATED_NOW_MS + 200,
        },
        {
          childId: "w-docs",
          agentId: "docs",
          role: "coder",
          attempt: 1,
          status: "failed",
          summary: "Docs lint check failed",
          unappliedChanges: ["README.md"],
          updatedAt: WORKFORCE_SIMULATED_NOW_MS + 210,
        },
      ],
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 220,
      baseDataDir: fx.dataDir,
    });
    expect(upd.ok).toBe(true);
    if (!upd.ok) return;
    // Separate executionStage, verificationStatus, applyStatus — never forced into "done"
    expect(upd.item.executionStage).toBe("partial");
    expect(upd.item.verificationStatus).toBe("failed");
    expect(upd.item.applyStatus).toBe("not_ready");
    expect(upd.item.childOutcomes).toHaveLength(2);

    const diffCheck = inspectTeamArtifact({
      artifactId: diffArt.artifactId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(diffCheck.ok && diffCheck.available).toBe(true);
    const testCheck = inspectTeamArtifact({
      artifactId: testArt.artifactId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(testCheck.ok && testCheck.available && testCheck.artifact.exitCode === 1).toBe(true);
  });

  test("WF25B: Deleting fixture artifact marks evidence unavailable and holds apply; stale old success event after newer failure cannot regress board", () => {
    upsertTeamBoardItem({
      taskId: "task-board-25b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Artifact integrity & monotonic guard",
      assigneeAgentId: "coder",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });

    const artFile = path.join(fx.rootDir, "patch-25b.diff");
    fs.writeFileSync(artFile, "diff --git a/a.ts b/a.ts\n", "utf8");
    const art = recordTeamArtifact({
      taskId: "task-board-25b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      revision: 2,
      kind: "diff",
      locatorPath: artFile,
      preview: "Patch rev 2",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });

    // Delete artifact on disk before apply check!
    fs.rmSync(artFile, { force: true });

    const inspectDeleted = inspectTeamArtifact({
      artifactId: art.artifactId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(inspectDeleted.ok).toBe(true);
    if (inspectDeleted.ok) {
      expect(inspectDeleted.available).toBe(false);
    }

    // Attempt 2 failed with missing artifact -> applyStatus held as `held_missing_evidence`
    const failAttempt2 = applyTeamBoardUpdate({
      taskId: "task-board-25b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      revision: 2,
      attempt: 2,
      verificationStatus: "failed",
      requestedApplyStatus: "awaiting_approval",
      childOutcomes: [
        {
          childId: "c1",
          agentId: "coder",
          role: "coder",
          attempt: 2,
          status: "failed",
          summary: "Tests failed on attempt 2",
          unappliedChanges: [],
          updatedAt: WORKFORCE_SIMULATED_NOW_MS + 300,
        },
      ],
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 300,
      baseDataDir: fx.dataDir,
    });
    expect(failAttempt2.ok).toBe(true);
    if (!failAttempt2.ok) return;
    expect(failAttempt2.item.executionStage).toBe("failed");
    expect(failAttempt2.item.applyStatus).toBe("held_missing_evidence");

    // Stale attempt 1 success event arrives late -> MUST BE IGNORED, never regresses failure!
    const lateOldSuccess = applyTeamBoardUpdate({
      taskId: "task-board-25b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      revision: 2,
      attempt: 1,
      verificationStatus: "passed",
      requestedApplyStatus: "applied",
      childOutcomes: [
        {
          childId: "c1",
          agentId: "coder",
          role: "coder",
          attempt: 1,
          status: "succeeded",
          summary: "Old attempt 1 success",
          unappliedChanges: [],
          updatedAt: WORKFORCE_SIMULATED_NOW_MS + 200,
        },
      ],
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 400,
      baseDataDir: fx.dataDir,
    });
    expect(lateOldSuccess.ok).toBe(true);
    if (!lateOldSuccess.ok) return;
    expect(lateOldSuccess.ignoredStale).toBe(true);
    expect(lateOldSuccess.item.executionStage).toBe("failed");
    expect(lateOldSuccess.item.applyStatus).toBe("held_missing_evidence");
  });

  test("WF25C: Stream disconnect + sequence gap triggers consistent snapshot reload across two windows with zero duplicate cards", () => {
    const r1 = upsertTeamBoardItem({
      taskId: "task-sync-1",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Shared Task 1",
      assigneeAgentId: "coder",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    const r2 = upsertTeamBoardItem({
      taskId: "task-sync-2",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      title: "Shared Task 2",
      assigneeAgentId: "checker",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });

    // Simulate missed event seq between window's lastEventSeq (r1) and a future seq (r2 + 2)
    expect(
      reconcileBoardStreamSeq({ clientLastEventSeq: r1.eventSeq, incomingEventSeq: r1.eventSeq })
    ).toBe("ignore_duplicate");
    expect(
      reconcileBoardStreamSeq({
        clientLastEventSeq: r1.eventSeq,
        incomingEventSeq: r2.eventSeq + 2,
      })
    ).toBe("resync_snapshot_required");

    // Two windows resync fresh snapshots concurrently -> identical consistent item set, zero duplicates
    const win1 = getTeamBoardSnapshot({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    const win2 = getTeamBoardSnapshot({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(win1.lastEventSeq).toBe(win2.lastEventSeq);
    expect(win1.items.map((i) => i.taskId)).toEqual(win2.items.map((i) => i.taskId));
    expect(new Set(win1.items.map((i) => i.taskId)).size).toBe(2);
  });
});
