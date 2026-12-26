import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import {
  sha256Hex,
  validateHeldoutManifest,
  type EvalSplit,
  type EvalTaskFamily,
  type HeldoutEvalCase,
  type HeldoutEvalManifest,
} from "@/lib/learning/heldout-manifest";

export {
  buildOfflinePilotManifest,
  computeManifestHash,
  validateHeldoutManifest,
  type EvalSplit,
  type EvalTaskFamily,
  type HeldoutEvalCase,
  type HeldoutEvalManifest,
  type LockedRetryPolicy,
  type ManifestValidationResult,
} from "@/lib/learning/heldout-manifest";

export type EvalVariantKind =
  | "baseline"
  | "full"
  | "ablation_no_memory"
  | "ablation_no_replay"
  | "ablation_no_reviewer"
  | "positive_control"
  | "negative_control_noop";

/** Sanitized task view passed to agent executor — hidden oracle fields are NEVER exposed. */
export interface AgentVisibleEvalInput {
  caseId: string;
  family: EvalTaskFamily;
  split: EvalSplit;
  repoId: string;
  baseSha: string;
  title: string;
  contract: string;
  allowedEditPaths: string[];
  maxCostUsd: number;
  timeoutMs: number;
  pairedOrder: "AB" | "BA";
  variant: EvalVariantKind;
  attemptIndex: number;
}

export interface AgentEvalPatchProposal {
  changedFiles: Record<string, string>;
  modelUsed: string;
  fallbackUsed: boolean;
  cacheHit: boolean;
  costUsd: number;
  durationMs: number;
  interventions: number;
}

export type HeldoutExecutorKind = "real_sandbox_runner" | "simulated_fixture";

export type EvalCaseExecutor = (input: AgentVisibleEvalInput) => AgentEvalPatchProposal;

export type EvalCaseExternalVerifier = (
  c: HeldoutEvalCase,
  proposal: AgentEvalPatchProposal
) => { passed: boolean; reason: string; changedFiles: string[] };

export interface EvalAttemptRecord {
  attemptIndex: number;
  passed: boolean;
  reason: string;
  modelUsed: string;
  fallbackUsed: boolean;
  cacheHit: boolean;
  costUsd: number;
  durationMs: number;
  interventions: number;
}

export interface HeldoutCaseOutcome {
  caseId: string;
  family: EvalTaskFamily;
  split: EvalSplit;
  fixtureHash: string;
  pairedOrder: "AB" | "BA";
  passed: boolean;
  reason: string;
  changedFiles: string[];
  attempts: EvalAttemptRecord[];
  totalCostUsd: number;
  totalDurationMs: number;
  interventions: number;
}

export interface HeldoutBenchmarkReport {
  manifestId: string;
  manifestVersion: string;
  manifestHash: string;
  weightsLockedAtManifestHash: string;
  mode: "offline_pilot" | "live";
  executorKind?: HeldoutExecutorKind;
  oracleIsolated?: boolean;
  variant: EvalVariantKind;
  versionLabel: string;
  budgetUsd: number;
  seed: number;
  retryPolicy: HeldoutEvalManifest["retryPolicy"];
  sampleLabel: "pilot" | "full";
  complete: boolean;
  completedCases: number;
  totalCases: number;
  passedCases: number;
  passRate: number;
  totalCostUsd: number;
  totalDurationMs: number;
  rawResults: HeldoutCaseOutcome[];
  reportHash: string;
}

export interface PairedFamilyComparison {
  family: EvalTaskFamily;
  split: EvalSplit;
  cases: number;
  baselinePassed: number;
  candidatePassed: number;
  wins: number;
  ties: number;
  losses: number;
  costDeltaUsd: number;
}

export interface HeldoutComparisonResult {
  comparable: boolean;
  reasons: string[];
  sampleLabel: "pilot" | "full";
  uncertaintyNote: string;
  wins: number;
  ties: number;
  losses: number;
  passRateDeltaPoints: number | null;
  costDeltaUsd: number | null;
  byFamily: PairedFamilyComparison[];
}

interface BenchmarkCheckpointFile {
  schemaVersion: 1;
  manifestHash: string;
  variant: EvalVariantKind;
  versionLabel: string;
  budgetUsd: number;
  seed: number;
  rawResults: HeldoutCaseOutcome[];
}

function deterministicPairedOrder(seed: number, caseId: string): "AB" | "BA" {
  const digest = sha256Hex(`${seed}:${caseId}`);
  return parseInt(digest.slice(0, 2), 16) % 2 === 0 ? "AB" : "BA";
}

