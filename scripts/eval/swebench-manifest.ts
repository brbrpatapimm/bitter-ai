import crypto from "node:crypto";
import os from "node:os";
import { execFileSync } from "node:child_process";
import type {
  EvalManifest,
  EvalManifestDiff,
  EvalManifestDiffEntry,
  EvalRunMode,
  EvalSourceGroup,
  RealRepoTaskSpec,
  SweTaskSpec,
} from "./swebench-types";

export const EVAL_MANIFEST_SCHEMA_VERSION = "04.v1";
export const EXPECTED_SYNTHETIC_DATASET_VERSION = "mini-swebench-100-v1";

export const EXPECTED_SYNTHETIC_CATEGORY_COUNTS: Readonly<Record<string, number>> = {
  "Bug fixing": 20,
  "Feature implementation": 20,
  Refactoring: 15,
  "Test writing": 10,
  "Cross-file changes": 15,
  "Failure recovery": 10,
  "Long-context reasoning": 10,
};

export interface DatasetValidationResult {
  valid: boolean;
  totalTasks: number;
  uniqueIds: number;
  duplicateIds: string[];
  missingCategories: string[];
  categoryCounts: Record<string, number>;
  correlatedFamilies: Record<string, string[]>;
  errors: string[];
}

export function computeDatasetHash(tasks: SweTaskSpec[]): string {
  const payload = tasks.map((t) => ({
    id: t.id,
    category: t.category,
    title: t.title,
    protectedTestFiles: [...t.protectedTestFiles].sort(),
    testCommand: t.testCommand,
    correlatedFamily: t.correlatedFamily ?? null,
    sourceGroup: t.sourceGroup ?? "synthetic",
  }));
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

export function collectCorrelatedFamilies(tasks: SweTaskSpec[]): Record<string, string[]> {
  const map = new Map<string, string[]>();
  for (const task of tasks) {
    if (!task.correlatedFamily) continue;
    const list = map.get(task.correlatedFamily) ?? [];
    list.push(task.id);
    map.set(task.correlatedFamily, list);
  }
  const out: Record<string, string[]> = {};
  for (const [family, ids] of [...map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (ids.length > 1) out[family] = ids;
  }
  return out;
}

export function validateSyntheticDataset(tasks: SweTaskSpec[]): DatasetValidationResult {
  const seen = new Set<string>();
  const duplicateIds: string[] = [];
  const categoryCounts: Record<string, number> = {};
  const errors: string[] = [];

  for (const task of tasks) {
    if (seen.has(task.id)) {
      duplicateIds.push(task.id);
    }
    seen.add(task.id);
    categoryCounts[task.category] = (categoryCounts[task.category] ?? 0) + 1;
    if (task.protectedTestFiles.length === 0) {
      errors.push(`Task ${task.id} has no protectedTestFiles.`);
    }
    if (!task.testCommand[0]) {
      errors.push(`Task ${task.id} has an empty testCommand.`);
    }
  }

  if (duplicateIds.length > 0) {
    errors.push(`Duplicate task IDs detected: ${[...new Set(duplicateIds)].join(", ")}`);
  }

  const missingCategories: string[] = [];
  for (const [category, expected] of Object.entries(EXPECTED_SYNTHETIC_CATEGORY_COUNTS)) {
    const actual = categoryCounts[category] ?? 0;
    if (actual === 0) missingCategories.push(category);
    if (actual !== expected) {
      errors.push(`Category "${category}" expected ${expected} tasks, found ${actual}.`);
    }
  }

  for (const category of Object.keys(categoryCounts)) {
    if (!(category in EXPECTED_SYNTHETIC_CATEGORY_COUNTS)) {
      errors.push(`Unexpected category "${category}" with ${categoryCounts[category]} tasks.`);
    }
  }

  if (tasks.length !== 100) {
    errors.push(`Expected exactly 100 synthetic tasks, found ${tasks.length}.`);
  }

  return {
    valid: errors.length === 0,
    totalTasks: tasks.length,
    uniqueIds: seen.size,
    duplicateIds: [...new Set(duplicateIds)],
    missingCategories,
    categoryCounts,
    correlatedFamilies: collectCorrelatedFamilies(tasks),
    errors,
  };
}

export function validateRealRepoTask(task: RealRepoTaskSpec): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!task.id.trim()) errors.push("Real-repo task is missing id.");
  if (!task.approvedByOwner) errors.push(`Task ${task.id}: approvedByOwner must be true.`);
  if (!/^[0-9a-f]{7,40}$/i.test(task.baseCommit)) {
    errors.push(`Task ${task.id}: baseCommit must be a locked Git SHA (7-40 hex chars).`);
  }
  if (!task.description.trim()) errors.push(`Task ${task.id}: description is required.`);
  if (task.allowedEditPaths.length === 0) {
    errors.push(`Task ${task.id}: allowedEditPaths must declare permitted edit scope.`);
  }
  if (task.protectedTestFiles.length === 0) {
    errors.push(`Task ${task.id}: protectedTestFiles must lock hidden evaluator files.`);
  }
  if (task.evaluationCriteria.length === 0) {
    errors.push(`Task ${task.id}: evaluationCriteria must be explicitly defined.`);
  }
  if (task.referenceSolutionExcluded !== true) {
    errors.push(`Task ${task.id}: referenceSolutionExcluded must be true.`);
  }
  if (
    task.referencePatchPath &&
    task.description.toLowerCase().includes(task.referencePatchPath.toLowerCase())
  ) {
    errors.push(`Task ${task.id}: description leaks referencePatchPath.`);
  }
  return { valid: errors.length === 0, errors };
}

