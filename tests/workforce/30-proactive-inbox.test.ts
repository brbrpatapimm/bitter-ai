import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  closeStaleSuggestions,
  confirmAndRunSuggestion,
  dismissSuggestion,
  ingestProactiveSignal,
  listProactiveSuggestions,
  snoozeSuggestion,
  updateProactivePreferences,
} from "@/lib/workforce/proactive-inbox";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 30 · Relevant & opt-out proactive inbox (WF30A–WF30C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-wf30-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("WF30A: Five CI failures on same SHA produce one active suggestion card and one confirmed job on Run", () => {
    let firstId = "";
    for (let i = 0; i < 5; i++) {
      const res = ingestProactiveSignal({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        signal: {
          signalKind: "ci_failed_active_sha",
          targetRef: "ci/unit-tests",
          activeSha: fx.headSha,
          evidenceSummary: "parser.test.ts failed on CRLF input (exit 1)",
          impactSummary: "Blocks merge on active branch",
          proposedAction: "Investigate parser CRLF failure in isolated worktree",
          requiredPermission: "read+verify",
          estimatedCostUsd: 0.02,
        },
        nowMs: WORKFORCE_SIMULATED_NOW_MS + i * 1000,
        baseDataDir: fx.dataDir,
      });
      expect(res.autoExecutedJobs).toBe(0);
      expect(res.suppressed).toBe(false);
      if (!res.suppressed) {
        if (i === 0) firstId = res.suggestion.suggestionId;
        else expect(res.deduplicated).toBe(true);
      }
    }

    const active = listProactiveSuggestions({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(active).toHaveLength(1);
    expect(active[0].occurrenceCount).toBe(5);

    // User clicks Run -> re-validates live facts & permissions -> enqueues exactly 1 job
    let enqueued = 0;
    const ran = confirmAndRunSuggestion({
      suggestionId: firstId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      liveVerifyEvidenceStillValid: () => ({ valid: true }),
      hasRequiredPermission: true,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 10_000,
      baseDataDir: fx.dataDir,
      enqueueJobFn: (s) => {
        enqueued += 1;
        return `job-${s.suggestionId}`;
      },
    });
    expect(ran.ok).toBe(true);
    expect(enqueued).toBe(1);

    // Double-click Run does not enqueue a second job
    const dupRun = confirmAndRunSuggestion({
      suggestionId: firstId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      liveVerifyEvidenceStillValid: () => ({ valid: true }),
      hasRequiredPermission: true,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 11_000,
      baseDataDir: fx.dataDir,
      enqueueJobFn: () => {
        enqueued += 1;
        return "dup";
      },
    });
    expect(dupRun.ok).toBe(false);
    expect(enqueued).toBe(1);
  });

  test("WF30B: Awaiting-approval job is not labeled stalled; disabling category and quiet hours suppress unwanted notifications and changes", () => {
    // 1. Job awaiting human approval MUST NOT be flagged as heartbeat_stalled
    const awaiting = ingestProactiveSignal({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      signal: {
        signalKind: "heartbeat_stalled",
        targetRef: "job-waiting-1",
        activeSha: fx.headSha,
        evidenceSummary: "Waiting for user decision",
        impactSummary: "None",
        proposedAction: "Inspect",
        requiredPermission: "read",
        jobStatus: "awaiting_approval",
      },
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(awaiting.suppressed).toBe(true);
    if (awaiting.suppressed) expect(awaiting.reason).toBe("awaiting_approval_not_stalled");

    // 2. Disable `handoff_expired` category -> suppressed completely
    updateProactivePreferences({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      patch: {
        disabledCategories: ["handoff_expired"],
        // 2026-01-15T02:00:00Z = 09:00 Asia/Jakarta -> quiet window 08..11
        quietHoursStartHour: 8,
        quietHoursEndHour: 11,
        timezone: "Asia/Jakarta",
      },
      baseDataDir: fx.dataDir,
    });

    const catDisabled = ingestProactiveSignal({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      signal: {
        signalKind: "handoff_expired",
        targetRef: "hoff-1",
        activeSha: fx.headSha,
        evidenceSummary: "Offer expired",
        impactSummary: "Delayed task",
        proposedAction: "Reassign task",
        requiredPermission: "read",
      },
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(catDisabled.suppressed).toBe(true);

    // 3. During quiet hours, active signal does NOT fire desktop/push notification (`notify: false`) and runs 0 jobs
    const quietSig = ingestProactiveSignal({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      signal: {
        signalKind: "ci_failed_active_sha",
        targetRef: "ci/lint",
        activeSha: fx.headSha,
        evidenceSummary: "Lint failed",
        impactSummary: "Blocks CI",
        proposedAction: "Inspect lint",
        requiredPermission: "read",
      },
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(quietSig.suppressed).toBe(false);
    if (!quietSig.suppressed) {
      expect(quietSig.notify).toBe(false);
      expect(quietSig.autoExecutedJobs).toBe(0);
    }

    // 4. Dismissing prevents re-offering same problem without new facts
    if (!quietSig.suppressed) {
      dismissSuggestion({
        suggestionId: quietSig.suggestion.suggestionId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      });
      const retry = ingestProactiveSignal({
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        signal: {
          signalKind: "ci_failed_active_sha",
          targetRef: "ci/lint",
          activeSha: fx.headSha,
          evidenceSummary: "Lint failed",
          impactSummary: "Blocks CI",
          proposedAction: "Inspect lint",
          requiredPermission: "read",
        },
        nowMs: WORKFORCE_SIMULATED_NOW_MS + 1000,
        baseDataDir: fx.dataDir,
      });
      expect(retry.suppressed).toBe(true);
    }
  });

  test("WF30C: Snooze until tomorrow, fix CI before reopening -> stale suggestion closes and old-tab Run click has zero effects", () => {
    const s = ingestProactiveSignal({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      signal: {
        signalKind: "ci_failed_active_sha",
        targetRef: "ci/build",
        activeSha: fx.headSha,
        evidenceSummary: "Build failed",
        impactSummary: "Blocks release",
        proposedAction: "Inspect build failure",
        requiredPermission: "read",
      },
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(s.suppressed).toBe(false);
    if (s.suppressed) return;

    const snoozed = snoozeSuggestion({
      suggestionId: s.suggestion.suggestionId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      snoozeUntilMs: WORKFORCE_SIMULATED_NOW_MS + 86_400_000,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    expect(snoozed?.state).toBe("snoozed");

    // CI gets fixed while snoozed -> auto-closes stale suggestion
    const closedCount = closeStaleSuggestions({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      targetRef: "ci/build",
      resolvedReason: "CI build passed on latest run",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 5000,
      baseDataDir: fx.dataDir,
    });
    expect(closedCount).toBe(1);

    // User clicks Run from stale browser tab -> rejected with 409 and 0 jobs created!
    let jobsCreated = 0;
    const staleClick = confirmAndRunSuggestion({
      suggestionId: s.suggestion.suggestionId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      liveVerifyEvidenceStillValid: () => ({ valid: false, reason: "CI is green" }),
      hasRequiredPermission: true,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 6000,
      baseDataDir: fx.dataDir,
      enqueueJobFn: () => {
        jobsCreated += 1;
      },
    });
    expect(staleClick.ok).toBe(false);
    if (!staleClick.ok) expect(staleClick.status).toBe(409);
    expect(jobsCreated).toBe(0);
  });
});
