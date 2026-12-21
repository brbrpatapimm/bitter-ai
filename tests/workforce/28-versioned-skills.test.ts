import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  finishAndSaveTeachDraft,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import {
  approveSkillVersion,
  createSkillVersionFromDraft,
  diffSkillVersions,
  getRoutineSkillPin,
  matchApprovedSkillsWithReason,
  pinRoutineToSkillVersion,
  recordSkillVersionRunTelemetry,
  replaySkillVersionOffline,
  revokeSkillVersion,
  type SkillReplayFixture,
} from "@/lib/workforce/versioned-skills";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 28 · Immutable versioned skills from approved demonstrations (WF28A–WF28C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    resetTeachListenersOnRestart();
    fx = createWorkforceFixtureSandbox("bitter-wf28-");
  });

  afterEach(() => {
    resetTeachListenersOnRestart();
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  function buildDraft(title: string) {
    startTeachRecording({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
    });
    recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "git_status",
      args: { branch: "main" },
    });
    recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "run_verification",
      args: { kind: "test", file: `${fx.projectARoot}/src/parser.ts` },
    });
    recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "draft_patch",
      args: { file: `${fx.projectARoot}/src/parser.ts` },
    });
    const saved = finishAndSaveTeachDraft({
      ownerId: fx.profiles.p1,
      title,
      baseDataDir: fx.dataDir,
    });
    if (!saved.ok) throw new Error(saved.error);
    return saved.draft;
  }

  const twoPassingFixtures: SkillReplayFixture[] = [
    {
      fixtureId: "fx-repo-alpha",
      repoName: "org/alpha",
      branch: "main",
      workspaceRoot: "/tmp/alpha",
      testsPass: true,
      allowedTools: ["git_status", "run_verification", "draft_patch"],
    },
    {
      fixtureId: "fx-repo-beta",
      repoName: "org/beta",
      branch: "release-2",
      workspaceRoot: "/tmp/beta",
      testsPass: true,
      allowedTools: ["git_status", "run_verification", "draft_patch"],
    },
  ];

  test("WF28A: Replay v1 across two distinct repos/branches/paths passes without old paths and records one approved active version", () => {
    const draft = buildDraft("Safe PR verify + draft");
    const v1 = createSkillVersionFromDraft({
      draft,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(v1.copiedGrants).toEqual([]);
    expect(v1.state).toBe("draft");

    // Draft is NOT eligible in matcher & cannot be approved before replay
    expect(
      matchApprovedSkillsWithReason({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })[0].eligible
    ).toBe(false);
    expect(
      approveSkillVersion({
        skillId: v1.skillId,
        version: 1,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        decisionSource: "user",
        baseDataDir: fx.dataDir,
      }).ok
    ).toBe(false);

    // Offline replay across 2 distinct repo/branch/path fixtures passes!
    const replay = replaySkillVersionOffline({
      skillId: v1.skillId,
      version: 1,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fixtures: twoPassingFixtures,
      baseDataDir: fx.dataDir,
    });
    expect(replay.ok && replay.report.passed).toBe(true);
    if (!replay.ok) return;
    expect(replay.report.distinctRepos).toBe(2);
    expect(replay.report.hardcodedPathDetected).toBe(false);

    // Model cannot self-approve; explicit user approval promotes v1
    expect(
      approveSkillVersion({
        skillId: v1.skillId,
        version: 1,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        decisionSource: "model",
        baseDataDir: fx.dataDir,
      }).ok
    ).toBe(false);

    const approved = approveSkillVersion({
      skillId: v1.skillId,
      version: 1,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      decisionSource: "user",
      baseDataDir: fx.dataDir,
    });
    expect(approved.ok).toBe(true);
    const active = matchApprovedSkillsWithReason({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    }).filter((m) => m.eligible);
    expect(active).toHaveLength(1);
    expect(active[0].version).toBe(1);
  });

  test("WF28B: Failing test before draft or revoked tool permission halts subsequent steps cleanly", () => {
    const draft = buildDraft("Precondition guarded skill");
    const v1 = createSkillVersionFromDraft({
      draft,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });

    // Case 1: Tests fail in fixture 1 -> draft_patch MUST NOT run!
    const failTestsReplay = replaySkillVersionOffline({
      skillId: v1.skillId,
      version: 1,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fixtures: [
        { ...twoPassingFixtures[0], testsPass: false },
        twoPassingFixtures[1],
      ],
      baseDataDir: fx.dataDir,
    });
    expect(failTestsReplay.ok && failTestsReplay.report.passed).toBe(false);
    if (failTestsReplay.ok) {
      expect(failTestsReplay.report.executedSteps.some((s) => s.includes("draft_patch"))).toBe(false);
    }

    // Case 2: Verification/shell permission revoked -> halts immediately without running unpermitted tool
    const revokedToolReplay = replaySkillVersionOffline({
      skillId: v1.skillId,
      version: 1,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fixtures: [
        { ...twoPassingFixtures[0], allowedTools: ["git_status"] },
        twoPassingFixtures[1],
      ],
      baseDataDir: fx.dataDir,
    });
    expect(revokedToolReplay.ok && revokedToolReplay.report.passed).toBe(false);
    if (revokedToolReplay.ok) {
      expect(revokedToolReplay.report.executedSteps.some((s) => s.includes("run_verification"))).toBe(
        false
      );
    }
  });

  test("WF28C: Faulty v2 revocation holds routine pinned to v2 without silent switch, and valid v1 can be explicitly re-selected", () => {
    const d1 = buildDraft("Flow v1");
    const v1 = createSkillVersionFromDraft({
      draft: d1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    replaySkillVersionOffline({
      skillId: v1.skillId,
      version: 1,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fixtures: twoPassingFixtures,
      baseDataDir: fx.dataDir,
    });
    approveSkillVersion({
      skillId: v1.skillId,
      version: 1,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      decisionSource: "user",
      baseDataDir: fx.dataDir,
    });

    // Pin routine to v1; create & approve v2 (with wider tool) -> routine stays pinned to v1 (no silent upgrade!)
    pinRoutineToSkillVersion({
      routineId: "rout-pr-1",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      skillId: v1.skillId,
      version: 1,
      baseDataDir: fx.dataDir,
    });

    const d2 = buildDraft("Flow v2");
    const v2 = createSkillVersionFromDraft({
      skillId: v1.skillId,
      draft: d2,
      workspaceRoot: fx.projectARoot,
      extraTools: ["run_command"],
      baseDataDir: fx.dataDir,
    });
    const diff = diffSkillVersions(v1, v2);
    expect(diff.permissionWidened).toBe(true);
    expect(diff.addedTools).toContain("run_command");

    replaySkillVersionOffline({
      skillId: v1.skillId,
      version: 2,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fixtures: twoPassingFixtures,
      baseDataDir: fx.dataDir,
    });
    approveSkillVersion({
      skillId: v1.skillId,
      version: 2,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      decisionSource: "user",
      baseDataDir: fx.dataDir,
    });
    expect(
      getRoutineSkillPin({
        routineId: "rout-pr-1",
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })?.pinnedVersion
    ).toBe(1);

    // Explicitly switch routine to v2, record procedure failure, then revoke v2 -> routine held (NOT silently switched!)
    pinRoutineToSkillVersion({
      routineId: "rout-pr-1",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      skillId: v1.skillId,
      version: 2,
      baseDataDir: fx.dataDir,
    });
    const tel = recordSkillVersionRunTelemetry({
      skillId: v1.skillId,
      version: 2,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      outcome: "procedure_failure",
      baseDataDir: fx.dataDir,
    });
    expect(tel?.procedureFailures).toBe(1);

    const revoked = revokeSkillVersion({
      skillId: v1.skillId,
      version: 2,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      reason: "Procedure regression",
      baseDataDir: fx.dataDir,
    });
    expect(revoked.ok).toBe(true);
    if (revoked.ok) expect(revoked.heldRoutineIds).toEqual(["rout-pr-1"]);

    const heldPin = getRoutineSkillPin({
      routineId: "rout-pr-1",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(heldPin?.status).toBe("held_version_revoked");
    expect(heldPin?.pinnedVersion).toBe(2);

    // User explicitly rolls back routine to valid v1 -> active again!
    const rolledBack = pinRoutineToSkillVersion({
      routineId: "rout-pr-1",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      skillId: v1.skillId,
      version: 1,
      baseDataDir: fx.dataDir,
    });
    expect(rolledBack.ok && rolledBack.pin.status === "active" && rolledBack.pin.pinnedVersion === 1).toBe(
      true
    );
  });
});