export function readCurrentGitCommitSha(cwd = process.cwd()): string | null {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

export function buildEvalManifest(params: {
  runId?: string;
  mode: EvalRunMode;
  sourceGroup?: EvalSourceGroup;
  tasks: SweTaskSpec[];
  commitSha?: string | null;
  datasetVersion?: string;
  gatewayVersion?: string | null;
  timeoutMs: number;
  repeat: number;
  modelRequested: string | null;
  modelsObserved?: string[];
  allowFallback?: boolean;
  tokenBudget?: number | null;
  costBudgetUsd?: number | null;
  pilotOnly?: boolean;
  liveApproved?: boolean;
  currency?: string | null;
  pricingDate?: string | null;
  pricingVersion?: string | null;
}): EvalManifest {
  const categoryCounts: Record<string, number> = {};
  for (const t of params.tasks) {
    categoryCounts[t.category] = (categoryCounts[t.category] ?? 0) + 1;
  }
  const hostnameHash = crypto
    .createHash("sha256")
    .update(os.hostname() || "unknown")
    .digest("hex")
    .slice(0, 12);

  return {
    schemaVersion: EVAL_MANIFEST_SCHEMA_VERSION,
    runId: params.runId || `eval-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
    mode: params.mode,
    sourceGroup: params.sourceGroup ?? "synthetic",
    createdAt: new Date().toISOString(),
    commitSha: params.commitSha ?? readCurrentGitCommitSha(),
    datasetVersion: params.datasetVersion ?? EXPECTED_SYNTHETIC_DATASET_VERSION,
    datasetHash: computeDatasetHash(params.tasks),
    taskIds: params.tasks.map((t) => t.id),
    categoryCounts,
    correlatedFamilies: collectCorrelatedFamilies(params.tasks),
    toolConfig: {
      profile: "coding",
      strategy: "eval-default",
      protectedFilesEnforced: true,
    },
    environment: {
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      hostnameHash,
    },
    gatewayVersion: params.gatewayVersion ?? null,
    timeoutMs: params.timeoutMs,
    repeat: params.repeat,
    modelRequested: params.modelRequested,
    modelsObserved: [...new Set(params.modelsObserved ?? [])],
    allowFallback: Boolean(params.allowFallback),
    tokenBudget: params.tokenBudget ?? null,
    costBudgetUsd: params.costBudgetUsd ?? null,
    pilotOnly: Boolean(params.pilotOnly),
    liveApproved: Boolean(params.liveApproved),
    currency: params.currency ?? null,
    pricingDate: params.pricingDate ?? null,
    pricingVersion: params.pricingVersion ?? null,
  };
}

function stableEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function compareEvalManifests(
  baseline: EvalManifest,
  candidate: EvalManifest
): EvalManifestDiff {
  const differences: EvalManifestDiffEntry[] = [];
  const check = (field: string, a: unknown, b: unknown, severity: "breaking" | "info") => {
    if (!stableEqual(a, b)) {
      differences.push({ field, baseline: a, candidate: b, severity });
    }
  };

  check("mode", baseline.mode, candidate.mode, "breaking");
  check("sourceGroup", baseline.sourceGroup, candidate.sourceGroup, "breaking");
  check("datasetVersion", baseline.datasetVersion, candidate.datasetVersion, "breaking");
  check("datasetHash", baseline.datasetHash, candidate.datasetHash, "breaking");
  check("taskIds", [...baseline.taskIds].sort(), [...candidate.taskIds].sort(), "breaking");
  check("modelRequested", baseline.modelRequested, candidate.modelRequested, "breaking");
  check("timeoutMs", baseline.timeoutMs, candidate.timeoutMs, "breaking");
  check("tokenBudget", baseline.tokenBudget, candidate.tokenBudget, "breaking");
  check("costBudgetUsd", baseline.costBudgetUsd, candidate.costBudgetUsd, "breaking");
  check("allowFallback", baseline.allowFallback, candidate.allowFallback, "breaking");
  check("toolConfig", baseline.toolConfig, candidate.toolConfig, "breaking");
  check("gatewayVersion", baseline.gatewayVersion, candidate.gatewayVersion, "breaking");
  check("commitSha", baseline.commitSha, candidate.commitSha, "info");
  check("repeat", baseline.repeat, candidate.repeat, "info");
  check("environment", baseline.environment, candidate.environment, "info");

  const hasBreaking = differences.some((d) => d.severity === "breaking");
  return { equivalent: !hasBreaking, differences };
}

export function filterTasksByOnlyArg(tasks: SweTaskSpec[], onlyArg: string | undefined): SweTaskSpec[] {
  if (!onlyArg) return tasks;
  const needles = onlyArg
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (needles.length === 0) return tasks;
  return tasks.filter((task) => {
    const id = task.id.toLowerCase();
    return needles.some((needle) => id === needle || id.startsWith(`${needle}-`));
  });
}
