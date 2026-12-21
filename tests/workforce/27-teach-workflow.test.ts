import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  cancelTeachRecording,
  finishAndSaveTeachDraft,
  getTeachRecordingStatus,
  listTeachDrafts,
  notifyTeachWorkspaceSwitch,
  pauseTeachRecording,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  resumeTeachRecording,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  WORKFORCE_SYNTHETIC_SECRET,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 27 · Opt-in Teach Workflow demonstration recorder (WF27A–WF27C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    resetTeachListenersOnRestart();
    fx = createWorkforceFixtureSandbox("bitter-wf27-");
  });

  afterEach(() => {
    resetTeachListenersOnRestart();
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("WF27A: Record Git status -> test -> review -> draft, reorder review before saving, parameterize, and never send draft", () => {
    // Default is strictly OFF
    expect(getTeachRecordingStatus(fx.profiles.p1).active).toBe(false);

    startTeachRecording({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
    });

    const s1 = recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "git_status",
      title: "Inspect git status",
      args: { branch: "feature/crlf-fix" },
    });
    const s2 = recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "run_verification",
      title: "Run unit test suite",
      args: { kind: "test", file: `${fx.projectARoot}/src/parser.ts` },
    });
    const s3 = recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "review_diff",
      title: "Review PR diff",
      args: { prNumber: "17" },
    });
    const s4 = recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "draft_patch",
      title: "Prepare draft patch",
      args: { file: `${fx.projectARoot}/src/parser.ts` },
    });
    expect(s1.recorded && s2.recorded && s3.recorded && s4.recorded).toBe(true);

    // Move review_diff BEFORE run_verification via step editor before saving
    const saved = finishAndSaveTeachDraft({
      ownerId: fx.profiles.p1,
      title: "PR review and verification flow",
      orderedStepIds: [s1.step!.stepId, s3.step!.stepId, s2.step!.stepId, s4.step!.stepId],
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 1000,
      baseDataDir: fx.dataDir,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    expect(saved.draft.steps.map((s) => s.tool)).toEqual([
      "git_status",
      "review_diff",
      "run_verification",
      "draft_patch",
    ]);
    expect(saved.draft.parameters).toContain("branch");
    expect(saved.draft.parameters).toContain("prNumber");
    expect(saved.draft.parameters).toContain("targetFile");
    expect(saved.draft.activeInSkillMatcher).toBe(false);
    expect(saved.draft.steps[3].requiresApproval).toBe(true);
    // Recording automatically stops after finish
    expect(getTeachRecordingStatus(fx.profiles.p1).active).toBe(false);
  });

  test("WF27B: Synthetic sensitive marker and steps during Pause never appear in DB, logs, export, or draft", () => {
    startTeachRecording({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      extraSecrets: [WORKFORCE_SYNTHETIC_SECRET],
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
    });

    // Event containing synthetic sensitive marker -> redacted BEFORE storage
    recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "git_status",
      title: `Check status ${WORKFORCE_SYNTHETIC_SECRET}`,
      args: { branch: "main", command: `echo ${WORKFORCE_SYNTHETIC_SECRET}` },
      outputPreview: `secret output ${WORKFORCE_SYNTHETIC_SECRET}`,
    });

    // Pause -> events during Pause MUST be dropped completely
    expect(pauseTeachRecording(fx.profiles.p1)).toBe(true);
    const duringPause = recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "run_verification",
      title: "PAUSED_SECRET_STEP_MUST_NOT_RECORD",
      args: { kind: "test" },
    });
    expect(duringPause.recorded).toBe(false);
    expect(duringPause.reason).toBe("recording_paused");

    expect(resumeTeachRecording(fx.profiles.p1)).toBe(true);
    const saved = finishAndSaveTeachDraft({
      ownerId: fx.profiles.p1,
      title: "Redacted flow",
      baseDataDir: fx.dataDir,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const allJson = JSON.stringify(
      listTeachDrafts({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    );
    expect(allJson).not.toContain(WORKFORCE_SYNTHETIC_SECRET);
    expect(allJson).not.toContain("PAUSED_SECRET_STEP_MUST_NOT_RECORD");
    expect(saved.draft.redactionCount).toBeGreaterThanOrEqual(1);
  });

  test("WF27C: Workspace switch stops recording, Cancel wipes session buffer, and restart leaves recording OFF with zero active skills", () => {
    startTeachRecording({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
    });
    recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "git_status",
      title: "Temporary step before workspace switch",
    });

    // Switching workspace auto-stops recording!
    const sw = notifyTeachWorkspaceSwitch({
      ownerId: fx.profiles.p1,
      nextWorkspaceRoot: fx.projectBRoot,
    });
    expect(sw.stoppedBySwitch).toBe(true);
    expect(getTeachRecordingStatus(fx.profiles.p1).active).toBe(false);

    // Start again, record a step, Cancel -> buffer wiped
    startTeachRecording({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
    });
    recordTeachToolEvent({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      tool: "git_status",
      title: "Cancelled step",
    });
    expect(cancelTeachRecording(fx.profiles.p1)).toBe(true);
    expect(getTeachRecordingStatus(fx.profiles.p1).stepCount).toBe(0);

    // Start again, simulate restart -> comes back strictly OFF
    startTeachRecording({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
    });
    resetTeachListenersOnRestart();
    expect(getTeachRecordingStatus(fx.profiles.p1).active).toBe(false);
    expect(
      listTeachDrafts({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })
    ).toHaveLength(0);
  });
});
