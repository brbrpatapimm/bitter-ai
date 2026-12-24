import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  buildOfflinePilotManifest,
  compareHeldoutReports,
  runHeldoutBenchmark,
  validateHeldoutManifest,
  type AgentVisibleEvalInput,
  type EvalCaseExecutor,
  type HeldoutEvalManifest,
} from "@/lib/learning/heldout-eval";

describe("Card 50 · Controlled benchmark, heldout splits, and ablation (FK50A–FK50C)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk50-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makeOracleLookup(manifest: HeldoutEvalManifest): Map<string, string> {
    return new Map(manifest.cases.map((c) => [c.caseId, c.oracleExpectedMarker]));
  }

  function makeControlledExecutor(
    oracleByCase: Map<string, string>,
    solvedCaseIds: Set<string>,
    costPerCase = 0.02
  ): EvalCaseExecutor {
    return (input: AgentVisibleEvalInput) => {
      // Prove hidden oracle fields are NEVER leaked to agent executor input
      expect("oracleExpectedMarker" in (input as unknown as Record<string, unknown>)).toBe(false);
      const targetFile = input.allowedEditPaths[0];
      const marker = solvedCaseIds.has(input.caseId) ? oracleByCase.get(input.caseId)! : "INCOMPLETE_ATTEMPT";
      return {
        changedFiles: { [targetFile]: `export const patch = () => "${marker}";\n` },
        modelUsed: "offline::deterministic-pilot",
        fallbackUsed: false,
        cacheHit: false,
        costUsd: costPerCase,
        durationMs: 25,
        interventions: 0,
      };
    };
  }

  test("FK50A: Locked 12-case pilot manifest across 6 families distinguishes valid positive control from no-op negative control and reproduces two-version comparison", () => {
    const manifest = buildOfflinePilotManifest();
    const validation = validateHeldoutManifest(manifest);
    expect(validation.valid).toBe(true);
    expect(manifest.cases).toHaveLength(12);
    expect(Object.keys(validation.familyCounts).sort()).toEqual([
      "api_refactor",
      "cross_agent_new_file",
      "data_migration",
      "interrupt_resume",
      "single_function_bug",
      "ui_regression",
    ]);
    for (const count of Object.values(validation.familyCounts)) {
      expect(count).toBe(2);
    }

    const oracleByCase = makeOracleLookup(manifest);
    const allIds = new Set(manifest.cases.map((c) => c.caseId));

    // Positive control passes 12/12
    const positive = runHeldoutBenchmark({
      manifest,
      variant: "positive_control",
      versionLabel: "control-positive",
      executor: makeControlledExecutor(oracleByCase, allIds, 0.02),
    });
    expect(positive.ok).toBe(true);
    if (!positive.ok) return;
    expect(positive.report.passedCases).toBe(12);
    expect(positive.report.sampleLabel).toBe("pilot");

    // Negative control (empty / no-op patch) passes 0/12
    const negative = runHeldoutBenchmark({
      manifest,
      variant: "negative_control_noop",
      versionLabel: "control-noop",
      executor: () => ({
        changedFiles: {},
        modelUsed: "offline::noop",
        fallbackUsed: false,
        cacheHit: false,
        costUsd: 0.001,
        durationMs: 5,
        interventions: 0,
      }),
    });
    expect(negative.ok).toBe(true);
    if (!negative.ok) return;
    expect(negative.report.passedCases).toBe(0);

    // Paired comparison: baseline (6/12) vs full (10/12) + ablation_no_memory (8/12) is reproducible
    const baselineSolved = new Set(manifest.cases.slice(0, 6).map((c) => c.caseId));
    const fullSolved = new Set(manifest.cases.slice(0, 10).map((c) => c.caseId));
    const ablationSolved = new Set(manifest.cases.slice(0, 8).map((c) => c.caseId));

    const runBase1 = runHeldoutBenchmark({
      manifest,
      variant: "baseline",
      versionLabel: "v1-baseline",
      executor: makeControlledExecutor(oracleByCase, baselineSolved, 0.02),
    });
    const runBase2 = runHeldoutBenchmark({
      manifest,
      variant: "baseline",
      versionLabel: "v1-baseline",
      executor: makeControlledExecutor(oracleByCase, baselineSolved, 0.02),
    });
    const runFull = runHeldoutBenchmark({
      manifest,
      variant: "full",
      versionLabel: "v2-full",
      executor: makeControlledExecutor(oracleByCase, fullSolved, 0.025),
    });
    const runAblation = runHeldoutBenchmark({
      manifest,
      variant: "ablation_no_memory",
      versionLabel: "v2-no-memory",
      executor: makeControlledExecutor(oracleByCase, ablationSolved, 0.022),
    });
    if (!runBase1.ok || !runBase2.ok || !runFull.ok || !runAblation.ok) {
      throw new Error("Expected benchmark runs to succeed");
    }

    // Reproducible deterministic report hash
    expect(runBase1.report.reportHash).toBe(runBase2.report.reportHash);

    const cmp = compareHeldoutReports(runBase1.report, runFull.report);
    expect(cmp.comparable).toBe(true);
    expect(cmp.wins).toBe(4);
    expect(cmp.losses).toBe(0);
    expect(cmp.ties).toBe(8);
    expect(cmp.byFamily).toHaveLength(6);
    expect(cmp.sampleLabel).toBe("pilot");

    const ablationCmp = compareHeldoutReports(runAblation.report, runFull.report);
    expect(ablationCmp.comparable).toBe(true);
    expect(ablationCmp.wins).toBe(2);

    // Live mode blocked without explicit cost approval (never burns live account quota)
    const liveBlocked = runHeldoutBenchmark({
      manifest: { ...manifest, mode: "live" },
      variant: "baseline",
      versionLabel: "live-unapproved",
      executor: makeControlledExecutor(oracleByCase, baselineSolved, 0.02),
    });
    expect(liveBlocked.ok).toBe(false);
  });

  test("FK50B: Blocks comparison and reports exact reasons when family leaks across splits, fixture hash drifts, or budget differs", () => {
    const manifest = buildOfflinePilotManifest();
    const oracleByCase = makeOracleLookup(manifest);
    const solved = new Set(manifest.cases.slice(0, 6).map((c) => c.caseId));

    // 1. Family duplication across splits (development + holdout) rejected immediately
    const leakedManifest: HeldoutEvalManifest = {
      ...manifest,
      cases: manifest.cases.map((c) =>
        c.caseId === "pilot-sfb-02" ? { ...c, split: "holdout" } : c
      ),
    };
    const leakedValidation = validateHeldoutManifest(leakedManifest);
    expect(leakedValidation.valid).toBe(false);
    expect(leakedValidation.errors.some((e) => e.includes("Family split leakage"))).toBe(true);
    const leakedRun = runHeldoutBenchmark({
      manifest: leakedManifest,
      variant: "baseline",
      versionLabel: "leaked",
      executor: makeControlledExecutor(oracleByCase, solved),
    });
    expect(leakedRun.ok).toBe(false);

    // 2. Fixture hash drift between baseline and candidate halts comparison
    const baseRun = runHeldoutBenchmark({
      manifest,
      variant: "baseline",
      versionLabel: "v1",
      executor: makeControlledExecutor(oracleByCase, solved),
    });
    const driftedManifest: HeldoutEvalManifest = {
      ...manifest,
      cases: manifest.cases.map((c) =>
        c.caseId === "pilot-ui-01" ? { ...c, fixtureHash: "drifted-hash-999999" } : c
      ),
    };
    const driftedRun = runHeldoutBenchmark({
      manifest: driftedManifest,
      variant: "full",
      versionLabel: "v2-drifted",
      executor: makeControlledExecutor(oracleByCase, solved),
    });
    if (!baseRun.ok || !driftedRun.ok) throw new Error("Expected valid individual runs");

    const driftCmp = compareHeldoutReports(baseRun.report, driftedRun.report);
    expect(driftCmp.comparable).toBe(false);
    expect(driftCmp.reasons.some((r) => /Fixture hash changed|Manifest\/fixture hash mismatch/i.test(r))).toBe(true);

    // 3. Different budgets halt comparison
    const diffBudgetManifest: HeldoutEvalManifest = { ...manifest, budgetUsd: 5.0 };
    const diffBudgetRun = runHeldoutBenchmark({
      manifest: diffBudgetManifest,
      variant: "full",
      versionLabel: "v2-higher-budget",
      executor: makeControlledExecutor(oracleByCase, solved),
    });
    if (!diffBudgetRun.ok) throw new Error("Expected individual run ok");
    const budgetCmp = compareHeldoutReports(baseRun.report, diffBudgetRun.report);
    expect(budgetCmp.comparable).toBe(false);
    expect(budgetCmp.reasons.some((r) => /Budget mismatch/i.test(r))).toBe(true);
  });

  test("FK50C: Interrupting after case 5 and resuming produces zero duplicates and an identical report to a full deterministic run", () => {
    const manifest = buildOfflinePilotManifest();
    const oracleByCase = makeOracleLookup(manifest);
    const solved = new Set(manifest.cases.filter((_, idx) => idx % 2 === 0).map((c) => c.caseId));
    const ckptPath = path.join(tmpDir, "pilot-checkpoint.json");

    // Reference full uninterrupted deterministic run
    const fullRef = runHeldoutBenchmark({
      manifest,
      variant: "full",
      versionLabel: "v2-full",
      executor: makeControlledExecutor(oracleByCase, solved, 0.03),
    });
    if (!fullRef.ok) throw new Error("Expected full reference run ok");

    // Interrupted run stopping right after case 5
    const executedPart1: string[] = [];
    const part1 = runHeldoutBenchmark({
      manifest,
      variant: "full",
      versionLabel: "v2-full",
      checkpointPath: ckptPath,
      interruptAfterCases: 5,
      executor: (input) => {
        if (input.attemptIndex === 1) executedPart1.push(input.caseId);
        return makeControlledExecutor(oracleByCase, solved, 0.03)(input);
      },
    });
    expect(part1.ok).toBe(true);
    if (!part1.ok) return;
    expect(part1.interrupted).toBe(true);
    expect(part1.report.completedCases).toBe(5);
    expect(part1.report.complete).toBe(false);
    expect(executedPart1).toHaveLength(5);

    // Resume from checkpoint -> executes ONLY remaining 7 cases with zero duplicates!
    const executedPart2: string[] = [];
    const resumed = runHeldoutBenchmark({
      manifest,
      variant: "full",
      versionLabel: "v2-full",
      checkpointPath: ckptPath,
      executor: (input) => {
        if (input.attemptIndex === 1) executedPart2.push(input.caseId);
        return makeControlledExecutor(oracleByCase, solved, 0.03)(input);
      },
    });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.interrupted).toBe(false);
    expect(resumed.report.complete).toBe(true);
    expect(resumed.report.completedCases).toBe(12);
    expect(executedPart2).toHaveLength(7);

    // Zero overlap / zero duplicates between part1 and part2
    const overlap = executedPart1.filter((id) => executedPart2.includes(id));
    expect(overlap).toEqual([]);
    const uniqueCaseIds = new Set(resumed.report.rawResults.map((r) => r.caseId));
    expect(uniqueCaseIds.size).toBe(12);

    // Resumed report is 100% equivalent (identical reportHash & payload!) to full deterministic run
    expect(resumed.report.reportHash).toBe(fullRef.report.reportHash);
    expect(resumed.report).toEqual(fullRef.report);
  });
});
