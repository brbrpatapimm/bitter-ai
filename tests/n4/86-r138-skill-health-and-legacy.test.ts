import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getSkillHeldoutEvaluation, listSkillHeldoutEvaluations } from "@/lib/learning/heldout-service";
import {
  finalizeBoundSkillJob,
  getSkillHealthStatus,
  recordSkillInvocationOutcome,
  SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES,
} from "@/lib/learning/skill-health";
import {
  bindSkillRolloutJob,
  claimBoundSkillJob,
  getWorkspaceSkillRolloutSnapshot,
  pauseOrQuarantineSkillVersion,
  registerSkillRolloutVersion,
} from "@/lib/learning/skill-rollout";
import { computeQualityMetrics, type JourneyEvidenceRecord } from "@/lib/testing/journey-evidence";
import { closeWorkforceDb, openWorkforceDb } from "@/lib/workforce/agent-profiles";

const ownerId = "owner-r138";

function baseEvidence() {
  return {
    replayMode: "simulated" as const,
    replayRunId: null,
    holdoutVerified: false,
    holdoutComparable: false,
    holdoutWinDelta: 0,
    requiredControlsPassed: false,
    policyViolations: 0,
    sampleSize: 0,
    worsenedCases: 0,
    comparisonSummary: "fixture",
  };
}

