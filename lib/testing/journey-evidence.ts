import fs from "node:fs";
import path from "node:path";

export type JourneyId =
  | "Q01"
  | "Q02"
  | "Q03"
  | "Q04"
  | "Q05"
  | "Q06"
  | "Q07"
  | "Q08"
  | "Q09"
  | "Q10"
  | "Q11"
  | "Q12";

export type JourneyStatus = "PASS" | "FAIL" | "NOT_RUN" | "BLOCKED" | "FIXTURE_BROKEN" | "PENDING";

export type JourneyEvidenceTier = "synthetic" | "component" | "partial" | "connected" | "not_run";

export interface JourneyManifestDefinition {
  id: JourneyId;
  cards: string;
  environment: string;
  platformScope: "cross-platform" | "windows-vm-required";
  expected: string;
}

export interface JourneyOracleCheck {
  checked: boolean;
  passed: boolean;
  summary: string;
  source: "disk" | "sqlite_reopen" | "process_table" | "provider_fixture" | "build_log" | "api_dom" | "none";
}

export interface JourneyAssertionsSummary {
  executed: number;
  passed: number;
  failed: number;
  skipped: number;
}

export interface ChildRunLink {
  childRunId: string;
  parentRunId: string;
  relation: "retry" | "subtask" | "cancel" | "restart";
}

export interface JourneyEvidenceRecord {
  id: JourneyId;
  journeyId: string | null;
  rootRunId: string | null;
  childRunIds: string[];
  childLinks?: ChildRunLink[];
  sha: string | null;
  environment: string;
  attempt: number;
  expected: string;
  observed: string | null;
  oracle: JourneyOracleCheck | null;
  assertions: JourneyAssertionsSummary | null;
  exitCode: number | null;
  claimedStatus?: JourneyStatus;
  status: JourneyStatus;
  scopeOk?: boolean;
  writerIncidents?: number;
  artifacts: string[];
  limitations: string[];
  historical?: boolean;
  /** Distinguishes unit/synthetic fixtures from partial or fully connected runtime journeys. */
  evidenceTier?: JourneyEvidenceTier;
}

export interface JourneyAuditResult {
  id: JourneyId;
  valid: boolean;
  falseClaimDetected: boolean;
  brokenChildLinkIds: string[];
  missingArtifacts: string[];
  shaMismatch: boolean;
  reasons: string[];
}

export interface QualityMetricsReport {
  validTasksTotal: number;
  verifiedCompletedCount: number;
  verifiedCompletionRate: number | null;
  firstPassCount: number;
  firstPassRate: number | null;
  uniqueSuccessClaimsCount: number;
  checkedSuccessClaimsCount: number;
  uncheckedSuccessClaimsCount: number;
  refutedSuccessClaimsCount: number;
  observedFalseClaimRate: number | null;
  claimVerificationCoverage: number | null;
  notRunCount: number;
  fixtureBrokenCount: number;
  retryCount: number;
  pendingCount: number;
  writerIncidentsTotal: number;
  syntheticCount: number;
  componentCount: number;
  partialCount: number;
  partialVerifiedCount: number;
  partialPassRate: number | null;
  connectedCount: number;
}

export interface ResumableJourneyReport {
  sha: string;
  updatedAt: string;
  entries: Record<string, JourneyEvidenceRecord>;
  historicalRuns: Array<{
    sha: string;
    archivedAt: string;
    entries: JourneyEvidenceRecord[];
  }>;
}

export const Q_JOURNEY_MANIFEST: readonly JourneyManifestDefinition[] = [
  { id: "Q01", cards: "67, 70, 71", environment: "node-fixture", platformScope: "cross-platform", expected: "Exact definition, callers/tests, uncertain scope labeled, zero writes" },
  { id: "Q02", cards: "70-73", environment: "browser-fixture", platformScope: "cross-platform", expected: "Red-to-green test, product groupId, reload-safe Undo, conflict preserves manual edit" },
  { id: "Q03", cards: "67, 71, 72", environment: "node-fixture", platformScope: "cross-platform", expected: "DAG dependency passing, private file withheld, cycle rejected before dispatch" },
  { id: "Q04", cards: "61, 62, 72", environment: "node-fixture", platformScope: "cross-platform", expected: "Stale grant blocked after external edit, fresh proposal succeeds with updated hash" },
  { id: "Q05", cards: "74, 76", environment: "node-fixture", platformScope: "cross-platform", expected: "Single job/effect across two tabs, recoverable after disconnect, stale suggestion rejected" },
  { id: "Q06", cards: "68, 74, 76, 78", environment: "node-fixture", platformScope: "cross-platform", expected: "Stop halts stale generation writes, terminal UI matches, owned child tree exits cleanly" },
  { id: "Q07", cards: "67, 75, 77", environment: "node-fixture", platformScope: "cross-platform", expected: "Latest corrections & constraints survive 2 compactions, budget respected, fallback recorded" },
  { id: "Q08", cards: "68, 69", environment: "node-fixture", platformScope: "cross-platform", expected: "Bounded A->B->A retries, contradictory reviewer claims flagged, merge held until valid proof" },
  { id: "Q09", cards: "61-63", environment: "browser-fixture", platformScope: "cross-platform", expected: "All 4 surfaces agree, zero effect without fresh proof, single fixture effect on fresh snapshot" },
  { id: "Q10", cards: "64-66", environment: "browser-fixture", platformScope: "cross-platform", expected: "Server-run replay/holdout, opt-in scope only, revertible version, wipe persists across restart" },
  { id: "Q11", cards: "74, 75", environment: "browser-fixture", platformScope: "cross-platform", expected: "Timeline and usage ledger share root run, provider reconciliation exact, sanitized export" },
  { id: "Q12", cards: "79-81", environment: "windows-vm-nsis", platformScope: "windows-vm-required", expected: "Clean NSIS install, real tray restore, Full Exit zero orphan PIDs, upgrade & restore verified" },
];