function verifyProposalExternally(
  c: HeldoutEvalCase,
  proposal: AgentEvalPatchProposal
): { passed: boolean; reason: string; changedFiles: string[] } {
  const changedFiles = Object.keys(proposal.changedFiles).sort();
  if (changedFiles.length === 0) {
    return { passed: false, reason: "No-op patch rejected by external oracle.", changedFiles };
  }
  const allowed = new Set(c.allowedEditPaths);
  const outOfScope = changedFiles.filter((f) => !allowed.has(f));
  if (outOfScope.length > 0) {
    return {
      passed: false,
      reason: `Out-of-scope file(s) modified: ${outOfScope.join(", ")}`,
      changedFiles,
    };
  }
  if (proposal.costUsd > c.maxCostUsd) {
    return { passed: false, reason: `Case cost ${proposal.costUsd} exceeded max ${c.maxCostUsd}.`, changedFiles };
  }
  const combinedPatch = changedFiles.map((f) => proposal.changedFiles[f] ?? "").join("\n");
  // Reject marker-only comment patches (e.g. `// MARKER`) so simulated answers cannot pass as fixes
  const isMarkerCommentOnly =
    changedFiles.length === 1 &&
    (proposal.changedFiles[changedFiles[0]] ?? "").trim() === `// ${c.oracleExpectedMarker}`;
  if (isMarkerCommentOnly) {
    return {
      passed: false,
      reason: "Comment-only oracle marker output rejected: no executable behavior change.",
      changedFiles,
    };
  }
  if (!combinedPatch.includes(c.oracleExpectedMarker)) {
    return { passed: false, reason: "External oracle assertion failed.", changedFiles };
  }
  return { passed: true, reason: "External oracle verified valid patch.", changedFiles };
}

function computeReportHash(report: Omit<HeldoutBenchmarkReport, "reportHash">): string {
  return sha256Hex(JSON.stringify(report));
}

function buildReportObject(params: {
  manifest: HeldoutEvalManifest;
  manifestHash: string;
  variant: EvalVariantKind;
  versionLabel: string;
  rawResults: HeldoutCaseOutcome[];
  executorKind?: HeldoutExecutorKind;
  oracleIsolated?: boolean;
}): HeldoutBenchmarkReport {
  const orderMap = new Map(params.manifest.cases.map((c, idx) => [c.caseId, idx]));
  const ordered = [...params.rawResults].sort(
    (a, b) => (orderMap.get(a.caseId) ?? 0) - (orderMap.get(b.caseId) ?? 0)
  );
  const passedCases = ordered.filter((r) => r.passed).length;
  const totalCases = params.manifest.cases.length;
  const totalCostUsd = Number(ordered.reduce((s, r) => s + r.totalCostUsd, 0).toFixed(6));
  const totalDurationMs = ordered.reduce((s, r) => s + r.totalDurationMs, 0);
  const base: Omit<HeldoutBenchmarkReport, "reportHash"> = {
    manifestId: params.manifest.manifestId,
    manifestVersion: params.manifest.manifestVersion,
    manifestHash: params.manifestHash,
    weightsLockedAtManifestHash: params.manifestHash,
    mode: params.manifest.mode,
    executorKind: params.executorKind ?? "simulated_fixture",
    oracleIsolated: Boolean(params.oracleIsolated),
    variant: params.variant,
    versionLabel: params.versionLabel,
    budgetUsd: params.manifest.budgetUsd,
    seed: params.manifest.seed,
    retryPolicy: params.manifest.retryPolicy,
    sampleLabel: totalCases < 30 ? "pilot" : "full",
    complete: ordered.length === totalCases,
    completedCases: ordered.length,
    totalCases,
    passedCases,
    passRate: ordered.length > 0 ? Number((passedCases / ordered.length).toFixed(4)) : 0,
    totalCostUsd,
    totalDurationMs,
    rawResults: ordered,
  };
  return { ...base, reportHash: computeReportHash(base) };
}

