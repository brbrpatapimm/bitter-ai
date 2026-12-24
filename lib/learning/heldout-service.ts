import "server-only";

import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { getSkillVersion, type VersionedSkillRecord } from "@/lib/workforce/versioned-skills";
import {
  buildOfflinePilotManifest,
  compareHeldoutReports,
  runHeldoutBenchmark,
  validateHeldoutManifest,
  type AgentVisibleEvalInput,
  type EvalCaseExecutor,
  type HeldoutBenchmarkReport,
  type HeldoutComparisonResult,
  type HeldoutEvalManifest,
  type HeldoutExecutorKind,
} from "@/lib/learning/heldout-eval";
import {
  executeSkillProcedureInSandbox,
  REAL_SANDBOX_EXECUTOR_VERSION,
  runRealPositiveControlExecutor,
  verifyProposalInRealSandbox,
} from "@/lib/learning/heldout-real-sandbox";
import { computeVersionedSkillContentHash } from "@/lib/learning/skill-replay-server";

export const DEFAULT_HELDOUT_EXECUTOR_VERSION = REAL_SANDBOX_EXECUTOR_VERSION;
export const SIMULATED_HELDOUT_EXECUTOR_VERSION = "offline-simulated-fixture-v1";

export interface HeldoutControlSummary {
  positiveControlPassed: number;
  positiveControlTotal: number;
  noopControlPassed: number;
  noopControlTotal: number;
  controlsValid: boolean;
}

export interface HeldoutPairSummary {
  caseId: string;
  family: string;
  split: string;
  baselinePassed: boolean;
  candidatePassed: boolean;
  outcome: "win" | "tie" | "loss";
  baselineCostUsd: number | "unknown";
  candidateCostUsd: number | "unknown";
}

