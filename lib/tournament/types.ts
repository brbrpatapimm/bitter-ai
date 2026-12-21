import "server-only";
import type { CheckpointOwner } from "@/lib/checkpoints";
import { isModelOnCooldown } from "@/lib/llm";
import { resolveModelChain, type AvailableModel } from "@/lib/models";
import type { SubagentRunResult } from "@/lib/types";

export type ModelFamily =
  | "gemini" | "claude" | "openai" | "deepseek" | "qwen" | "llama" | "mistral" | "other";

export type TournamentVerifyStatus = "passed" | "failed" | "skipped" | "unavailable";
export type TournamentCandidateStatus = "done" | "failed" | "cancelled";

export interface TournamentModelPick {
  modelId: string;
  family: ModelFamily;
  strategyLabel: string;
  strategyHint: string;
}

export interface TournamentScoreInput {
  verifyPassed: boolean;
  changedFilesCount: number;
  diffLines: number;
  diagnosticErrors: number;
  qualityWarnings: number;
  durationMs: number;
}

export interface WorkspaceFileFingerprint {
  existed: boolean;
  hash: string | null;
  sizeBytes: number;
  isBinary: boolean;
  isSymlink: boolean;
}

export interface WorkspaceStartManifest {
  headOid: string;
  indexStageHash: string;
  dirtyTrackedPatch: string;
  startOverlay: Map<string, WorkspaceFileFingerprint>;
  startContents: Map<string, Buffer>;
  untrackedContents: Map<string, Buffer>;
  trackedDirtyPaths: Set<string>;
}

export interface TournamentApplyConflict {
  path: string;
  reason: string;
}

export interface PostApplyVerificationResult {
  ran: boolean;
  passed: boolean;
  status: TournamentVerifyStatus;
  exitCode: number;
  outputTail: string;
}

export interface TournamentCandidateResult {
  candidateIndex: number;
  modelId: string;
  family: ModelFamily;
  strategyLabel: string;
  status: TournamentCandidateStatus;
  baselineOk: boolean;
  verifyStatus: TournamentVerifyStatus;
  verifyPassed: boolean;
  verifyExitCode: number;
  verifyOutputTail: string;
  eligible: boolean;
  rejectionReasons: string[];
  testIntegrityTampered?: boolean;
  testIntegritySignals?: string[];
  changedFiles: string[];
  deletedFiles: string[];
  renamedFiles?: Array<{ from: string; to: string }>;
  artifactFiles?: string[];
  diffInsertions: number;
  diffDeletions: number;
  diffLines: number;
  diagnosticErrors: number;
  qualityWarnings: number;
  durationMs: number;
  score: number;
  summary: string;
  error?: string;
}

export interface TournamentSolveResult {
  ok: boolean;
  appliedWinner: boolean;
  previewOnly?: boolean;
  cancelled?: boolean;
  synthesizedWinner?: boolean;
  applyConflict?: boolean;
  conflictFiles?: TournamentApplyConflict[];
  partialApply?: boolean;
  rolledBackFiles?: string[];
  failedApplyFiles?: string[];
  postApplyVerification?: PostApplyVerificationResult;
  verificationDrift?: boolean;
  preservedRecoveryPath?: string;
  tieBreakReason?: string;
  winnerIndex: number | null;
  winnerModel: string | null;
  winnerReason: string;
  appliedFiles: string[];
  candidates: TournamentCandidateResult[];
  comparativeSynthesisHint?: string;
  durationMs: number;
  error?: string;
}

export type TournamentCandidateRunner = (ctx: {
  candidateIndex: number;
  pick: TournamentModelPick;
  worktreeCwd: string;
  gitTopLevel: string;
  taskPrompt: string;
  signal: AbortSignal;
}) => Promise<{ status: TournamentCandidateStatus; summary: string; modelUsed?: string; error?: string }>;

export interface RunTournamentOptions {
  cwd: string;
  problem: string;
  verifyCommand?: string;
  verifyTimeoutMs?: number;
  candidatesCount?: number;
  applyWinner?: boolean;
  liveModels: AvailableModel[];
  primaryModelChain: string[];
  signal: AbortSignal;
  checkpointId?: string;
  checkpointOwner?: CheckpointOwner;
  maxStepsPerCandidate?: number;
  enableCrossSynthesis?: boolean;
  evaluatorPaths?: string[];
  onCandidateUpdate?: (agents: SubagentRunResult[]) => void;
  candidateRunner?: TournamentCandidateRunner;
  synthesisRunner?: TournamentCandidateRunner;
}