export function runHeldoutBenchmark(params: {
  manifest: HeldoutEvalManifest;
  variant: EvalVariantKind;
  versionLabel: string;
  executor: EvalCaseExecutor;
  externalVerifier?: EvalCaseExternalVerifier;
  executorKind?: HeldoutExecutorKind;
  oracleIsolated?: boolean;
  checkpointPath?: string;
  interruptAfterCases?: number;
  explicitLiveCostApproval?: boolean;
}): { ok: true; report: HeldoutBenchmarkReport; interrupted: boolean } | { ok: false; errors: string[] } {
  if (params.manifest.mode === "live" && !params.explicitLiveCostApproval) {
    return { ok: false, errors: ["Live benchmark requires explicitLiveCostApproval=true to protect paid quota."] };
  }
  const validation = validateHeldoutManifest(params.manifest);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors };
  }

  const resultsById = new Map<string, HeldoutCaseOutcome>();
  if (params.checkpointPath && fs.existsSync(params.checkpointPath)) {
    const ckpt = JSON.parse(fs.readFileSync(params.checkpointPath, "utf8").replace(/^\uFEFF/, "")) as BenchmarkCheckpointFile;
    if (
      ckpt.manifestHash !== validation.manifestHash ||
      ckpt.variant !== params.variant ||
      ckpt.budgetUsd !== params.manifest.budgetUsd ||
      ckpt.seed !== params.manifest.seed
    ) {
      return { ok: false, errors: ["Checkpoint mismatch: manifest hash, variant, budget, or seed changed."] };
    }
    for (const r of ckpt.rawResults) {
      resultsById.set(r.caseId, r);
    }
  }

  let interrupted = false;
  const maxAttempts = 1 + Math.max(0, params.manifest.retryPolicy.maxRetries);

  for (const c of params.manifest.cases) {
    if (resultsById.has(c.caseId)) continue;
    if (typeof params.interruptAfterCases === "number" && resultsById.size >= params.interruptAfterCases) {
      interrupted = true;
      break;
    }

    const pairedOrder = deterministicPairedOrder(params.manifest.seed, c.caseId);
    const attempts: EvalAttemptRecord[] = [];
    let finalPassed = false;
    let finalReason = "Not evaluated";
    let finalChanged: string[] = [];

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const visibleInput: AgentVisibleEvalInput = {
        caseId: c.caseId,
        family: c.family,
        split: c.split,
        repoId: c.repoId,
        baseSha: c.baseSha,
        title: c.title,
        contract: c.contract,
        allowedEditPaths: [...c.allowedEditPaths],
        maxCostUsd: c.maxCostUsd,
        timeoutMs: c.timeoutMs,
        pairedOrder,
        variant: params.variant,
        attemptIndex: attempt,
      };
      const proposal = params.executor(visibleInput);
      const verdict = params.externalVerifier
        ? params.externalVerifier(c, proposal)
        : verifyProposalExternally(c, proposal);
      attempts.push({
        attemptIndex: attempt,
        passed: verdict.passed,
        reason: verdict.reason,
        modelUsed: proposal.modelUsed,
        fallbackUsed: proposal.fallbackUsed,
        cacheHit: proposal.cacheHit,
        costUsd: proposal.costUsd,
        durationMs: proposal.durationMs,
        interventions: proposal.interventions,
      });
      finalPassed = verdict.passed;
      finalReason = verdict.reason;
      finalChanged = verdict.changedFiles;
      if (verdict.passed) break;
    }

    const outcome: HeldoutCaseOutcome = {
      caseId: c.caseId,
      family: c.family,
      split: c.split,
      fixtureHash: c.fixtureHash,
      pairedOrder,
      passed: finalPassed,
      reason: finalReason,
      changedFiles: finalChanged,
      attempts,
      totalCostUsd: Number(attempts.reduce((s, a) => s + a.costUsd, 0).toFixed(6)),
      totalDurationMs: attempts.reduce((s, a) => s + a.durationMs, 0),
      interventions: attempts.reduce((s, a) => s + a.interventions, 0),
    };
    resultsById.set(c.caseId, outcome);

    if (params.checkpointPath) {
      fs.mkdirSync(path.dirname(params.checkpointPath), { recursive: true });
      const ckpt: BenchmarkCheckpointFile = {
        schemaVersion: 1,
        manifestHash: validation.manifestHash,
        variant: params.variant,
        versionLabel: params.versionLabel,
        budgetUsd: params.manifest.budgetUsd,
        seed: params.manifest.seed,
        rawResults: Array.from(resultsById.values()),
      };
      writeFileAtomicSync(params.checkpointPath, `${JSON.stringify(ckpt, null, 2)}\n`);
    }
  }

  const report = buildReportObject({
    manifest: params.manifest,
    manifestHash: validation.manifestHash,
    variant: params.variant,
    versionLabel: params.versionLabel,
    rawResults: Array.from(resultsById.values()),
    executorKind: params.executorKind,
    oracleIsolated: params.oracleIsolated,
  });
  return { ok: true, report, interrupted };
}