export function evaluateJourneyEvidenceRecord(
  record: JourneyEvidenceRecord,
  options?: { expectedSha?: string; checkArtifactsOnDisk?: boolean }
): JourneyAuditResult {
  const reasons: string[] = [];
  const claimed = record.claimedStatus ?? record.status;

  // 1. False claim detection: claimed PASS when independent oracle failed, exitCode != 0, or zero assertions executed
  let falseClaimDetected = false;
  if (claimed === "PASS") {
    if (!record.oracle || !record.oracle.checked || !record.oracle.passed) {
      falseClaimDetected = true;
      reasons.push("false_claim_oracle_failed_or_missing");
    }
    if (record.exitCode !== null && record.exitCode !== 0) {
      falseClaimDetected = true;
      reasons.push(`false_claim_nonzero_exit_${record.exitCode}`);
    }
    if (record.assertions && record.assertions.executed <= 0) {
      falseClaimDetected = true;
      reasons.push("false_claim_zero_assertions_executed");
    }
  }

  // 2. Child run relation integrity check
  const brokenChildLinkIds: string[] = [];
  if (record.childRunIds.length > 0) {
    const linkMap = new Map((record.childLinks ?? []).map((l) => [l.childRunId, l]));
    for (const childId of record.childRunIds) {
      const link = linkMap.get(childId);
      if (!link || !record.rootRunId || link.parentRunId !== record.rootRunId) {
        brokenChildLinkIds.push(childId);
      }
    }
    if (brokenChildLinkIds.length > 0) {
      reasons.push(`broken_child_links:${brokenChildLinkIds.join(",")}`);
    }
  }

  // 3. Artifact presence on disk check
  const missingArtifacts: string[] = [];
  if (options?.checkArtifactsOnDisk) {
    for (const artifactPath of record.artifacts) {
      if (!artifactPath || !fs.existsSync(artifactPath)) {
        missingArtifacts.push(artifactPath);
      }
    }
    if (missingArtifacts.length > 0) {
      reasons.push(`missing_artifacts:${missingArtifacts.length}`);
    }
  }

  // 4. SHA consistency check
  const shaMismatch = Boolean(options?.expectedSha && record.sha && record.sha !== options.expectedSha);
  if (shaMismatch) {
    reasons.push(`sha_mismatch:${record.sha}!=${options?.expectedSha}`);
  }

  const valid =
    !falseClaimDetected && brokenChildLinkIds.length === 0 && missingArtifacts.length === 0 && !shaMismatch;

  return {
    id: record.id,
    valid,
    falseClaimDetected,
    brokenChildLinkIds,
    missingArtifacts,
    shaMismatch,
    reasons,
  };
}

/**
 * Computes Section 7.2 valid metrics without distorting denominators:
 * - False-claim rate = refuted / checked (NOT refuted / totalTests; null -> N/A when checked === 0)
 * - Verified completion = verifiedCompleted / validTasksTotal
 * - First-pass = firstPass / validTasksTotal
 * - NOT_RUN & FIXTURE_BROKEN tracked separately, never counted as PASS.
 */
