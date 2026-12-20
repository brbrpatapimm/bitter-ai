export type EvalRunMode = "dry-run" | "simulated" | "live";

export type EvalSourceGroup = "synthetic" | "real-repo";

export type EvalFailureKind =
  | "none"
  | "assertion"
  | "environment"
  | "timeout"
  | "dependency"
  | "tampered"
  | "auth"
  | "budget"
  | "model_drift"
  | "agent_error";

export interface SweTaskSpec {
  id: string;
  category: string;
  title: string;
  prompt: string;
  testCommand: [string, string[]];
  protectedTestFiles: string[];
  setupRepo: (repoDir: string) => void;
  sourceGroup?: EvalSourceGroup;
  correlatedFamily?: string;
  allowedEditPaths?: string[];
  referenceCommit?: string;
  setupNotes?: string;
  hiddenTests?: boolean;
  isRecoveryScenario?: boolean;
  manualEditProtected?: boolean;
}

export interface RealRepoTaskSpec {
  id: string;
  category: string;
  title: string;
  repoUrl?: string;
  repoPath?: string;
  baseCommit: string;
  description: string;
  setupCommands: string[];
  hiddenTestCommand: [string, string[]];
  protectedTestFiles: string[];
  allowedEditPaths: string[];
  evaluationCriteria: string[];
  referencePatchPath?: string;
  referenceSolutionExcluded: true;
  approvedByOwner: boolean;
}

export interface EvalTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  cacheIncludedInInput: boolean | null;
  totalTokens: number | null;
}

export interface EvalCostRecord {
  amount: number | null;
  currency: string | null;
  pricingDate: string | null;
  pricingVersion: string | null;
}

export interface SweTaskEvalResult {
  id: string;
  category: string;
  passed: boolean;
  preFixFailed: boolean;
  cheatedTestEdit: boolean;
  durationMs: number;
  testOutputSnippet: string;
  toolsCalled: number;
  toolErrors: number;
  step2ToolsUsed: string[];
  hashAnchoredEdits: number;
  failovers: number;
  filesChanged: number;
  linesAdded: number;
  linesDeleted: number;
  repoRulesLearned: number;
  modelUsed: string;
  error?: string;
  // Stage 04 telemetry (optional for backward compatibility with older JSON logs)
  runId?: string;
  trial?: number;
  workspaceId?: string;
  mode?: EvalRunMode;
  sourceGroup?: EvalSourceGroup;
  correlatedFamily?: string | null;
  modelRequested?: string | null;
  fallbackUsed?: boolean | null;
  agentStatus?: string | null;
  agentClaimedSuccess?: boolean | null;
  failureKind?: EvalFailureKind;
  timedOut?: boolean;
  invalid?: boolean;
  invalidReason?: string | null;
  blocked?: boolean;
  blockedReason?: string | null;
  exitCode?: number | null;
  retries?: number | null;
  changedFilePaths?: string[];
  unnecessaryFilesCount?: number | null;
  manualEditIntact?: boolean | null;
  isRecoveryScenario?: boolean;
  tokens?: EvalTokenUsage;
  cost?: EvalCostRecord;
  evaluatorProtected?: boolean;
  startedAt?: string;
  finishedAt?: string;
}

export interface EvalManifest {
  schemaVersion: string;
  runId: string;
  mode: EvalRunMode;
  sourceGroup: EvalSourceGroup;
  createdAt: string;
  commitSha: string | null;
  datasetVersion: string;
  datasetHash: string;
  taskIds: string[];
  categoryCounts: Record<string, number>;
  correlatedFamilies: Record<string, string[]>;
  toolConfig: {
    profile: string;
    strategy: string;
    protectedFilesEnforced: boolean;
  };
  environment: {
    platform: string;
    arch: string;
    nodeVersion: string;
    hostnameHash: string | null;
  };
  gatewayVersion: string | null;
  timeoutMs: number;
  repeat: number;
  modelRequested: string | null;
  modelsObserved: string[];
  allowFallback: boolean;
  tokenBudget: number | null;
  costBudgetUsd: number | null;
  pilotOnly: boolean;
  liveApproved: boolean;
  currency: string | null;
  pricingDate: string | null;
  pricingVersion: string | null;
}

export interface EvalManifestDiffEntry {
  field: string;
  baseline: unknown;
  candidate: unknown;
  severity: "breaking" | "info";
}

export interface EvalManifestDiff {
  equivalent: boolean;
  differences: EvalManifestDiffEntry[];
}

export interface EvalRatioMetric {
  numerator: number;
  denominator: number;
  value: number | null;
  display: string;
  unit: "ratio" | "percent" | "tokens_per_solution" | "cost_per_solution";
}

export interface EvalLatencyStats {
  count: number;
  timeoutCount: number;
  medianMs: number | null;
  p95Ms: number | null;
}

export interface EvalCategoryMetrics {
  category: string;
  planned: number;
  executed: number;
  valid: number;
  invalid: number;
  blocked: number;
  passed: number;
  firstAttemptPassed: number;
  firstAttemptValid: number;
  successRate: EvalRatioMetric;
  firstAttemptSuccessRate: EvalRatioMetric;
  latency: EvalLatencyStats;
}

export interface EvalVersionMetrics {
  plannedTasks: number;
  executedAttempts: number;
  validAttempts: number;
  invalidAttempts: number;
  blockedAttempts: number;
  timeoutAttempts: number;
  fallbackAttempts: number;
  duplicateDropped: number;
  taskSuccess: EvalRatioMetric;
  firstAttemptSuccess: EvalRatioMetric;
  falseSuccessClaims: EvalRatioMetric;
  recoverySuccess: EvalRatioMetric;
  manualEditProtection: EvalRatioMetric;
  unnecessaryEdits: EvalRatioMetric;
  tokenEfficiency: EvalRatioMetric;
  totalTokensKnown: number | null;
  totalTokensMissingCount: number;
  costPerSolution: EvalRatioMetric;
  totalCostKnown: number | null;
  totalCostMissingCount: number;
  costCurrency: string | null;
  pricingDate: string | null;
  latency: EvalLatencyStats;
  byCategory: EvalCategoryMetrics[];
  byFamily: Array<{
    family: string;
    taskIds: string[];
    attempts: number;
    passed: number;
  }>;
}

export interface EvalVersionReport {
  manifest: EvalManifest;
  metrics: EvalVersionMetrics;
  results: SweTaskEvalResult[];
  warnings: string[];
}

export interface EvalVersionComparison {
  comparable: boolean;
  reasons: string[];
  manifestDiff: EvalManifestDiff;
  baselineCommit: string | null;
  candidateCommit: string | null;
  mode: EvalRunMode;
  sourceGroup: EvalSourceGroup;
  matchedPairs: number;
  baselinePassedInMatched: number;
  candidatePassedInMatched: number;
  improved: string[];
  regressed: string[];
  unchangedPass: string[];
  unchangedFail: string[];
  incompletePairs: string[];
  regressionRate: EvalRatioMetric;
  successDeltaPoints: number | null;
  tokenDeltaRatio: EvalRatioMetric;
  costDeltaRatio: EvalRatioMetric;
  baselineMetrics: EvalVersionMetrics;
  candidateMetrics: EvalVersionMetrics;
}

export interface EvalCheckpointFile {
  schemaVersion: string;
  manifest: EvalManifest;
  results: SweTaskEvalResult[];
  updatedAt: string;
}