export interface SkillHeldoutEvaluationRecord {
  evalId: string;
  ownerId: string;
  workspaceKey: string;
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  baselineSkillHash: string;
  candidateSkillHash: string;
  manifestId: string;
  manifestHash: string;
  oracleHash: string;
  seed: number;
  budgetUsd: number;
  executorVersion: string;
  executorKind: HeldoutExecutorKind;
  oracleIsolated: boolean;
  status: "in_progress" | "completed" | "ineligible" | "stopped";
  eligibleForPromotion: boolean;
  ineligibleReasons: string[];
  sampleLabel: "pilot" | "full";
  sampleDisclosure: string;
  liveBenchmarkStatus: "NOT_RUN";
  controls: HeldoutControlSummary | null;
  baselineReport: HeldoutBenchmarkReport | null;
  candidateReport: HeldoutBenchmarkReport | null;
  comparison: HeldoutComparisonResult | null;
  pairs: HeldoutPairSummary[];
  worsenedCaseIds: string[];
  createdAt: number;
  updatedAt: number;
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function ensureHeldoutSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_heldout_evaluations (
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
    CREATE INDEX IF NOT EXISTS idx_heldout_scope
      ON skill_heldout_evaluations(owner_id, workspace_key, skill_id, updated_at DESC);
  `);
  // Additive migration for legacy DB rows: defaults to simulated_fixture / not isolated (never promotion-eligible!)
  const cols = new Set(
    (db.prepare("PRAGMA table_info(skill_heldout_evaluations)").all() as Array<{ name?: string }>).map(
      (c) => String(c.name ?? "")
    )
  );
  if (!cols.has("executor_kind")) {
    db.exec("ALTER TABLE skill_heldout_evaluations ADD COLUMN executor_kind TEXT NOT NULL DEFAULT 'simulated_fixture'");
  }
  if (!cols.has("oracle_isolated")) {
    db.exec("ALTER TABLE skill_heldout_evaluations ADD COLUMN oracle_isolated INTEGER NOT NULL DEFAULT 0");
  }
  // Idempotent legacy backfill: historical simulated or non-isolated rows can NEVER stay marked eligible.
  const staleEligible = db
    .prepare(
      `SELECT eval_id, ineligible_reasons_json FROM skill_heldout_evaluations
       WHERE eligible_for_promotion = 1
         AND (executor_kind != 'real_sandbox_runner' OR oracle_isolated != 1)`
    )
    .all() as Array<{ eval_id: string; ineligible_reasons_json: string }>;
  for (const row of staleEligible) {
    let reasons: string[] = [];
    try {
      reasons = JSON.parse(String(row.ineligible_reasons_json ?? "[]")) as string[];
    } catch {
      reasons = [];
    }
    const reason = "legacy_simulated_executor_not_eligible";
    if (!reasons.includes(reason)) reasons.push(reason);
    db.prepare(
      `UPDATE skill_heldout_evaluations
       SET eligible_for_promotion = 0, ineligible_reasons_json = ?
       WHERE eval_id = ?`
    ).run(JSON.stringify(reasons), row.eval_id);
  }
  return db;
}

export function computeManifestOracleHash(manifest: HeldoutEvalManifest): string {
  const payload = manifest.cases.map((c) => ({
    caseId: c.caseId,
    family: c.family,
    split: c.split,
    repoId: c.repoId,
    templateGroup: c.templateGroup,
    fixtureHash: c.fixtureHash,
    allowedEditPaths: [...c.allowedEditPaths].sort(),
    oracleExpectedMarker: c.oracleExpectedMarker,
  }));
  return sha256Hex(JSON.stringify(payload));
}

function mapRow(row: Record<string, unknown>): SkillHeldoutEvaluationRecord {
    const executorKind: SkillHeldoutEvaluationRecord["executorKind"] =
      String(row.executor_kind ?? "simulated_fixture") === "real_sandbox_runner"
        ? "real_sandbox_runner"
        : "simulated_fixture";
    const oracleIsolated = Number(row.oracle_isolated ?? 0) === 1;
    const rawEligible = Number(row.eligible_for_promotion ?? 0) === 1;
    const effectiveEligible =
      rawEligible && executorKind === "real_sandbox_runner" && oracleIsolated;
    return {
    evalId: String(row.eval_id ?? ""),
    ownerId: String(row.owner_id ?? ""),
    workspaceKey: String(row.workspace_key ?? ""),
    skillId: String(row.skill_id ?? ""),
    baselineVersion: Number(row.baseline_version ?? 1),
    candidateVersion: Number(row.candidate_version ?? 2),
    baselineSkillHash: String(row.baseline_skill_hash ?? ""),
    candidateSkillHash: String(row.candidate_skill_hash ?? ""),
    manifestId: String(row.manifest_id ?? ""),
    manifestHash: String(row.manifest_hash ?? ""),
    oracleHash: String(row.oracle_hash ?? ""),
    seed: Number(row.seed ?? 0),
    budgetUsd: Number(row.budget_usd ?? 0),
    executorVersion: String(row.executor_version ?? SIMULATED_HELDOUT_EXECUTOR_VERSION),
    executorKind,
    oracleIsolated,
    status: String(row.status ?? "ineligible") as SkillHeldoutEvaluationRecord["status"],
    eligibleForPromotion: effectiveEligible,
    ineligibleReasons: JSON.parse(String(row.ineligible_reasons_json ?? "[]")) as string[],
    sampleLabel: (String(row.sample_label ?? "pilot") === "full" ? "full" : "pilot"),
    sampleDisclosure: String(row.sample_disclosure ?? ""),
    liveBenchmarkStatus: "NOT_RUN",
    controls: row.controls_json
      ? (JSON.parse(String(row.controls_json)) as HeldoutControlSummary)
      : null,
    baselineReport: row.baseline_report_json
      ? (JSON.parse(String(row.baseline_report_json)) as HeldoutBenchmarkReport)
      : null,
    candidateReport: row.candidate_report_json
      ? (JSON.parse(String(row.candidate_report_json)) as HeldoutBenchmarkReport)
      : null,
    comparison: row.comparison_json
      ? (JSON.parse(String(row.comparison_json)) as HeldoutComparisonResult)
      : null,
    pairs: JSON.parse(String(row.pairs_json ?? "[]")) as HeldoutPairSummary[],
    worsenedCaseIds: JSON.parse(String(row.worsened_cases_json ?? "[]")) as string[],
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function saveRow(
  db: ReturnType<typeof ensureHeldoutSchema>,
  rec: SkillHeldoutEvaluationRecord
): void {
  db.prepare(
    `INSERT OR REPLACE INTO skill_heldout_evaluations
      (eval_id, owner_id, workspace_key, skill_id, baseline_version, candidate_version,
       baseline_skill_hash, candidate_skill_hash, manifest_id, manifest_hash, oracle_hash,
       seed, budget_usd, executor_version, executor_kind, oracle_isolated, status,
       eligible_for_promotion, ineligible_reasons_json, sample_label, sample_disclosure,
       controls_json, baseline_report_json, candidate_report_json, comparison_json,
       pairs_json, worsened_cases_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    rec.evalId,
    rec.ownerId,
    rec.workspaceKey,
    rec.skillId,
    rec.baselineVersion,
    rec.candidateVersion,
    rec.baselineSkillHash,
    rec.candidateSkillHash,
    rec.manifestId,
    rec.manifestHash,
    rec.oracleHash,
    rec.seed,
    rec.budgetUsd,
    rec.executorVersion,
    rec.executorKind,
    rec.oracleIsolated ? 1 : 0,
    rec.status,
    rec.eligibleForPromotion ? 1 : 0,
    JSON.stringify(rec.ineligibleReasons),
    rec.sampleLabel,
    rec.sampleDisclosure,
    rec.controls ? JSON.stringify(rec.controls) : null,
    rec.baselineReport ? JSON.stringify(rec.baselineReport) : null,
    rec.candidateReport ? JSON.stringify(rec.candidateReport) : null,
    rec.comparison ? JSON.stringify(rec.comparison) : null,
    JSON.stringify(rec.pairs),
    JSON.stringify(rec.worsenedCaseIds),
    rec.createdAt,
    rec.updatedAt
  );
}

export function getSkillHeldoutEvaluation(
  evalId: string,
  baseDataDir?: string
): SkillHeldoutEvaluationRecord | null {
  const db = ensureHeldoutSchema(baseDataDir);
  const row = db
    .prepare("SELECT * FROM skill_heldout_evaluations WHERE eval_id = ?")
    .get(evalId.trim());
  return row ? mapRow(row as Record<string, unknown>) : null;
}

export function listSkillHeldoutEvaluations(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId?: string;
  limit?: number;
  baseDataDir?: string;
}): SkillHeldoutEvaluationRecord[] {
  const db = ensureHeldoutSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const limit = Math.max(1, Math.min(100, params.limit ?? 20));
  const rows = params.skillId
    ? db
        .prepare(
          `SELECT * FROM skill_heldout_evaluations
           WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(params.ownerId.trim(), workspaceKey, params.skillId.trim(), limit)
    : db
        .prepare(
          `SELECT * FROM skill_heldout_evaluations
           WHERE owner_id = ? AND workspace_key = ?
           ORDER BY updated_at DESC LIMIT ?`
        )
        .all(params.ownerId.trim(), workspaceKey, limit);
  return rows.map((r) => mapRow(r as Record<string, unknown>));
}

export function wipeSkillHeldoutEvaluationsForScope(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId?: string;
  baseDataDir?: string;
}): number {
  const db = ensureHeldoutSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const res = params.skillId
    ? db
        .prepare(
          "DELETE FROM skill_heldout_evaluations WHERE owner_id = ? AND workspace_key = ? AND skill_id = ?"
        )
        .run(params.ownerId.trim(), workspaceKey, params.skillId.trim())
    : db
        .prepare("DELETE FROM skill_heldout_evaluations WHERE owner_id = ? AND workspace_key = ?")
        .run(params.ownerId.trim(), workspaceKey);
  return Number(res.changes ?? 0);
}

/**
 * Legacy simulated fixture executor — retained strictly for report-mechanism diagnostics.
 * Its outputs NEVER qualify a skill for promotion (`executorKind: "simulated_fixture"`, `oracleIsolated: false`).
 */
export function buildSimulatedFixtureExecutor(params: {
  skill: VersionedSkillRecord;
  manifest: HeldoutEvalManifest;
}): EvalCaseExecutor {
  const modes = new Set(
    params.skill.steps
      .map((s) => String((s.params as Record<string, unknown>)?.mode ?? "").trim().toLowerCase())
      .filter(Boolean)
  );
  const solutionByCase = new Map(params.manifest.cases.map((c) => [c.caseId, c.oracleExpectedMarker]));

  return (input: AgentVisibleEvalInput) => {
    const targetFile = input.allowedEditPaths[0];
    let solved = false;
    if (modes.has("normalize_crlf_safe")) {
      solved = true;
    } else if (modes.has("regressing_candidate")) {
      solved = input.family !== "single_function_bug" && input.family !== "api_refactor";
    } else if (modes.has("trim_lines_only")) {
      solved = input.split !== "holdout";
    } else if (modes.has("noop_claim_pass") || modes.has("claim_tests_pass")) {
      return {
        changedFiles: {},
        modelUsed: "simulated::skill-noop",
        fallbackUsed: false,
        cacheHit: false,
        costUsd: 0.005,
        durationMs: 10,
        interventions: 0,
      };
    }

    const marker = solved ? solutionByCase.get(input.caseId)! : "INCOMPLETE_SKILL_PATCH";
    return {
      changedFiles: { [targetFile]: `// ${marker}\n` },
      modelUsed: `simulated::${params.skill.skillId}@v${params.skill.version}`,
      fallbackUsed: false,
      cacheHit: false,
      costUsd: 0.02,
      durationMs: 20,
      interventions: 0,
    };
  };
}