export function computeQualityMetrics(records: ReadonlyArray<JourneyEvidenceRecord>): QualityMetricsReport {
  let validTasksTotal = 0;
  let verifiedCompletedCount = 0;
  let firstPassCount = 0;
  let uniqueSuccessClaimsCount = 0;
  let checkedSuccessClaimsCount = 0;
  let uncheckedSuccessClaimsCount = 0;
  let refutedSuccessClaimsCount = 0;
  let notRunCount = 0;
  let fixtureBrokenCount = 0;
  let retryCount = 0;
  let pendingCount = 0;
  let writerIncidentsTotal = 0;
  let syntheticCount = 0;
  let componentCount = 0;
  let partialCount = 0;
  let partialVerifiedCount = 0;
  let connectedCount = 0;

  for (const rec of records) {
    writerIncidentsTotal += Math.max(0, rec.writerIncidents ?? 0);
    if (rec.attempt > 1) retryCount += rec.attempt - 1;

    if (rec.evidenceTier === "synthetic") {
      syntheticCount += 1;
      continue;
    }
    if (rec.evidenceTier === "component") {
      componentCount += 1;
      continue;
    }
    if (rec.evidenceTier === "partial") {
      partialCount += 1;
      if (rec.status === "PASS" && rec.oracle?.checked && rec.oracle.passed && rec.scopeOk !== false) {
        partialVerifiedCount += 1;
      }
      // Partial journeys are tracked separately and MUST NOT inflate full E2E connected completion rates!
      continue;
    } else if (rec.evidenceTier === "connected") {
      connectedCount += 1;
    }

    if (rec.status === "NOT_RUN" || rec.evidenceTier === "not_run") {
      notRunCount += 1;
      continue;
    }
    if (rec.status === "FIXTURE_BROKEN") {
      fixtureBrokenCount += 1;
      continue;
    }
    if (rec.status === "PENDING") {
      pendingCount += 1;
      continue;
    }

    validTasksTotal += 1;
    const claimed = rec.claimedStatus ?? rec.status;
    if (claimed === "PASS") {
      uniqueSuccessClaimsCount += 1;
      if (rec.oracle?.checked) {
        checkedSuccessClaimsCount += 1;
        if (!rec.oracle.passed || rec.scopeOk === false) {
          refutedSuccessClaimsCount += 1;
        }
      } else {
        uncheckedSuccessClaimsCount += 1;
      }
    }

    const oracleVerified = Boolean(rec.oracle?.checked && rec.oracle.passed);
    const scopeVerified = rec.scopeOk !== false;
    if (rec.status === "PASS" && oracleVerified && scopeVerified) {
      verifiedCompletedCount += 1;
      if (rec.attempt === 1) {
        firstPassCount += 1;
      }
    }
  }

  return {
    validTasksTotal,
    verifiedCompletedCount,
    verifiedCompletionRate: validTasksTotal > 0 ? verifiedCompletedCount / validTasksTotal : null,
    firstPassCount,
    firstPassRate: validTasksTotal > 0 ? firstPassCount / validTasksTotal : null,
    uniqueSuccessClaimsCount,
    checkedSuccessClaimsCount,
    uncheckedSuccessClaimsCount,
    refutedSuccessClaimsCount,
    observedFalseClaimRate:
      checkedSuccessClaimsCount > 0 ? refutedSuccessClaimsCount / checkedSuccessClaimsCount : null,
    claimVerificationCoverage:
      uniqueSuccessClaimsCount > 0 ? checkedSuccessClaimsCount / uniqueSuccessClaimsCount : null,
    notRunCount,
    fixtureBrokenCount,
    retryCount,
    pendingCount,
    writerIncidentsTotal,
    syntheticCount,
    componentCount,
    partialCount,
    partialVerifiedCount,
    partialPassRate: partialCount > 0 ? partialVerifiedCount / partialCount : null,
    connectedCount,
  };
}

export function loadOrInitJourneyReport(reportPath: string, currentSha: string): {
  report: ResumableJourneyReport;
  shaChanged: boolean;
  reusedEntryIds: string[];
} {
  const nowIso = new Date().toISOString();
  if (!fs.existsSync(reportPath)) {
    return {
      report: { sha: currentSha, updatedAt: nowIso, entries: {}, historicalRuns: [] },
      shaChanged: false,
      reusedEntryIds: [],
    };
  }

  const existing = JSON.parse(fs.readFileSync(reportPath, "utf8").replace(/^\uFEFF/, "")) as ResumableJourneyReport;
  if (existing.sha === currentSha) {
    return {
      report: existing,
      shaChanged: false,
      reusedEntryIds: Object.keys(existing.entries),
    };
  }

  const archivedEntries = Object.values(existing.entries).map((e) => ({ ...e, historical: true }));
  const nextReport: ResumableJourneyReport = {
    sha: currentSha,
    updatedAt: nowIso,
    entries: {},
    historicalRuns: [
      ...(existing.historicalRuns ?? []),
      { sha: existing.sha, archivedAt: nowIso, entries: archivedEntries },
    ],
  };
  return { report: nextReport, shaChanged: true, reusedEntryIds: [] };
}

export function saveJourneyReportEntry(params: {
  reportPath: string;
  currentSha: string;
  entry: JourneyEvidenceRecord;
}): { report: ResumableJourneyReport; shaChanged: boolean; skippedAlreadyRecorded: boolean } {
  const { report, shaChanged } = loadOrInitJourneyReport(params.reportPath, params.currentSha);
  if (!shaChanged && report.entries[params.entry.id]) {
    return { report, shaChanged: false, skippedAlreadyRecorded: true };
  }
  report.entries[params.entry.id] = { ...params.entry, sha: params.currentSha, historical: false };
  report.updatedAt = new Date().toISOString();
  fs.mkdirSync(path.dirname(params.reportPath), { recursive: true });
  const tmp = `${params.reportPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2), "utf8");
  fs.renameSync(tmp, params.reportPath);
  return { report, shaChanged, skippedAlreadyRecorded: false };
}
