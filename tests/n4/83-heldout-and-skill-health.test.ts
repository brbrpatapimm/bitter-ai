import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { POST as skillsPOST } from "@/app/api/workforce/skills/route";
import {
  buildOfflinePilotManifest,
  runHeldoutBenchmark,
} from "@/lib/learning/heldout-eval";
import {
  buildSimulatedFixtureExecutor,
  runSkillVersionHeldoutEvaluation,
} from "@/lib/learning/heldout-service";
import {
  verifyProposalInRealSandbox,
} from "@/lib/learning/heldout-real-sandbox";
import {
  getSkillHealthStatus,
  recordSkillInvocationOutcome,
  SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES,
} from "@/lib/learning/skill-health";
import {
  getWorkspaceSkillRolloutSnapshot,
  promoteSkillRolloutVersion,
  registerSkillRolloutVersion,
  setWorkspaceSkillRolloutOptIn,
} from "@/lib/learning/skill-rollout";
import { executeServerPairedSkillReplay } from "@/lib/learning/skill-replay-server";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  finishAndSaveTeachDraft,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import { createSkillVersionFromDraft } from "@/lib/workforce/versioned-skills";

const activeUserId = "owner-r83";

vi.mock("@/lib/auth", () => ({
  resolveAuth: vi.fn(async () => ({ userId: activeUserId })),
}));

vi.mock("@/lib/local-fs", () => ({
  isLocalDesktopRuntime: () => true,
}));