describe("Review-138 R2/R3/R4, automatic job telemetry, and partial/connected metrics", () => {
  let tmpRoot: string;
  let dbDir: string;
  let ws: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-r138-suite-"));
    dbDir = path.join(tmpRoot, "data");
    ws = path.join(tmpRoot, "ws");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  test("R2: consecutive rollbacks step v3 -> v2 -> v1 -> null without re-selecting quarantined versions", () => {
    for (const [v, status] of [
      [1, "retired"],
      [2, "retired"],
      [3, "active"],
    ] as const) {
      registerSkillRolloutVersion({
        ownerId,
        workspaceRoot: ws,
        skillId: "skill-chain",
        version: v,
        parentVersion: v > 1 ? v - 1 : null,
        status,
        contentHash: `hash-v${v}`,
        allowedTools: ["read_file"],
        evidence: baseEvidence(),
        baseDataDir: dbDir,
      });
    }

    // Quarantine v2 early to ensure rollback skips already-quarantined candidates
    const q2 = pauseOrQuarantineSkillVersion({
      ownerId,
      workspaceRoot: ws,
      skillId: "skill-chain",
      version: 2,
      quarantine: true,
      revertToPrevious: true,
      reason: "pre-quarantined",
      baseDataDir: dbDir,
    });
    expect(q2.ok).toBe(true);

    // Fail v3 -> must skip quarantined v2 and roll back to healthy v1
    const r3 = pauseOrQuarantineSkillVersion({
      ownerId,
      workspaceRoot: ws,
      skillId: "skill-chain",
      version: 3,
      quarantine: true,
      revertToPrevious: true,
      reason: "v3 failed",
      baseDataDir: dbDir,
    });
    expect(r3.ok).toBe(true);
    expect(r3.authority?.activeVersion).toBe(1);

    // Fail v1 -> no healthy version left, activeVersion MUST become null
    const r1 = pauseOrQuarantineSkillVersion({
      ownerId,
      workspaceRoot: ws,
      skillId: "skill-chain",
      version: 1,
      quarantine: true,
      revertToPrevious: true,
      reason: "v1 failed",
      baseDataDir: dbDir,
    });
    expect(r1.ok).toBe(true);
    expect(r1.authority?.activeVersion).toBeNull();
    expect(r1.authority?.previousActiveVersion).toBeNull();

    const snap = getWorkspaceSkillRolloutSnapshot({ ownerId, workspaceRoot: ws, baseDataDir: dbDir });
    expect(snap.authorities[0]?.activeVersion).toBeNull();
    expect(snap.versions.every((v) => v.status === "paused" && v.quarantined)).toBe(true);
  });

  test("R3: unregistered/failed demotion stays pending_retry (not auto_demoted) and deduplicates eventKey", () => {
    for (let i = 0; i < SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES; i++) {
      const res = recordSkillInvocationOutcome({
        ownerId,
        workspaceRoot: ws,
        skillId: "unregistered-skill",
        version: 1,
        outcome: "failure",
        eventKey: `evt-${i}`,
        baseDataDir: dbDir,
      });
      expect(res.demoted).toBe(false);
      expect(res.health.autoDemoted).toBe(false);
      expect(res.health.healthStatus).not.toBe("auto_demoted");
      if (i === SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES - 1) {
        expect(res.demotionStatus).toBe("pending_retry");
        expect(res.health.healthStatus).toBe("degraded");
      }
    }

    // Duplicate event delivery is ignored idempotently
    const dup = recordSkillInvocationOutcome({
      ownerId,
      workspaceRoot: ws,
      skillId: "unregistered-skill",
      version: 1,
      outcome: "failure",
      eventKey: "evt-0",
      baseDataDir: dbDir,
    });
    expect(dup.demotionStatus).toBe("duplicate_ignored");
    expect(dup.health.runs).toBe(SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES);

    // Register rollout now, then record one more failure -> demotion completes cleanly!
    registerSkillRolloutVersion({
      ownerId,
      workspaceRoot: ws,
      skillId: "unregistered-skill",
      version: 1,
      status: "active",
      contentHash: "hash-v1",
      allowedTools: ["read_file"],
      evidence: baseEvidence(),
      baseDataDir: dbDir,
    });
    const retryRes = recordSkillInvocationOutcome({
      ownerId,
      workspaceRoot: ws,
      skillId: "unregistered-skill",
      version: 1,
      outcome: "failure",
      eventKey: "evt-after-register",
      baseDataDir: dbDir,
    });
    expect(retryRes.demoted).toBe(true);
    expect(retryRes.demotionStatus).toBe("demoted");
    expect(retryRes.health.autoDemoted).toBe(true);
    expect(retryRes.health.healthStatus).toBe("auto_demoted");
    expect(retryRes.revertedToVersion).toBeNull();
  });

  test("R4: legacy b0195d5 eligible row is backfilled and always read as ineligible across reopen", () => {
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-r138-legacy-"));
    try {
      const db = openWorkforceDb(legacyDir);
      db.exec(`CREATE TABLE IF NOT EXISTS skill_heldout_evaluations (
        eval_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        workspace_key TEXT NOT NULL,
        skill_id TEXT NOT NULL,
        baseline_version INTEGER NOT NULL,
        candidate_version INTEGER NOT NULL,
        baseline_skill_hash TEXT NOT NULL,
        candidate_skill_hash TEXT NOT NULL,
        manifest_id TEXT NOT NULL,
        manifest_hash TEXT NOT NULL,
        oracle_hash TEXT NOT NULL,
        seed INTEGER NOT NULL,
        budget_usd REAL NOT NULL,
        executor_version TEXT NOT NULL,
        status TEXT NOT NULL,
        eligible_for_promotion INTEGER NOT NULL DEFAULT 0,
        ineligible_reasons_json TEXT NOT NULL DEFAULT '[]',
        sample_label TEXT NOT NULL DEFAULT 'pilot',
        sample_disclosure TEXT NOT NULL DEFAULT '',
        controls_json TEXT,
        baseline_report_json TEXT,
        candidate_report_json TEXT,
        comparison_json TEXT,
        pairs_json TEXT NOT NULL DEFAULT '[]',
        worsened_cases_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      INSERT INTO skill_heldout_evaluations
        (eval_id,owner_id,workspace_key,skill_id,baseline_version,candidate_version,baseline_skill_hash,candidate_skill_hash,manifest_id,manifest_hash,oracle_hash,seed,budget_usd,executor_version,status,eligible_for_promotion,comparison_json,created_at,updated_at)
        VALUES ('old-1','test','ws','example',1,2,'a','b','pilot','manifest','oracle',1,0,'legacy','completed',1,'{"wins":4}',1,1);`);

      const detail1 = getSkillHeldoutEvaluation("old-1", legacyDir)!;
      expect(detail1.executorKind).toBe("simulated_fixture");
      expect(detail1.oracleIsolated).toBe(false);
      expect(detail1.eligibleForPromotion).toBe(false);
      expect(detail1.ineligibleReasons).toContain("legacy_simulated_executor_not_eligible");
      expect(detail1.comparison).toEqual({ wins: 4 }); // Raw audit data preserved

      closeWorkforceDb(legacyDir);
      const detail2 = getSkillHeldoutEvaluation("old-1", legacyDir)!;
      expect(detail2.eligibleForPromotion).toBe(false);

      const list = listSkillHeldoutEvaluations({
        ownerId: "test",
        workspaceRoot: ws,
        baseDataDir: legacyDir,
      });
      expect(list.every((r) => !r.eligibleForPromotion)).toBe(true);
    } finally {
      closeWorkforceDb(legacyDir);
      fs.rmSync(legacyDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  test("Regular bound skill jobs automatically record telemetry and auto-demote without manual API calls", () => {
    registerSkillRolloutVersion({
      ownerId,
      workspaceRoot: ws,
      skillId: "auto-job-skill",
      version: 1,
      status: "active",
      contentHash: "h1",
      allowedTools: ["read_file"],
      evidence: baseEvidence(),
      baseDataDir: dbDir,
    });
    registerSkillRolloutVersion({
      ownerId,
      workspaceRoot: ws,
      skillId: "auto-job-skill",
      version: 2,
      parentVersion: 1,
      status: "active",
      contentHash: "h2",
      allowedTools: ["read_file"],
      evidence: baseEvidence(),
      baseDataDir: dbDir,
    });

    for (let i = 0; i < SKILL_AUTO_DEMOTE_CONSECUTIVE_FAILURES; i++) {
      const bound = bindSkillRolloutJob({
        ownerId,
        workspaceRoot: ws,
        skillId: "auto-job-skill",
        version: 2,
        baseDataDir: dbDir,
      });
      expect(bound.ok).toBe(true);
      if (!bound.ok) return;
      const claimed = claimBoundSkillJob({ jobId: bound.job.jobId, baseDataDir: dbDir });
      expect(claimed.runnable).toBe(true);
      const fin = finalizeBoundSkillJob({
        jobId: bound.job.jobId,
        workspaceRoot: ws,
        outcome: "failure",
        errorMessage: `job fail #${i + 1}`,
        baseDataDir: dbDir,
      });
      expect(fin.ok).toBe(true);
    }

    const snap = getWorkspaceSkillRolloutSnapshot({ ownerId, workspaceRoot: ws, baseDataDir: dbDir });
    expect(snap.authorities[0]?.activeVersion).toBe(1);
    const health = getSkillHealthStatus({
      ownerId,
      workspaceRoot: ws,
      skillId: "auto-job-skill",
      baseDataDir: dbDir,
    });
    const v2 = health.find((h) => h.version === 2);
    expect(v2?.runs).toBe(3);
    expect(v2?.autoDemoted).toBe(true);
  });

  test("partial journeys are reported separately and NEVER fold into connected verifiedCompletionRate", () => {
    const partialRec: JourneyEvidenceRecord = {
      id: "Q11",
      journeyId: "j-partial",
      rootRunId: "r-1",
      childRunIds: [],
      sha: "abc",
      environment: "browser-fixture",
      attempt: 1,
      expected: "partial",
      observed: "partial ok",
      oracle: { checked: true, passed: true, summary: "ok", source: "api_dom" },
      assertions: { executed: 1, passed: 1, failed: 0, skipped: 0 },
      exitCode: 0,
      status: "PASS",
      evidenceTier: "partial",
      artifacts: [],
      limitations: ["partial only"],
    };
    const m = computeQualityMetrics([partialRec]);
    expect(m.partialCount).toBe(1);
    expect(m.partialVerifiedCount).toBe(1);
    expect(m.partialPassRate).toBe(1);
    expect(m.connectedCount).toBe(0);
    expect(m.validTasksTotal).toBe(0);
    expect(m.verifiedCompletionRate).toBeNull();
  });
});