export interface WorktreeDelta {
  changedFiles: string[];
  deletedFiles: string[];
  renamedFiles?: Array<{ from: string; to: string }>;
  artifactFiles?: string[];
  diffInsertions: number;
  diffDeletions: number;
  diffLines: number;
  diffText: string;
  fileContents: Map<string, Buffer>;
}

const STRATEGY_ANGLES: Array<{ label: string; hint: string }> = [
  {
    label: "Surgical Root-Cause",
    hint: "Focus on the minimal, narrowest root-cause patch with zero unnecessary refactoring. Inspect callers with `find_callers`/`read_symbol`, edit cleanly with hash-anchored `edit_file`, and run the verification command.",
  },
  {
    label: "Structural & Edge-Case Hardening",
    hint: "Analyze underlying data/state invariants and edge cases carefully, fix the architectural cause cleanly (including any missing guard or regression test), and verify 100% pass.",
  },
  {
    label: "Defensive Clean Rewrite",
    hint: "Audit assumptions across the failing call path, eliminate subtle race/boundary bugs cleanly, keep the diff focused, and verify 100% pass.",
  },
];

export function classifyModelFamily(modelId: string): ModelFamily {
  const lower = (modelId || "").toLowerCase();
  if (/gemini|hydrogen|neon|gemma/.test(lower)) return "gemini";
  if (/claude|sonnet|opus|haiku/.test(lower)) return "claude";
  if (/gpt-|o1\b|o3\b|o4\b|codex|openai/.test(lower)) return "openai";
  if (/deepseek/.test(lower)) return "deepseek";
  if (/qwen/.test(lower)) return "qwen";
  if (/llama|nemotron/.test(lower)) return "llama";
  if (/mistral|devstral|codestral/.test(lower)) return "mistral";
  return "other";
}

function buildHealthyCandidatePool(liveModels: AvailableModel[], primaryModelChain: string[]): string[] {
  const smartest = resolveModelChain("smartest", liveModels);
  const toolCapableMap = new Map(liveModels.map((m) => [m.id, m.supportsTools !== false]));
  const pool: string[] = [];
  const seen = new Set<string>();

  for (const id of [...primaryModelChain, ...smartest]) {
    if (!id || id === "auto" || id.startsWith("auto:") || seen.has(id)) continue;
    if (toolCapableMap.get(id) === false || isModelOnCooldown(id)) continue;
    seen.add(id);
    pool.push(id);
  }
  if (pool.length === 0) {
    for (const id of primaryModelChain) {
      if (id && !seen.has(id)) { seen.add(id); pool.push(id); }
    }
  }
  return pool.length > 0 ? pool : ["auto"];
}

export function selectDiverseTournamentModels(
  liveModels: AvailableModel[],
  primaryModelChain: string[],
  count = 2
): TournamentModelPick[] {
  const targetCount = Math.min(Math.max(Math.floor(count), 2), 3);
  const pool = buildHealthyCandidatePool(liveModels, primaryModelChain);
  const chosen: Array<{ modelId: string; family: ModelFamily }> = [];
  const usedFamilies = new Set<ModelFamily>();

  for (const id of pool) {
    if (chosen.length >= targetCount) break;
    const fam = classifyModelFamily(id);
    if (!usedFamilies.has(fam)) {
      usedFamilies.add(fam);
      chosen.push({ modelId: id, family: fam });
    }
  }
  for (const id of pool) {
    if (chosen.length >= targetCount) break;
    if (!chosen.some((c) => c.modelId === id)) chosen.push({ modelId: id, family: classifyModelFamily(id) });
  }
  while (chosen.length < targetCount) chosen.push({ modelId: pool[0], family: classifyModelFamily(pool[0]) });

  return chosen.map((c, idx) => ({
    modelId: c.modelId,
    family: c.family,
    strategyLabel: STRATEGY_ANGLES[idx % STRATEGY_ANGLES.length].label,
    strategyHint: STRATEGY_ANGLES[idx % STRATEGY_ANGLES.length].hint,
  }));
}