function makePost(body: Record<string, unknown>) {
  return new Request("http://127.0.0.1:3000/api/workforce/skills", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Review-83 P0 & Hermes Agent closed-loop self-learning", () => {
  let tmpRoot: string;
  let dbDir: string;
  let wsA: string;
  let wsB: string;

  beforeEach(() => {
    resetTeachListenersOnRestart();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-r83-p0-"));
    dbDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "ws-a");
    wsB = path.join(tmpRoot, "ws-b");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    resetTeachListenersOnRestart();
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function seedSkill(ws: string, skillId: string, title: string, mode: string) {
    startTeachRecording({ ownerId: activeUserId, workspaceRoot: ws });
    recordTeachToolEvent({
      ownerId: activeUserId,
      workspaceRoot: ws,
      tool: "draft_patch",
      args: { path: "src/parser.mjs", mode },
    });
    const draft = finishAndSaveTeachDraft({ ownerId: activeUserId, title, baseDataDir: dbDir });
    if (!draft.ok) throw new Error(draft.error);
    return createSkillVersionFromDraft({
      skillId,
      draft: draft.draft,
      workspaceRoot: ws,
      baseDataDir: dbDir,
    });
  }

  test("P0-1: Default heldout_eval executes real JS code in oracle-isolated sandbox with node --test (0 comment-only markers)", async () => {
    seedSkill(wsA, "skill-real", "Baseline v1", "trim_lines_only");
    seedSkill(wsA, "skill-real", "Candidate v2", "normalize_crlf_safe");

    const res = await skillsPOST(
      makePost({
        action: "heldout_eval",
        workspaceRoot: wsA,
        skillId: "skill-real",
        baselineVersion: 1,
        candidateVersion: 2,
      })
    );
    expect(res.status).toBe(200);
    const { record } = (await res.json()) as {
      record: {
        executorKind: string;
        oracleIsolated: boolean;
        eligibleForPromotion: boolean;
        comparison: { wins: number; ties: number; losses: number };
      };
    };
    expect(record.executorKind).toBe("real_sandbox_runner");
    expect(record.oracleIsolated).toBe(true);
    expect(record.eligibleForPromotion).toBe(true);
    expect(record.comparison.wins).toBe(4);
    expect(record.comparison.ties).toBe(8);
    expect(record.comparison.losses).toBe(0);
  });

  test("P0-2: Simulated fixture executor & comment-only marker outputs are ALWAYS ineligible for promotion (both heldout and rollout)", () => {
    const v1 = seedSkill(wsA, "skill-sim", "Baseline v1", "trim_lines_only");
    const v2 = seedSkill(wsA, "skill-sim", "Candidate v2", "normalize_crlf_safe");
    const manifest = buildOfflinePilotManifest();

    // 1. Direct marker-only patch rejected by BOTH real sandbox verifier AND marker verifier
    const markerCase = manifest.cases[0]!;
    const realVerdict = verifyProposalInRealSandbox(markerCase, {
      changedFiles: { [markerCase.allowedEditPaths[0]]: `// ${markerCase.oracleExpectedMarker}\n` },
      modelUsed: "cheater",
      fallbackUsed: false,
      cacheHit: false,
      costUsd: 0.01,
      durationMs: 1,
      interventions: 0,
    });
    expect(realVerdict.passed).toBe(false);
    expect(realVerdict.reason).toMatch(/comment-only|marker-only/i);

    const benchVerdict = runHeldoutBenchmark({
      manifest,
      variant: "full",
      versionLabel: "cheater",
      executor: (input) => {
        const c = manifest.cases.find((x) => x.caseId === input.caseId)!;
        return {
          changedFiles: { [input.allowedEditPaths[0]]: `// ${c.oracleExpectedMarker}\n` },
          modelUsed: "cheater",
          fallbackUsed: false,
          cacheHit: false,
          costUsd: 0.01,
          durationMs: 1,
          interventions: 0,
        };
      },
    });
    expect(benchVerdict.ok).toBe(true);
    if (benchVerdict.ok) {
      expect(benchVerdict.report.passedCases).toBe(0);
    }

    // 2. Simulated executor record MUST be marked ineligibleForPromotion=false
    const simRun = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-sim",
      baselineVersion: 1,
      candidateVersion: 2,
      allowSimulatedExecutor: true,
      baselineExecutor: buildSimulatedFixtureExecutor({ skill: v1, manifest }),
      candidateExecutor: buildSimulatedFixtureExecutor({ skill: v2, manifest }),
      baseDataDir: dbDir,
    });
    expect(simRun.ok).toBe(true);
    if (!simRun.ok) return;
    expect(simRun.record.executorKind).toBe("simulated_fixture");
    expect(simRun.record.oracleIsolated).toBe(false);
    expect(simRun.record.eligibleForPromotion).toBe(false);
    expect(simRun.record.status).toBe("ineligible");

    // 3. Rollout promotion strictly rejects simulated heldout evaluation ID
    const replay = executeServerPairedSkillReplay({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-sim",
      baselineVersion: 1,
      candidateVersion: 2,
      baseDataDir: dbDir,
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;

    registerSkillRolloutVersion({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-sim",
      version: 1,
      status: "active",
      contentHash: replay.baselineSkillHash,
      allowedTools: v1.requiredTools,
      evidence: {
        replayMode: "simulated",
        replayRunId: null,
        holdoutVerified: false,
        holdoutComparable: false,
        holdoutWinDelta: 0,
        requiredControlsPassed: false,
        policyViolations: 0,
        sampleSize: 0,
        worsenedCases: 0,
        comparisonSummary: "baseline",
      },
      baseDataDir: dbDir,
    });
    registerSkillRolloutVersion({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-sim",
      version: 2,
      parentVersion: 1,
      status: "shadow",
      contentHash: replay.candidateSkillHash,
      allowedTools: v2.requiredTools,
      evidence: {
        replayMode: "simulated",
        replayRunId: null,
        holdoutVerified: false,
        holdoutComparable: false,
        holdoutWinDelta: 0,
        requiredControlsPassed: false,
        policyViolations: 0,
        sampleSize: 0,
        worsenedCases: 0,
        comparisonSummary: "candidate",
      },
      baseDataDir: dbDir,
    });
    setWorkspaceSkillRolloutOptIn({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-sim",
      optInWorkspace: true,
      baseDataDir: dbDir,
    });

    const snap = getWorkspaceSkillRolloutSnapshot({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      baseDataDir: dbDir,
    });
    const auth = snap.authorities.find((a) => a.skillId === "skill-sim")!;
    const blockedPromote = promoteSkillRolloutVersion({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-sim",
      targetVersion: 2,
      expectedActiveVersion: 1,
      expectedRevision: auth.revision,
      decisionSource: "user",
      replayRunId: replay.record.runId,
      heldoutEvalId: simRun.record.evalId,
      baseDataDir: dbDir,
    });
    expect(blockedPromote.ok).toBe(false);
    if (!blockedPromote.ok) {
      expect(blockedPromote.reason).toMatch(/simulated|non-isolated/i);
    }
  });

  test("Hermes-style closed-loop: consecutive runtime failures auto-demote learned skill v2 back to v1 while keeping Workspace B untouched", () => {
    const v1 = seedSkill(wsA, "skill-loop", "Healthy v1", "trim_lines_only");
    const v2 = seedSkill(wsA, "skill-loop", "Learned v2", "normalize_crlf_safe");
    const replay = executeServerPairedSkillReplay({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-loop",
      baselineVersion: 1,
      candidateVersion: 2,
      baseDataDir: dbDir,
    });
    expect(replay.ok).toBe(true);
    if (!replay.ok) return;

    const heldout = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-loop",
      baselineVersion: 1,
      candidateVersion: 2,
      baseDataDir: dbDir,
    });
    expect(heldout.ok).toBe(true);
    if (!heldout.ok) return;
    expect(heldout.record.eligibleForPromotion).toBe(true);

    registerSkillRolloutVersion({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-loop",
      version: 1,
      status: "active",
      contentHash: replay.baselineSkillHash,
      allowedTools: v1.requiredTools,
      evidence: {
        replayMode: "simulated",
        replayRunId: null,
        holdoutVerified: false,
        holdoutComparable: false,
        holdoutWinDelta: 0,
        requiredControlsPassed: false,
        policyViolations: 0,
        sampleSize: 0,
        worsenedCases: 0,
        comparisonSummary: "baseline",
      },
      baseDataDir: dbDir,
    });
    registerSkillRolloutVersion({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-loop",
      version: 2,
      parentVersion: 1,
      status: "shadow",
      contentHash: replay.candidateSkillHash,
      allowedTools: v2.requiredTools,
      evidence: {
        replayMode: "simulated",
        replayRunId: null,
        holdoutVerified: false,
        holdoutComparable: false,
        holdoutWinDelta: 0,
        requiredControlsPassed: false,
        policyViolations: 0,
        sampleSize: 0,
        worsenedCases: 0,
        comparisonSummary: "candidate",
      },
      baseDataDir: dbDir,
    });
    setWorkspaceSkillRolloutOptIn({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-loop",
      optInWorkspace: true,
      baseDataDir: dbDir,
    });

    const snapBefore = getWorkspaceSkillRolloutSnapshot({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      baseDataDir: dbDir,
    });
    const promoted = promoteSkillRolloutVersion({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-loop",
      targetVersion: 2,
      expectedActiveVersion: 1,
      expectedRevision: snapBefore.authorities[0]!.revision,
      decisionSource: "user",
      replayRunId: replay.record.runId,
      heldoutEvalId: heldout.record.evalId,
      baseDataDir: dbDir,
    });
    expect(promoted.ok).toBe(true);

    // Record 3 consecutive runtime failures / user corrections -> auto-demotes v2 back to v1!
    for (let i = 1; i < SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES; i++) {
      const r = recordSkillInvocationOutcome({
        ownerId: activeUserId,
        workspaceRoot: wsA,
        skillId: "skill-loop",
        version: 2,
        outcome: i === 2 ? "user_correction" : "failure",
        errorMessage: `Runtime failure #${i}`,
        baseDataDir: dbDir,
      });
      expect(r.demoted).toBe(false);
    }

    const finalOut = recordSkillInvocationOutcome({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-loop",
      version: 2,
      outcome: "failure",
      errorMessage: "Third consecutive failure triggers auto-demotion",
      baseDataDir: dbDir,
    });
    expect(finalOut.demoted).toBe(true);
    expect(finalOut.revertedToVersion).toBe(1);
    expect(finalOut.health.healthStatus).toBe("auto_demoted");

    // Verify Workspace A reverted cleanly to v1 and Workspace B has zero leaked telemetry
    const snapAfter = getWorkspaceSkillRolloutSnapshot({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      baseDataDir: dbDir,
    });
    expect(snapAfter.authorities[0]?.activeVersion).toBe(1);
    expect(snapAfter.authorities[0]?.autoPromotionEnabled).toBe(false);
    expect(getSkillHealthStatus({ ownerId: activeUserId, workspaceRoot: wsB, baseDataDir: dbDir })).toEqual([]);
  });
});