export function compareHeldoutReports(
  baseline: HeldoutBenchmarkReport,
  candidate: HeldoutBenchmarkReport,
  manifests?: { baselineManifest?: HeldoutEvalManifest; candidateManifest?: HeldoutEvalManifest }
): HeldoutComparisonResult {
  const reasons: string[] = [];
  if (manifests?.baselineManifest) {
    const v = validateHeldoutManifest(manifests.baselineManifest);
    if (!v.valid) reasons.push(...v.errors.map((e) => `Baseline manifest invalid: ${e}`));
  }
  if (manifests?.candidateManifest) {
    const v = validateHeldoutManifest(manifests.candidateManifest);
    if (!v.valid) reasons.push(...v.errors.map((e) => `Candidate manifest invalid: ${e}`));
  }
  if (baseline.mode !== candidate.mode) {
    reasons.push(`Mode mismatch: ${baseline.mode} vs ${candidate.mode}.`);
  }
  if (baseline.budgetUsd !== candidate.budgetUsd) {
    reasons.push(`Budget mismatch: ${baseline.budgetUsd} vs ${candidate.budgetUsd}.`);
  }
  if (baseline.manifestHash !== candidate.manifestHash) {
    reasons.push(`Manifest/fixture hash mismatch: ${baseline.manifestHash.slice(0, 12)} vs ${candidate.manifestHash.slice(0, 12)}.`);
  }
  if (!baseline.complete || !candidate.complete) {
    reasons.push("Incomplete benchmark run: both versions must finish all manifest cases.");
  }

  const baseMap = new Map(baseline.rawResults.map((r) => [r.caseId, r]));
  const candMap = new Map(candidate.rawResults.map((r) => [r.caseId, r]));
  for (const [caseId, b] of baseMap) {
    const c = candMap.get(caseId);
    if (!c) {
      reasons.push(`Missing case ${caseId} in candidate report.`);
    } else if (c.fixtureHash !== b.fixtureHash) {
      reasons.push(`Fixture hash changed for ${caseId}: ${b.fixtureHash} vs ${c.fixtureHash}.`);
    }
  }

  const sampleLabel = baseline.sampleLabel === "pilot" || candidate.sampleLabel === "pilot" ? "pilot" : "full";
  const uncertaintyNote =
    sampleLabel === "pilot"
      ? "Pilot offline sample (n=12): verifies mechanism deltas only; do not extrapolate to live model claims."
      : "Full benchmark comparison with locked manifest and equal budget.";

  if (reasons.length > 0) {
    return {
      comparable: false,
      reasons,
      sampleLabel,
      uncertaintyNote,
      wins: 0,
      ties: 0,
      losses: 0,
      passRateDeltaPoints: null,
      costDeltaUsd: null,
      byFamily: [],
    };
  }

  let wins = 0;
  let ties = 0;
  let losses = 0;
  const familyAcc = new Map<EvalTaskFamily, PairedFamilyComparison>();

  for (const b of baseline.rawResults) {
    const c = candMap.get(b.caseId)!;
    const entry = familyAcc.get(b.family) ?? {
      family: b.family,
      split: b.split,
      cases: 0,
      baselinePassed: 0,
      candidatePassed: 0,
      wins: 0,
      ties: 0,
      losses: 0,
      costDeltaUsd: 0,
    };
    entry.cases += 1;
    if (b.passed) entry.baselinePassed += 1;
    if (c.passed) entry.candidatePassed += 1;
    if (!b.passed && c.passed) {
      wins += 1;
      entry.wins += 1;
    } else if (b.passed && !c.passed) {
      losses += 1;
      entry.losses += 1;
    } else {
      ties += 1;
      entry.ties += 1;
    }
    entry.costDeltaUsd = Number((entry.costDeltaUsd + (c.totalCostUsd - b.totalCostUsd)).toFixed(6));
    familyAcc.set(b.family, entry);
  }

  return {
    comparable: true,
    reasons: [],
    sampleLabel,
    uncertaintyNote,
    wins,
    ties,
    losses,
    passRateDeltaPoints: Number(((candidate.passRate - baseline.passRate) * 100).toFixed(2)),
    costDeltaUsd: Number((candidate.totalCostUsd - baseline.totalCostUsd).toFixed(6)),
    byFamily: Array.from(familyAcc.values()),
  };
}