export function scoreTournamentCandidate(m: TournamentScoreInput): number {
  let score = 0;
  if (m.verifyPassed) score += 10_000;
  score += m.changedFilesCount > 0 ? 500 : -1_000;
  score += m.diagnosticErrors === 0 ? 400 : -Math.min(1_500, m.diagnosticErrors * 150);
  score += m.qualityWarnings === 0 ? 100 : -Math.min(300, m.qualityWarnings * 30);
  score -= Math.min(250, Math.round(Math.max(0, m.diffLines) * 0.5));
  score -= Math.min(100, Math.max(0, m.changedFilesCount - 1) * 8);
  score -= Math.min(50, Math.round(Math.max(0, m.durationMs) / 4_000));
  return score;
}

export function compareEligibleCandidates(
  a: TournamentCandidateResult,
  b: TournamentCandidateResult
): number {
  if (b.score !== a.score) return b.score - a.score;
  if (a.diagnosticErrors !== b.diagnosticErrors) return a.diagnosticErrors - b.diagnosticErrors;
  if (a.diffLines !== b.diffLines) return a.diffLines - b.diffLines;
  const aFiles = a.changedFiles.length + a.deletedFiles.length;
  const bFiles = b.changedFiles.length + b.deletedFiles.length;
  if (aFiles !== bFiles) return aFiles - bFiles;
  if (a.durationMs !== b.durationMs) return a.durationMs - b.durationMs;
  return a.candidateIndex - b.candidateIndex;
}

export function explainCandidateTieBreak(
  winner: TournamentCandidateResult,
  runnerUp: TournamentCandidateResult
): string | undefined {
  if (winner.score !== runnerUp.score) return undefined;
  if (winner.diagnosticErrors !== runnerUp.diagnosticErrors) {
    return `tie-break: fewer diagnostic errors (${winner.diagnosticErrors} vs ${runnerUp.diagnosticErrors})`;
  }
  if (winner.diffLines !== runnerUp.diffLines) {
    return `tie-break: smaller diff (${winner.diffLines} vs ${runnerUp.diffLines} lines)`;
  }
  const wFiles = winner.changedFiles.length + winner.deletedFiles.length;
  const rFiles = runnerUp.changedFiles.length + runnerUp.deletedFiles.length;
  if (wFiles !== rFiles) {
    return `tie-break: fewer touched files (${wFiles} vs ${rFiles})`;
  }
  if (winner.durationMs !== runnerUp.durationMs) {
    return `tie-break: faster completion (${winner.durationMs}ms vs ${runnerUp.durationMs}ms)`;
  }
  return `tie-break: deterministic candidate index (#${winner.candidateIndex + 1} before #${runnerUp.candidateIndex + 1})`;
}

export function evaluateCandidateEligibility(input: {
  baselineOk: boolean;
  status: TournamentCandidateStatus;
  verifyStatus: TournamentVerifyStatus;
  verifyPassed: boolean;
  changedFilesCount: number;
  deletedFilesCount: number;
  artifactFilesCount: number;
  testIntegrityTampered?: boolean;
  testIntegritySignals?: string[];
}): { eligible: boolean; rejectionReasons: string[] } {
  const reasons: string[] = [];
  if (!input.baselineOk) reasons.push("baseline_replication_failed");
  if (input.status === "cancelled") reasons.push("cancelled");
  else if (input.status !== "done") reasons.push("execution_failed");

  const relevantCount = input.changedFilesCount + input.deletedFilesCount;
  if (relevantCount === 0) {
    reasons.push(input.artifactFilesCount > 0 ? "only_test_or_build_artifacts" : "no_relevant_delta");
  }
  if (input.testIntegrityTampered) {
    const signals = input.testIntegritySignals ?? [];
    if (signals.includes("evaluator_modified")) reasons.push("evaluator_modified");
    else reasons.push("test_integrity_tampered");
  }
  if (input.verifyStatus === "unavailable") reasons.push("verification_unavailable");
  else if (input.verifyStatus === "skipped") reasons.push("verification_skipped");
  else if (!input.verifyPassed || input.verifyStatus !== "passed") reasons.push("verification_failed");

  return { eligible: reasons.length === 0, rejectionReasons: reasons };
}
