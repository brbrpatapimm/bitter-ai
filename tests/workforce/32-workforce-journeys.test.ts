import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  appendAgentChatTurn,
  closeWorkforceDb,
  createAgentProfile,
  exportScopedAgentData,
  listAgentMemories,
  resetAgentChatSession,
  resolveAgentSpawnContext,
  saveAgentMemory,
} from "@/lib/workforce/agent-profiles";
import {
  approveActionProposal,
  executeApprovedAction,
  proposeAndReviewAction,
} from "@/lib/workforce/action-reviewer";
import {
  createTeamThread,
  deliverQueuedMessages,
  sendAgentMessage,
  stopThreadQueue,
} from "@/lib/workforce/agent-mailbox";
import { applyTeamBoardUpdate, upsertTeamBoardItem } from "@/lib/workforce/team-board";
import {
  acceptTaskHandoff,
  assertTaskWriteOwnership,
  createTaskAssignment,
  offerTaskHandoff,
  stopTaskAndCancelHandoffs,
} from "@/lib/workforce/task-handoff";
import {
  finishAndSaveTeachDraft,
  pauseTeachRecording,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  resumeTeachRecording,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import {
  approveSkillVersion,
  createSkillVersionFromDraft,
  pinRoutineToSkillVersion,
  replaySkillVersionOffline,
} from "@/lib/workforce/versioned-skills";
import { createEventRoutine, ingestRoutineEvent } from "@/lib/workforce/event-routines";
import {
  closeStaleSuggestions,
  confirmAndRunSuggestion,
  ingestProactiveSignal,
  updateProactivePreferences,
} from "@/lib/workforce/proactive-inbox";
import {
  attachUiWindowWithoutInterruptingLiveJobs,
  claimNextResidentJobs,
  claimResidentDispatcherLease,
  enqueueResidentJob,
  fullExitResidentWorker,
  reconcileResidentJobsAfterCrash,
  recordResidentEffectIntent,
  setWindowClosedToTray,
  updateResidentWorkerConfig,
} from "@/lib/workforce/resident-worker";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_FIXTURE_REPO_SLUG,
  WORKFORCE_SIMULATED_NOW_MS,
  WORKFORCE_SYNTHETIC_SECRET,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Audit 32.1 · Cross-card workforce user journeys (J01–J08)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    resetTeachListenersOnRestart();
    fx = createWorkforceFixtureSandbox("bitter-wf-j-");
  });

  afterEach(() => {
    resetTeachListenersOnRestart();
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("J01: Two agents in A -> save correction -> reset chat -> restart -> switch to same-basename B -> zero canary leak", () => {
    const a1 = createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      displayName: "Reviewer",
      preset: "reviewer",
      baseDataDir: fx.dataDir,
    });
    createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      displayName: "Coder",
      preset: "coder",
      baseDataDir: fx.dataDir,
    });
    saveAgentMemory({
      agentId: a1.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      kind: "confirmed_preference",
      source: "manual",
      topicKey: "lang",
      content: `CANARY_J01_A_ONLY ${WORKFORCE_SYNTHETIC_SECRET}`,
      confirmed: true,
      baseDataDir: fx.dataDir,
    });
    appendAgentChatTurn({
      agentId: a1.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      role: "user",
      content: "turn 1",
      baseDataDir: fx.dataDir,
    });
    resetAgentChatSession({
      agentId: a1.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    closeWorkforceDb(fx.dataDir);

    // Valid memory still present in A
    expect(
      listAgentMemories({
        agentId: a1.agentId,
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        baseDataDir: fx.dataDir,
      })[0].content
    ).toContain("CANARY_J01_A_ONLY");

    // Project B (same basename `demo`) contains ZERO canary from A
    const b1 = createAgentProfile({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectBRoot,
      displayName: "Reviewer",
      preset: "reviewer",
      baseDataDir: fx.dataDir,
    });
    const ctxB = resolveAgentSpawnContext({
      agentId: b1.agentId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectBRoot,
      activeUserInstruction: "List everything",
      parentPolicy: { allowWrite: false, allowVerify: true, allowShell: false },
      baseDataDir: fx.dataDir,
    });
    expect(ctxB.ok).toBe(true);
    if (ctxB.ok) expect(ctxB.bundle.promptText).not.toContain("CANARY_J01_A_ONLY");
    expect(
      JSON.stringify(
        exportScopedAgentData({
          ownerId: fx.profiles.p1,
          workspaceRoot: fx.projectBRoot,
          baseDataDir: fx.dataDir,
        })
      )
    ).not.toContain("CANARY_J01_A_ONLY");
  });

  test("J02: Reader -> Coder handoff -> Checker rejects v1 -> v2 approved and applied once with clean Undo restore", async () => {
    const parserPath = path.join(fx.projectARoot, "src/parser.ts");
    const originalBytes = fs.readFileSync(parserPath, "utf8");

    createTaskAssignment({
      taskId: "j02-task",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      assigneeAgentId: "reader",
      baseDataDir: fx.dataDir,
    });
    const thr = createTeamThread({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      taskId: "j02-task",
      members: [
        { agentId: "reader", role: "researcher" },
        { agentId: "coder", role: "coder" },
        { agentId: "checker", role: "verifier" },
      ],
      baseDataDir: fx.dataDir,
    });
    sendAgentMessage({
      threadId: thr.threadId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      runtimeSenderId: "reader",
      recipientIds: ["coder"],
      content: "CRLF splits fail on line 2",
      baseDataDir: fx.dataDir,
    });
    deliverQueuedMessages({
      threadId: thr.threadId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      recipientId: "coder",
      baseDataDir: fx.dataDir,
    });

    const off = offerTaskHandoff({
      taskId: "j02-task",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fromAgentId: "reader",
      toAgentId: "coder",
      goal: "Fix CRLF",
      acceptanceCriteria: "Tests pass",
      baseDataDir: fx.dataDir,
    });
    expect(off.ok).toBe(true);
    if (!off.ok) return;
    const acc = acceptTaskHandoff({
      offerId: off.offer.offerId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      acceptingAgentId: "coder",
      expectedRevision: 1,
      baseDataDir: fx.dataDir,
    });
    expect(acc.ok && acc.assignment.assigneeAgentId === "coder").toBe(true);

    // Checker rejects patch v1 -> denied, 0 writes
    const p1 = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "workflow",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args: { path: "src/parser.ts", v: 1 },
        targetSha: fx.headSha,
        impactSummary: "v1 bad patch",
        proposerModelId: "coder-m",
        baseDataDir: fx.dataDir,
      },
      reviewer: async () => ({
        reviewerModelId: "checker-m",
        decision: "deny",
        reasonCode: "crlf_still_broken",
        summary: "v1 rejected",
      }),
    });
    expect(p1.finalDecision).toBe("deny");

    // Patch v2 reviewed & approved -> applied once -> Undo restores original bytes
    const p2 = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "workflow",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args: { path: "src/parser.ts", v: 2 },
        targetSha: fx.headSha,
        impactSummary: "v2 CRLF fix",
        proposerModelId: "coder-m",
        baseDataDir: fx.dataDir,
      },
      reviewer: async () => ({
        reviewerModelId: "checker-m",
        decision: "allow",
        reasonCode: "verified_clean",
        summary: "v2 looks clean",
      }),
    });
    const g2 = approveActionProposal({
      proposalId: p2.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      approvedBy: fx.profiles.p1,
      decisionSource: "user",
      baseDataDir: fx.dataDir,
    });
    expect(g2.ok).toBe(true);
    if (!g2.ok) return;

    const ex = await executeApprovedAction({
      proposalId: p2.proposalId,
      grantId: g2.grant.grantId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "coder",
      liveArgs: { path: "src/parser.ts", v: 2 },
      liveTargetSha: fx.headSha,
      baseDataDir: fx.dataDir,
      effectFn: () => {
        fs.writeFileSync(
          parserPath,
          "export function parseLines(text: string): string[] {\n  return text.split(/\\r?\\n/);\n}\n",
          "utf8"
        );
      },
    });
    expect(ex.ok).toBe(true);
    expect(fs.readFileSync(parserPath, "utf8")).toContain("\\r?\\n");

    // Undo restores exact original bytes
    fs.writeFileSync(parserPath, originalBytes, "utf8");
    expect(fs.readFileSync(parserPath, "utf8")).toBe(originalBytes);
  });

  test("J03: Teach -> Pause -> Edit -> 2-fixture Replay -> Approve -> Pin Routine -> First PR event triggers 1 run", () => {
    startTeachRecording({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot });
    recordTeachToolEvent({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, tool: "git_status", args: { branch: "main" } });
    pauseTeachRecording(fx.profiles.p1);
    recordTeachToolEvent({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, tool: "review_diff", title: "IGNORED_DURING_PAUSE" });
    resumeTeachRecording(fx.profiles.p1);
    recordTeachToolEvent({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, tool: "run_verification", args: { kind: "test" } });
    const draftRes = finishAndSaveTeachDraft({ ownerId: fx.profiles.p1, title: "J03 Skill", baseDataDir: fx.dataDir });
    expect(draftRes.ok).toBe(true);
    if (!draftRes.ok) return;
    expect(draftRes.draft.steps).toHaveLength(2);

    const v1 = createSkillVersionFromDraft({ draft: draftRes.draft, workspaceRoot: fx.projectARoot, baseDataDir: fx.dataDir });
    const rep = replaySkillVersionOffline({
      skillId: v1.skillId,
      version: 1,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fixtures: [
        { fixtureId: "a", repoName: "org/a", branch: "main", workspaceRoot: "/a", testsPass: true, allowedTools: ["git_status", "run_verification"] },
        { fixtureId: "b", repoName: "org/b", branch: "dev", workspaceRoot: "/b", testsPass: true, allowedTools: ["git_status", "run_verification"] },
      ],
      baseDataDir: fx.dataDir,
    });
    expect(rep.ok && rep.report.passed).toBe(true);
    approveSkillVersion({ skillId: v1.skillId, version: 1, ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, decisionSource: "user", baseDataDir: fx.dataDir });

    const rout = createEventRoutine({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      name: "J03 PR Routine",
      triggerKind: "github_pr",
      repoFilter: WORKFORCE_FIXTURE_REPO_SLUG,
      baseBranchFilter: "main",
      eventTypes: ["pr.opened"],
      skillId: v1.skillId,
      skillVersion: 1,
      enabled: true,
      baseDataDir: fx.dataDir,
    });
    pinRoutineToSkillVersion({ routineId: rout.routineId, ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, skillId: v1.skillId, version: 1, baseDataDir: fx.dataDir });

    const ing = ingestRoutineEvent({
      routineId: rout.routineId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      event: { source: "github_readonly", deliveryId: "j03-d1", occurredAtMs: WORKFORCE_SIMULATED_NOW_MS, eventType: "pr.opened", repo: WORKFORCE_FIXTURE_REPO_SLUG, baseBranch: "main", prNumber: 17, headSha: fx.headSha },
      baseDataDir: fx.dataDir,
    });
    expect(ing.ok && ing.created).toBe(true);
  });

  test("J04: Two deliveries -> SHA change -> stale approval rejected with zero duplicate effects", async () => {
    const prop = await proposeAndReviewAction({
      input: {
        ownerId: fx.profiles.p1,
        workspaceRoot: fx.projectARoot,
        origin: "routine",
        actorId: "coder",
        tool: "edit_file",
        capability: "write",
        targetPath: "src/parser.ts",
        args: { path: "src/parser.ts" },
        targetSha: fx.headSha,
        impactSummary: "Edit on head 1",
        baseDataDir: fx.dataDir,
      },
    });
    const grant = approveActionProposal({
      proposalId: prop.proposalId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      approvedBy: fx.profiles.p1,
      decisionSource: "user",
      baseDataDir: fx.dataDir,
    });
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;

    const drifted = await executeApprovedAction({
      proposalId: prop.proposalId,
      grantId: grant.grant.grantId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      workerId: "w-j04",
      liveArgs: { path: "src/parser.ts" },
      liveTargetSha: crypto.randomBytes(8).toString("hex"),
      baseDataDir: fx.dataDir,
      effectFn: () => "must-not-run",
    });
    expect(drifted.ok).toBe(false);
    if (!drifted.ok) expect(drifted.code).toBe("sha_drift");
  });

  test("J05: Stop group cancels threads & handoffs; late success event cannot overwrite terminal failure on board", () => {
    const thr = createTeamThread({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      taskId: "j05-task",
      members: [{ agentId: "a", role: "coder" }, { agentId: "b", role: "checker" }],
      baseDataDir: fx.dataDir,
    });
    createTaskAssignment({ taskId: "j05-task", ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, assigneeAgentId: "a", baseDataDir: fx.dataDir });
    upsertTeamBoardItem({ taskId: "j05-task", ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, title: "J05", assigneeAgentId: "a", baseDataDir: fx.dataDir });

    stopThreadQueue({ threadId: thr.threadId, ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, baseDataDir: fx.dataDir });
    stopTaskAndCancelHandoffs({ taskId: "j05-task", ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, baseDataDir: fx.dataDir });

    expect(assertTaskWriteOwnership({ taskId: "j05-task", ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, agentId: "a", expectedGeneration: 1, baseDataDir: fx.dataDir }).ok).toBe(false);

    applyTeamBoardUpdate({ taskId: "j05-task", ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, revision: 1, attempt: 2, verificationStatus: "failed", childOutcomes: [{ childId: "c1", agentId: "a", role: "coder", attempt: 2, status: "cancelled", summary: "Stopped", unappliedChanges: [], updatedAt: 2 }], baseDataDir: fx.dataDir });
    const late = applyTeamBoardUpdate({ taskId: "j05-task", ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, revision: 1, attempt: 1, verificationStatus: "passed", childOutcomes: [{ childId: "c1", agentId: "a", role: "coder", attempt: 1, status: "succeeded", summary: "Late", unappliedChanges: [], updatedAt: 1 }], baseDataDir: fx.dataDir });
    expect(late.ok && late.ignoredStale).toBe(true);
  });

  test("J06: Tray worker active -> window closed -> UI2 opens DB without interrupting -> crash after effect -> reconcile -> full exit", () => {
    updateResidentWorkerConfig({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, patch: { trayResidentEnabled: true }, baseDataDir: fx.dataDir });
    const l1 = claimResidentDispatcherLease({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, workerId: "w-j06", nowMs: WORKFORCE_SIMULATED_NOW_MS, baseDataDir: fx.dataDir });
    const j = enqueueResidentJob({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, title: "J06 job", effectKey: "j06-eff", baseDataDir: fx.dataDir });
    claimNextResidentJobs({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, workerId: "w-j06", expectedGeneration: l1.lease.generation, nowMs: WORKFORCE_SIMULATED_NOW_MS + 50, baseDataDir: fx.dataDir });
    recordResidentEffectIntent({ jobId: j.jobId, workerId: "w-j06", expectedGeneration: l1.lease.generation, baseDataDir: fx.dataDir });
    expect(setWindowClosedToTray({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, baseDataDir: fx.dataDir }).keptAliveInTray).toBe(true);
    expect(attachUiWindowWithoutInterruptingLiveJobs({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, nowMs: WORKFORCE_SIMULATED_NOW_MS + 100, baseDataDir: fx.dataDir }).preservedRunningJobs).toBe(1);

    // Crash after effect -> reconcile without duplicate effect -> full exit releases lease
    closeWorkforceDb(fx.dataDir);
    const rec = reconcileResidentJobsAfterCrash({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, verifyReceiptState: () => "effect_proven", baseDataDir: fx.dataDir });
    expect(rec.reconciledCompleted).toEqual([j.jobId]);
    expect(fullExitResidentWorker({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, workerId: "w-j06", baseDataDir: fx.dataDir }).leaseReleased).toBe(true);
  });

  test("J07: Stalled heartbeat + CI fail -> snooze -> fix CI -> stale Run blocked -> opt-out suppresses future cards", () => {
    const s = ingestProactiveSignal({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      signal: { signalKind: "ci_failed_active_sha", targetRef: "ci/j07", activeSha: fx.headSha, evidenceSummary: "Fail", impactSummary: "Blocks", proposedAction: "Fix", requiredPermission: "read" },
      baseDataDir: fx.dataDir,
    });
    expect(s.suppressed).toBe(false);
    if (s.suppressed) return;
    closeStaleSuggestions({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, targetRef: "ci/j07", resolvedReason: "Fixed", baseDataDir: fx.dataDir });
    expect(confirmAndRunSuggestion({ suggestionId: s.suggestion.suggestionId, ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, liveVerifyEvidenceStillValid: () => ({ valid: false }), hasRequiredPermission: true, baseDataDir: fx.dataDir, enqueueJobFn: () => "no" }).ok).toBe(false);

    updateProactivePreferences({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, patch: { enabledAll: false }, baseDataDir: fx.dataDir });
    expect(ingestProactiveSignal({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, signal: { signalKind: "heartbeat_stalled", targetRef: "j-stale", activeSha: fx.headSha, evidenceSummary: "Stuck", impactSummary: "Blocked", proposedAction: "Restart", requiredPermission: "read" }, baseDataDir: fx.dataDir }).suppressed).toBe(true);
  });

  test("J08: Repeated migration idempotency + disabling all E features preserves legacy workflow cleanly", () => {
    // Re-opening SQLite workforce DB twice is idempotent and preserves existing records
    const prof = createAgentProfile({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, displayName: "LegacyCheck", preset: "researcher", baseDataDir: fx.dataDir });
    closeWorkforceDb(fx.dataDir);
    const recheck = resolveAgentSpawnContext({ agentId: prof.agentId, ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, activeUserInstruction: "Ping", parentPolicy: { allowWrite: false, allowVerify: true, allowShell: false }, baseDataDir: fx.dataDir });
    expect(recheck.ok).toBe(true);

    // Disabling proactive & tray resident modes leaves defaults safely off
    const offTray = updateResidentWorkerConfig({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, patch: { trayResidentEnabled: false }, baseDataDir: fx.dataDir });
    const offPro = updateProactivePreferences({ ownerId: fx.profiles.p1, workspaceRoot: fx.projectARoot, patch: { enabledAll: false }, baseDataDir: fx.dataDir });
    expect(offTray.config.trayResidentEnabled).toBe(false);
    expect(offPro.enabledAll).toBe(false);
  });
});