function buildPairSummaries(
  baseline: HeldoutBenchmarkReport,
  candidate: HeldoutBenchmarkReport
): { pairs: HeldoutPairSummary[]; worsenedCaseIds: string[] } {
  const candById = new Map(candidate.rawResults.map((r) => [r.caseId, r]));
  const pairs: HeldoutPairSummary[] = [];
  const worsenedCaseIds: string[] = [];

  for (const b of baseline.rawResults) {
    const c = candById.get(b.caseId);
    if (!c) continue;
    const outcome: "win" | "tie" | "loss" =
      !b.passed && c.passed ? "win" : b.passed && !c.passed ? "loss" : "tie";
    if (outcome === "loss") worsenedCaseIds.push(b.caseId);
    pairs.push({
      caseId: b.caseId,
      family: b.family,
      split: b.split,
      baselinePassed: b.passed,
      candidatePassed: c.passed,
      outcome,
      baselineCostUsd: Number.isFinite(b.totalCostUsd) ? b.totalCostUsd : "unknown",
      candidateCostUsd: Number.isFinite(c.totalCostUsd) ? c.totalCostUsd : "unknown",
    });
  }
  return { pairs, worsenedCaseIds };
}

export function runSkillVersionHeldoutEvaluation(params: {
  ownerId: string;
  workspaceRoot: string;
  skillId: string;
  baselineVersion: number;
  candidateVersion: number;
  manifest?: HeldoutEvalManifest;
  evalId?: string;
  executorVersion?: string;
  allowSimulatedExecutor?: boolean;
  baselineExecutor?: EvalCaseExecutor;
  candidateExecutor?: EvalCaseExecutor;
  interruptAfterCases?: number;
  autoMemoryEnabled?: boolean;
  nowMs?: number;
  baseDataDir?: string;
}):
  | { ok: true; record: SkillHeldoutEvaluationRecord; interrupted: boolean }
  | { ok: false; status: number; eligibleForPromotion: false; reasons: string[] } {
  if (params.autoMemoryEnabled === false) {
    return {
      ok: false,
      status: 403,
      eligibleForPromotion: false,
      reasons: ["Holdout evaluation blocked while autoMemoryEnabled is OFF."],
    };
  }

  const manifest = params.manifest ?? buildOfflinePilotManifest();
  if (manifest.mode === "live") {
    return {
      ok: false,
      status: 403,
      eligibleForPromotion: false,
      reasons: ["Automatic live-model benchmark execution is forbidden; live benchmark remains NOT_RUN."],
    };
  }

  const validation = validateHeldoutManifest(manifest);
  if (!validation.valid) {
    return {
      ok: false,
      status: 400,
      eligibleForPromotion: false,
      reasons: validation.errors,
    };
  }

  const baseline = getSkillVersion({
    skillId: params.skillId,
    version: params.baselineVersion,
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    baseDataDir: params.baseDataDir,
  });
  const candidate = getSkillVersion({
    skillId: params.skillId,
    version: params.candidateVersion,
    ownerId: params.ownerId,
    workspaceRoot: params.workspaceRoot,
    baseDataDir: params.baseDataDir,
  });
  if (!baseline || !candidate) {
    return {
      ok: false,
      status: 404,
      eligibleForPromotion: false,
      reasons: [
        `Stored skill versions v${params.baselineVersion} and v${params.candidateVersion} are required in this workspace scope.`,
      ],
    };
  }

  const db = ensureHeldoutSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const baselineSkillHash = computeVersionedSkillContentHash(baseline);
  const candidateSkillHash = computeVersionedSkillContentHash(candidate);
  const oracleHash = computeManifestOracleHash(manifest);
  const useSimulated = Boolean(
    params.allowSimulatedExecutor || params.baselineExecutor || params.candidateExecutor
  );
  const executorKind: HeldoutExecutorKind = useSimulated ? "simulated_fixture" : "real_sandbox_runner";
  const oracleIsolated = !useSimulated;
  const executorVersion =
    params.executorVersion ??
    (useSimulated ? SIMULATED_HELDOUT_EXECUTOR_VERSION : DEFAULT_HELDOUT_EXECUTOR_VERSION);
  const now = params.nowMs ?? Date.now();
  const sampleLabel: "pilot" | "full" = manifest.cases.length < 30 ? "pilot" : "full";
  const sampleDisclosure = useSimulated
    ? `Simulated fixture run (${manifest.cases.length} cases): NOT eligible for skill promotion. Paid live benchmark is NOT_RUN.`
    : sampleLabel === "pilot"
      ? `Real sandbox node --test pilot (${manifest.cases.length} cases across 6 families, oracle-isolated); live model benchmark is NOT_RUN.`
      : `Real sandbox node --test evaluation (${manifest.cases.length} cases, oracle-isolated); live model benchmark is NOT_RUN.`;

  let evalId = params.evalId?.trim() || `heval_${crypto.randomBytes(6).toString("hex")}`;
  let createdAt = now;

  if (params.evalId) {
    const existing = getSkillHeldoutEvaluation(params.evalId, params.baseDataDir);
    if (!existing || existing.ownerId !== ownerId || existing.workspaceKey !== workspaceKey) {
      return {
        ok: false,
        status: 404,
        eligibleForPromotion: false,
        reasons: ["Heldout evaluation ID not found in this owner/workspace scope."],
      };
    }
    const driftReasons: string[] = [];
    if (existing.skillId !== params.skillId) driftReasons.push("Skill ID changed.");
    if (existing.baselineSkillHash !== baselineSkillHash) driftReasons.push("Baseline skill content hash changed.");
    if (existing.candidateSkillHash !== candidateSkillHash) driftReasons.push("Candidate skill content hash changed.");
    if (existing.manifestHash !== validation.manifestHash) driftReasons.push("Manifest hash changed.");
    if (existing.oracleHash !== oracleHash) driftReasons.push("Oracle hash mismatch.");
    if (existing.seed !== manifest.seed) driftReasons.push("Seed changed.");
    if (existing.budgetUsd !== manifest.budgetUsd) driftReasons.push("Budget mismatch.");
    if (existing.executorVersion !== executorVersion) driftReasons.push("Executor version changed.");
    if (driftReasons.length > 0) {
      const updated: SkillHeldoutEvaluationRecord = {
        ...existing,
        status: "ineligible",
        eligibleForPromotion: false,
        ineligibleReasons: driftReasons,
        updatedAt: now,
      };
      saveRow(db, updated);
      return { ok: false, status: 409, eligibleForPromotion: false, reasons: driftReasons };
    }
    evalId = existing.evalId;
    createdAt = existing.createdAt;
  }

  const ckptRoot = path.join(
    params.baseDataDir ?? path.join(os.tmpdir(), "bitter-heldout-checkpoints"),
    "heldout-checkpoints",
    evalId
  );
  const baseCkpt = path.join(ckptRoot, "baseline.json");
  const candCkpt = path.join(ckptRoot, "candidate.json");

  // 1. Positive and no-op controls run OUTSIDE baseline vs candidate comparison
  const posCtrl = runHeldoutBenchmark({
    manifest,
    variant: "positive_control",
    versionLabel: "control-positive",
    executorKind,
    oracleIsolated,
    externalVerifier: useSimulated ? undefined : verifyProposalInRealSandbox,
    executor: useSimulated
      ? (() => {
          const oracleByCase = new Map(manifest.cases.map((c) => [c.caseId, c.oracleExpectedMarker]));
          return (input: AgentVisibleEvalInput) => ({
            changedFiles: { [input.allowedEditPaths[0]]: `export const fix = () => "${oracleByCase.get(input.caseId)}";\n` },
            modelUsed: "simulated::control-positive",
            fallbackUsed: false,
            cacheHit: false,
            costUsd: 0.01,
            durationMs: 5,
            interventions: 0,
          });
        })()
      : runRealPositiveControlExecutor,
  });
  const noopCtrl = runHeldoutBenchmark({
    manifest,
    variant: "negative_control_noop",
    versionLabel: "control-noop",
    executorKind,
    oracleIsolated,
    externalVerifier: useSimulated ? undefined : verifyProposalInRealSandbox,
    executor: () => ({
      changedFiles: {},
      modelUsed: useSimulated ? "simulated::control-noop" : "sandbox::control-noop",
      fallbackUsed: false,
      cacheHit: false,
      costUsd: 0.001,
      durationMs: 2,
      interventions: 0,
    }),
  });
  const controls: HeldoutControlSummary = {
    positiveControlPassed: posCtrl.ok ? posCtrl.report.passedCases : 0,
    positiveControlTotal: manifest.cases.length,
    noopControlPassed: noopCtrl.ok ? noopCtrl.report.passedCases : 0,
    noopControlTotal: manifest.cases.length,
    controlsValid: Boolean(
      posCtrl.ok &&
        noopCtrl.ok &&
        posCtrl.report.passedCases === manifest.cases.length &&
        noopCtrl.report.passedCases === 0
    ),
  };

  // 2. Run baseline & candidate on locked manifest with checkpoint resume support
  const baseExec: EvalCaseExecutor = useSimulated
    ? (params.baselineExecutor ?? buildSimulatedFixtureExecutor({ skill: baseline, manifest }))
    : (input) => executeSkillProcedureInSandbox({ skill: baseline, input });
  const candExec: EvalCaseExecutor = useSimulated
    ? (params.candidateExecutor ?? buildSimulatedFixtureExecutor({ skill: candidate, manifest }))
    : (input) => executeSkillProcedureInSandbox({ skill: candidate, input });

  const baseRun = runHeldoutBenchmark({
    manifest,
    variant: "baseline",
    versionLabel: `${baseline.skillId}@v${baseline.version}`,
    executorKind,
    oracleIsolated,
    externalVerifier: useSimulated ? undefined : verifyProposalInRealSandbox,
    checkpointPath: baseCkpt,
    interruptAfterCases: params.interruptAfterCases,
    executor: baseExec,
  });
  if (!baseRun.ok) {
    return { ok: false, status: 400, eligibleForPromotion: false, reasons: baseRun.errors };
  }

  const candRun = runHeldoutBenchmark({
    manifest,
    variant: "full",
    versionLabel: `${candidate.skillId}@v${candidate.version}`,
    executorKind,
    oracleIsolated,
    externalVerifier: useSimulated ? undefined : verifyProposalInRealSandbox,
    checkpointPath: candCkpt,
    interruptAfterCases: params.interruptAfterCases,
    executor: candExec,
  });
  if (!candRun.ok) {
    return { ok: false, status: 400, eligibleForPromotion: false, reasons: candRun.errors };
  }

  const interrupted = baseRun.interrupted || candRun.interrupted;
  const comparison = compareHeldoutReports(baseRun.report, candRun.report);
  const { pairs, worsenedCaseIds } = buildPairSummaries(baseRun.report, candRun.report);

  const ineligibleReasons: string[] = [];
  if (executorKind !== "real_sandbox_runner" || !oracleIsolated) {
    ineligibleReasons.push(
      "Simulated or non-isolated fixture executor cannot qualify a skill for promotion."
    );
  }
  if (!controls.controlsValid) {
    ineligibleReasons.push("Positive/no-op benchmark controls did not separate cleanly.");
  }
  if (interrupted || !baseRun.report.complete || !candRun.report.complete) {
    ineligibleReasons.push("Incomplete heldout benchmark: all manifest cases must finish.");
  }
  if (!comparison.comparable) {
    ineligibleReasons.push(...comparison.reasons);
  }
  if (comparison.losses > 0 || worsenedCaseIds.length > 0) {
    ineligibleReasons.push(
      `Candidate regressed on ${worsenedCaseIds.length} heldout case(s): ${worsenedCaseIds.join(", ")}.`
    );
  }
  if (candRun.report.totalCostUsd > manifest.budgetUsd) {
    ineligibleReasons.push(
      `Candidate cost (${candRun.report.totalCostUsd}) exceeded budget (${manifest.budgetUsd}).`
    );
  }

  const status: SkillHeldoutEvaluationRecord["status"] = interrupted
    ? "in_progress"
    : ineligibleReasons.length === 0
      ? "completed"
      : "ineligible";

  const record: SkillHeldoutEvaluationRecord = {
    evalId,
    ownerId,
    workspaceKey,
    skillId: params.skillId.trim(),
    baselineVersion: baseline.version,
    candidateVersion: candidate.version,
    baselineSkillHash,
    candidateSkillHash,
    manifestId: manifest.manifestId,
    manifestHash: validation.manifestHash,
    oracleHash,
    seed: manifest.seed,
    budgetUsd: manifest.budgetUsd,
    executorVersion,
    executorKind,
    oracleIsolated,
    status,
    eligibleForPromotion: status === "completed" && ineligibleReasons.length === 0,
    ineligibleReasons,
    sampleLabel,
    sampleDisclosure,
    liveBenchmarkStatus: "NOT_RUN",
    controls,
    baselineReport: baseRun.report,
    candidateReport: candRun.report,
    comparison,
    pairs,
    worsenedCaseIds,
    createdAt,
    updatedAt: now,
  };

  saveRow(db, record);
  return { ok: true, record, interrupted };
}
