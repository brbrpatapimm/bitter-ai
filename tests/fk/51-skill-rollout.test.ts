import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  bindSkillRolloutJob,
  claimBoundSkillJob,
  clearRolloutCacheOnRestart,
  getCachedActiveRollout,
  getWorkspaceSkillRolloutSnapshot,
  pauseOrQuarantineSkillVersion,
  promoteSkillRolloutVersion,
  recordShadowDecision,
  registerSkillRolloutVersion,
} from "@/lib/learning/skill-rollout";

describe("Card 51 · Staged skill rollout, CAS promotion, shadow mode, and rollback (FK51A–FK51C)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let wsA: string;
  let wsB: string;
  const now = 1_798_100_000_000;

  beforeEach(() => {
    clearRolloutCacheOnRestart();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk51-"));
    dataDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "workspace-a");
    wsB = path.join(tmpRoot, "workspace-b");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
  });

  afterEach(() => {
    clearRolloutCacheOnRestart();
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const validIsolatedEvidence = {
    replayMode: "isolated_replay" as const,
    replayRunId: "rpl-isolated-001",
    holdoutVerified: true,
    holdoutComparable: true,
    holdoutWinDelta: 2,
    requiredControlsPassed: true,
    policyViolations: 0,
    sampleSize: 12,
    worsenedCases: 0,
    comparisonSummary: "Isolated replay + holdout pilot +2 wins, 0 regressions, 0 violations",
  };

  test("FK51A: Opt-in promotion updates ONLY workspace A while workspace B keeps v1; shadow mode executes zero extra side effects and history records comparison", () => {
    // Seed v1 active in both Workspace A (opt-in) and Workspace B (not promoted)
    const regA1 = registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-parser-fix",
      version: 1,
      contentHash: "hash-v1",
      status: "active",
      allowedTools: ["read_file", "edit_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now,
      baseDataDir: dataDir,
    });
    const regB1 = registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsB,
      skillId: "skill-parser-fix",
      version: 1,
      contentHash: "hash-v1",
      status: "active",
      allowedTools: ["read_file", "edit_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: false,
      nowMs: now,
      baseDataDir: dataDir,
    });
    expect(regA1.authority.activeVersion).toBe(1);
    expect(regB1.authority.activeVersion).toBe(1);

    // Register v2 as shadow in Workspace A
    const regA2 = registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-parser-fix",
      version: 2,
      parentVersion: 1,
      contentHash: "hash-v2",
      status: "shadow",
      allowedTools: ["read_file", "edit_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now + 100,
      baseDataDir: dataDir,
    });
    expect(regA2.versionRecord.evidence.modelWeightsAdapted).toBe(false);

    // Shadow logging executes ZERO extra side effects
    const shadow = recordShadowDecision({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-parser-fix",
      version: 2,
      prompt: "Fix CRLF parser regression",
      candidateMatched: true,
      stableMatched: false,
      regressed: false,
      nowMs: now + 200,
      baseDataDir: dataDir,
    });
    expect(shadow.ok).toBe(true);
    expect(shadow.sideEffectsExecuted).toBe(0);
    expect(shadow.versionRecord?.shadowMatches).toBe(1);

    // Promote v2 in Workspace A with explicit user approval
    const promoted = promoteSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-parser-fix",
      targetVersion: 2,
      expectedActiveVersion: 1,
      expectedRevision: regA1.authority.revision,
      decisionSource: "user",
      nowMs: now + 300,
      baseDataDir: dataDir,
    });
    expect(promoted.ok).toBe(true);

    // Workspace A is now v2 (v1 retired, preserved as previousActiveVersion), Workspace B stays on v1!
    const snapA = getWorkspaceSkillRolloutSnapshot({ ownerId: "owner-1", workspaceRoot: wsA, baseDataDir: dataDir });
    const snapB = getWorkspaceSkillRolloutSnapshot({ ownerId: "owner-1", workspaceRoot: wsB, baseDataDir: dataDir });
    expect(snapA.authorities[0].activeVersion).toBe(2);
    expect(snapA.authorities[0].previousActiveVersion).toBe(1);
    expect(snapA.versions.find((v) => v.version === 1)?.status).toBe("retired");
    expect(snapA.versions.find((v) => v.version === 2)?.status).toBe("active");
    expect(snapA.history[0].action).toBe("promote");
    expect(snapA.history[0].evidenceSummary).toContain("+2 wins");

    expect(snapB.authorities[0].activeVersion).toBe(1);
    expect(snapB.versions.find((v) => v.version === 1)?.status).toBe("active");
  });

  test("FK51B: Racing candidates allow exactly one CAS transition; simulated-only or missing-holdout or permission-widening promotions are rejected with reasons", () => {
    const base = registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      version: 1,
      contentHash: "hash-v1",
      status: "active",
      allowedTools: ["read_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now,
      baseDataDir: dataDir,
    });

    // Register two racing valid candidates (v2 & v3) against the same revision
    registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      version: 2,
      parentVersion: 1,
      contentHash: "hash-v2",
      status: "shadow",
      allowedTools: ["read_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now + 10,
      baseDataDir: dataDir,
    });
    registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      version: 3,
      parentVersion: 1,
      contentHash: "hash-v3",
      status: "shadow",
      allowedTools: ["read_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now + 20,
      baseDataDir: dataDir,
    });

    // Candidate v2 wins CAS
    const win = promoteSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      targetVersion: 2,
      expectedActiveVersion: 1,
      expectedRevision: base.authority.revision,
      decisionSource: "user",
      nowMs: now + 30,
      baseDataDir: dataDir,
    });
    expect(win.ok).toBe(true);

    // Candidate v3 racing with the stale revision is REJECTED with conflict=true
    const lose = promoteSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      targetVersion: 3,
      expectedActiveVersion: 1,
      expectedRevision: base.authority.revision,
      decisionSource: "user",
      nowMs: now + 35,
      baseDataDir: dataDir,
    });
    expect(lose.ok).toBe(false);
    if (!lose.ok) {
      expect(lose.conflict).toBe(true);
      expect(lose.reason).toMatch(/CAS conflict/i);
    }

    // Simulated replay without holdout -> REJECTED with explicit reason
    registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      version: 4,
      parentVersion: 2,
      contentHash: "hash-v4-sim",
      status: "shadow",
      allowedTools: ["read_file"],
      evidence: {
        ...validIsolatedEvidence,
        replayMode: "simulated",
        holdoutVerified: false,
      },
      optInWorkspace: true,
      nowMs: now + 40,
      baseDataDir: dataDir,
    });
    const simReject = promoteSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      targetVersion: 4,
      expectedActiveVersion: 2,
      expectedRevision: win.ok ? win.authority.revision : 0,
      decisionSource: "user",
      nowMs: now + 50,
      baseDataDir: dataDir,
    });
    expect(simReject.ok).toBe(false);
    if (!simReject.ok) expect(simReject.reason).toMatch(/Simulated-only replay/i);

    // Permission widening without explicit policy approval -> REJECTED
    registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      version: 5,
      parentVersion: 2,
      contentHash: "hash-v5-wide",
      status: "shadow",
      allowedTools: ["read_file", "run_command"],
      permissionWidened: true,
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now + 60,
      baseDataDir: dataDir,
    });
    const wideReject = promoteSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-race",
      targetVersion: 5,
      expectedActiveVersion: 2,
      expectedRevision: win.ok ? win.authority.revision : 0,
      decisionSource: "user",
      nowMs: now + 70,
      baseDataDir: dataDir,
    });
    expect(wideReject.ok).toBe(false);
    if (!wideReject.ok) expect(wideReject.reason).toMatch(/Permission or tool policy widening/i);
  });

  test("FK51C: Revoking/quarantining a version before a pending job starts cancels the worker job and keeps active version cache consistent across restart", () => {
    const v1 = registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-revoke",
      version: 1,
      contentHash: "hash-v1",
      status: "active",
      allowedTools: ["read_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now,
      baseDataDir: dataDir,
    });
    registerSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-revoke",
      version: 2,
      parentVersion: 1,
      contentHash: "hash-v2",
      status: "shadow",
      allowedTools: ["read_file"],
      evidence: validIsolatedEvidence,
      optInWorkspace: true,
      nowMs: now + 10,
      baseDataDir: dataDir,
    });
    const promoted = promoteSkillRolloutVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-revoke",
      targetVersion: 2,
      expectedActiveVersion: 1,
      expectedRevision: v1.authority.revision,
      decisionSource: "user",
      nowMs: now + 20,
      baseDataDir: dataDir,
    });
    expect(promoted.ok).toBe(true);

    // Bind a pending worker job to v2 before it starts running
    const bound = bindSkillRolloutJob({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-revoke",
      version: 2,
      nowMs: now + 30,
      baseDataDir: dataDir,
    });
    expect(bound.ok).toBe(true);
    if (!bound.ok) return;

    // Immediately quarantine v2 and revert to previous stable v1 before worker starts!
    const rev = pauseOrQuarantineSkillVersion({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      skillId: "skill-revoke",
      version: 2,
      quarantine: true,
      revertToPrevious: true,
      reason: "Boundary violation detected during canary",
      nowMs: now + 40,
      baseDataDir: dataDir,
    });
    expect(rev.ok).toBe(true);
    expect(rev.authority?.activeVersion).toBe(1);
    expect(rev.affectedJobIds).toContain(bound.job.jobId);

    // Simulate full process restart (clear in-memory cache + close SQLite DB)
    clearRolloutCacheOnRestart();
    closeWorkforceDb(dataDir);

    // Worker wakes up after restart and tries to claim the pending v2 job -> MUST cancel cleanly!
    const claim = claimBoundSkillJob({
      jobId: bound.job.jobId,
      nowMs: now + 50,
      baseDataDir: dataDir,
    });
    expect(claim.runnable).toBe(false);
    expect(claim.action).toBe("cancelled");

    // Re-reading snapshot populates consistent cache reflecting reverted active v1 & quarantined paused v2
    const snapAfterRestart = getWorkspaceSkillRolloutSnapshot({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      baseDataDir: dataDir,
    });
    expect(snapAfterRestart.authorities[0].activeVersion).toBe(1);
    expect(snapAfterRestart.versions.find((v) => v.version === 2)?.status).toBe("paused");
    expect(snapAfterRestart.versions.find((v) => v.version === 2)?.quarantined).toBe(true);

    const cached = getCachedActiveRollout("owner-1", snapAfterRestart.workspaceKey, "skill-revoke");
    expect(cached?.activeVersion).toBe(1);
  });
});
