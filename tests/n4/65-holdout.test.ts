import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GET as skillsGET, POST as skillsPOST } from "@/app/api/workforce/skills/route";
import {
  buildOfflinePilotManifest,
  type HeldoutEvalManifest,
} from "@/lib/learning/heldout-eval";
import {
  getSkillHeldoutEvaluation,
  runSkillVersionHeldoutEvaluation,
} from "@/lib/learning/heldout-service";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  finishAndSaveTeachDraft,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import { createSkillVersionFromDraft } from "@/lib/workforce/versioned-skills";

let activeUserId = "owner-65";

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

function makeGet(params: Record<string, string>) {
  return new Request(
    `http://127.0.0.1:3000/api/workforce/skills?${new URLSearchParams(params).toString()}`,
    { method: "GET" }
  );
}

describe("Card 65 · Skill-version-bound heldout evaluation service (N65A–N65C)", () => {
  let tmpRoot: string;
  let dbDir: string;
  let wsA: string;

  beforeEach(() => {
    activeUserId = "owner-65";
    resetTeachListenersOnRestart();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n4-65-"));
    dbDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "ws-a");
    fs.mkdirSync(dbDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    resetTeachListenersOnRestart();
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function seedSkill(skillId: string, title: string, mode: string) {
    startTeachRecording({ ownerId: activeUserId, workspaceRoot: wsA });
    recordTeachToolEvent({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      tool: "draft_patch",
      args: { path: "src/parser.mjs", mode },
    });
    const draft = finishAndSaveTeachDraft({
      ownerId: activeUserId,
      title,
      baseDataDir: dbDir,
    });
    if (!draft.ok) throw new Error(draft.error);
    return createSkillVersionFromDraft({
      skillId,
      draft: draft.draft,
      workspaceRoot: wsA,
      baseDataDir: dbDir,
    });
  }

  test("N65A: 12 pilot cases x 2 versions yield 12 inspectable pairs including wins, ties, and intentional losses; positive vs no-op controls reported separately", async () => {
    const v1 = seedSkill("skill-h65", "Baseline v1", "trim_lines_only");
    const v2 = seedSkill("skill-h65", "Strong candidate v2", "normalize_crlf_safe");
    const v3 = seedSkill("skill-h65", "Regressing candidate v3", "regressing_candidate");
    expect([v1.version, v2.version, v3.version]).toEqual([1, 2, 3]);

    // 1. Strong candidate (v1 -> v2) via real POST route: 12 pairs, wins on holdout, ties on dev/cal, 0 losses
    const res = await skillsPOST(
      makePost({
        action: "heldout_eval",
        workspaceRoot: wsA,
        skillId: "skill-h65",
        baselineVersion: 1,
        candidateVersion: 2,
      })
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      record: {
        evalId: string;
        eligibleForPromotion: boolean;
        sampleLabel: string;
        sampleDisclosure: string;
        liveBenchmarkStatus: string;
        pairs: Array<{ caseId: string; outcome: string }>;
        controls: { positiveControlPassed: number; noopControlPassed: number; controlsValid: boolean };
        comparison: { wins: number; ties: number; losses: number; byFamily: unknown[] };
      };
    };
    expect(json.ok).toBe(true);
    expect(json.record.pairs).toHaveLength(12);
    expect(json.record.comparison.wins).toBe(4);
    expect(json.record.comparison.ties).toBe(8);
    expect(json.record.comparison.losses).toBe(0);
    expect(json.record.comparison.byFamily).toHaveLength(6);
    expect(json.record.controls.controlsValid).toBe(true);
    expect(json.record.controls.positiveControlPassed).toBe(12);
    expect(json.record.controls.noopControlPassed).toBe(0);
    expect(json.record.sampleLabel).toBe("pilot");
    expect(json.record.liveBenchmarkStatus).toBe("NOT_RUN");
    expect(json.record.eligibleForPromotion).toBe(true);

    // 2. Intentional regression candidate (v1 -> v3): reports losses & ties and blocks promotion!
    const regRes = await skillsPOST(
      makePost({
        action: "heldout_eval",
        workspaceRoot: wsA,
        skillId: "skill-h65",
        baselineVersion: 1,
        candidateVersion: 3,
      })
    );
    expect(regRes.status).toBe(200);
    const regJson = (await regRes.json()) as {
      record: {
        status: string;
        eligibleForPromotion: boolean;
        worsenedCaseIds: string[];
        pairs: Array<{ outcome: string }>;
      };
    };
    expect(regJson.record.pairs).toHaveLength(12);
    expect(regJson.record.pairs.some((p) => p.outcome === "loss")).toBe(true);
    expect(regJson.record.pairs.some((p) => p.outcome === "tie")).toBe(true);
    expect(regJson.record.pairs.some((p) => p.outcome === "win")).toBe(true);
    expect(regJson.record.worsenedCaseIds.length).toBeGreaterThan(0);
    expect(regJson.record.status).toBe("ineligible");
    expect(regJson.record.eligibleForPromotion).toBe(false);

    // Persisted & inspectable via GET after DB reopen
    closeWorkforceDb(dbDir);
    const getRes = await skillsGET(
      makeGet({ workspaceRoot: wsA, heldoutEvalId: json.record.evalId })
    );
    const getJson = (await getRes.json()) as {
      heldoutEvaluation?: { evalId: string; eligibleForPromotion: boolean };
      heldoutRuns?: Array<{ evalId: string }>;
    };
    expect(getJson.heldoutEvaluation?.evalId).toBe(json.record.evalId);
    expect(getJson.heldoutRuns?.length).toBe(2);
  }, 60_000);

  test("N65B: Split leakage, live mode, oracle drift, budget drift, and incomplete results mark ineligible with zero promotion", () => {
    seedSkill("skill-h65b", "Baseline v1", "trim_lines_only");
    seedSkill("skill-h65b", "Candidate v2", "normalize_crlf_safe");
    const manifest = buildOfflinePilotManifest();

    // 1. Cross-split family leakage rejected
    const leaked: HeldoutEvalManifest = {
      ...manifest,
      cases: manifest.cases.map((c) =>
        c.caseId === "pilot-sfb-02" ? { ...c, split: "holdout" } : c
      ),
    };
    const leakedRes = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65b",
      baselineVersion: 1,
      candidateVersion: 2,
      manifest: leaked,
      baseDataDir: dbDir,
    });
    expect(leakedRes.ok).toBe(false);
    if (!leakedRes.ok) {
      expect(leakedRes.eligibleForPromotion).toBe(false);
      expect(leakedRes.reasons.some((r) => /Family split leakage/i.test(r))).toBe(true);
    }

    // 2. Live mode blocked automatically
    const liveRes = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65b",
      baselineVersion: 1,
      candidateVersion: 2,
      manifest: { ...manifest, mode: "live" },
      baseDataDir: dbDir,
    });
    expect(liveRes.ok).toBe(false);

    // 3. Interrupt mid-run -> incomplete is NOT eligible; resuming with changed oracle OR changed budget -> ineligible!
    const partial = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65b",
      baselineVersion: 1,
      candidateVersion: 2,
      manifest,
      interruptAfterCases: 5,
      baseDataDir: dbDir,
    });
    expect(partial.ok).toBe(true);
    if (!partial.ok) return;
    expect(partial.record.eligibleForPromotion).toBe(false);
    expect(partial.record.status).toBe("in_progress");

    const oracleDrift = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65b",
      baselineVersion: 1,
      candidateVersion: 2,
      evalId: partial.record.evalId,
      manifest: {
        ...manifest,
        cases: manifest.cases.map((c, idx) =>
          idx === 0 ? { ...c, oracleExpectedMarker: "MUTATED_ORACLE_MARKER" } : c
        ),
      },
      baseDataDir: dbDir,
    });
    expect(oracleDrift.ok).toBe(false);
    if (!oracleDrift.ok) {
      expect(oracleDrift.reasons.some((r) => /Oracle hash mismatch/i.test(r))).toBe(true);
    }
    expect(getSkillHeldoutEvaluation(partial.record.evalId, dbDir)?.status).toBe("ineligible");

    // 4. Budget mismatch on resume rejected
    const partial2 = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65b",
      baselineVersion: 1,
      candidateVersion: 2,
      manifest,
      interruptAfterCases: 5,
      baseDataDir: dbDir,
    });
    if (!partial2.ok) throw new Error("expected partial2");
    const budgetDrift = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65b",
      baselineVersion: 1,
      candidateVersion: 2,
      evalId: partial2.record.evalId,
      manifest: { ...manifest, budgetUsd: 9.99 },
      baseDataDir: dbDir,
    });
    expect(budgetDrift.ok).toBe(false);
    if (!budgetDrift.ok) {
      expect(budgetDrift.reasons.some((r) => /Budget mismatch/i.test(r))).toBe(true);
    }
  }, 60_000);

  test("N65C: Interrupting after case 5 and resuming on identical contract produces zero duplicate rows/cost and matches uninterrupted run deterministically", () => {
    seedSkill("skill-h65c", "Baseline v1", "trim_lines_only");
    seedSkill("skill-h65c", "Candidate v2", "normalize_crlf_safe");
    const manifest = buildOfflinePilotManifest();

    const fullRef = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65c",
      baselineVersion: 1,
      candidateVersion: 2,
      manifest,
      baseDataDir: dbDir,
    });
    if (!fullRef.ok) throw new Error("Expected fullRef ok");

    // Interrupted at case 5
    const part1 = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65c",
      baselineVersion: 1,
      candidateVersion: 2,
      manifest,
      interruptAfterCases: 5,
      baseDataDir: dbDir,
    });
    expect(part1.ok).toBe(true);
    if (!part1.ok) return;
    expect(part1.interrupted).toBe(true);
    expect(part1.record.baselineReport?.completedCases).toBe(5);
    expect(part1.record.candidateReport?.completedCases).toBe(5);

    // Reopen DB and resume identically -> zero duplicate cases, identical cost & deterministic reportHash!
    closeWorkforceDb(dbDir);
    const resumed = runSkillVersionHeldoutEvaluation({
      ownerId: activeUserId,
      workspaceRoot: wsA,
      skillId: "skill-h65c",
      baselineVersion: 1,
      candidateVersion: 2,
      manifest,
      evalId: part1.record.evalId,
      baseDataDir: dbDir,
    });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.interrupted).toBe(false);
    expect(resumed.record.status).toBe("completed");
    expect(resumed.record.eligibleForPromotion).toBe(true);
    expect(resumed.record.pairs).toHaveLength(12);
    expect(resumed.record.baselineReport?.reportHash).toBe(fullRef.record.baselineReport?.reportHash);
    expect(resumed.record.candidateReport?.reportHash).toBe(fullRef.record.candidateReport?.reportHash);
    expect(resumed.record.candidateReport?.totalCostUsd).toBe(fullRef.record.candidateReport?.totalCostUsd);
  }, 60_000);
});
