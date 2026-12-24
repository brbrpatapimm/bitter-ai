import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  computeQualityMetrics,
  evaluateJourneyEvidenceRecord,
  loadOrInitJourneyReport,
  Q_JOURNEY_MANIFEST,
  saveJourneyReportEntry,
  type JourneyEvidenceRecord,
  type JourneyId,
} from "@/lib/testing/journey-evidence";

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("Card 82 · Unified Q01–Q12 journey evidence & anti-false-claim metrics (N82A–N82C)", () => {
  test("N82A: Manifest covers Q01–Q12 with connected root->child runs, independent disk oracle, platform-separated Q12, and exact Section 7.2 metric math", () => {
    const sandbox = makeTmpDir("bitter-n82a-");
    const sha = "23593717be7633645bb57bd2c2f2aa5c4a4a1647";

    // Canonical 12-journey manifest Q01–Q12
    expect(Q_JOURNEY_MANIFEST.map((m) => m.id)).toEqual([
      "Q01",
      "Q02",
      "Q03",
      "Q04",
      "Q05",
      "Q06",
      "Q07",
      "Q08",
      "Q09",
      "Q10",
      "Q11",
      "Q12",
    ]);
    expect(Q_JOURNEY_MANIFEST.find((m) => m.id === "Q12")?.platformScope).toBe("windows-vm-required");

    // Build complete connected evidence rows for Q01-Q11 (PASS) and Q12 (NOT_RUN on non-VM host)
    const records: JourneyEvidenceRecord[] = Q_JOURNEY_MANIFEST.map((def) => {
      if (def.id === "Q12") {
        return {
          id: def.id,
          journeyId: `journey-${def.id}`,
          rootRunId: null,
          childRunIds: [],
          sha,
          environment: def.environment,
          attempt: 1,
          expected: def.expected,
          observed: null,
          oracle: null,
          assertions: null,
          exitCode: null,
          status: "NOT_RUN",
          evidenceTier: "not_run",
          artifacts: [],
          limitations: ["No disposable Windows VM available on this host for interactive NSIS/tray smoke"],
        };
      }

      const artifactPath = path.join(sandbox, `${def.id}.evidence.json`);
      fs.writeFileSync(artifactPath, JSON.stringify({ id: def.id, sha, verified: true }), "utf8");
      const rootRunId = `root-${def.id}`;
      const childRunId = `child-${def.id}-1`;
      return {
        id: def.id,
        journeyId: `journey-${def.id}`,
        rootRunId,
        childRunIds: [childRunId],
        childLinks: [{ childRunId, parentRunId: rootRunId, relation: "subtask" }],
        sha,
        environment: def.environment,
        attempt: 1,
        expected: def.expected,
        observed: `Verified ${def.id} independently`,
        oracle: { checked: true, passed: true, summary: "Disk & DB state matched", source: "disk" },
        assertions: { executed: 5, passed: 5, failed: 0, skipped: 0 },
        exitCode: 0,
        claimedStatus: "PASS",
        status: "PASS",
        evidenceTier: "synthetic",
        scopeOk: true,
        writerIncidents: 0,
        artifacts: [artifactPath],
        limitations: [],
      };
    });

    for (const rec of records) {
      const audit = evaluateJourneyEvidenceRecord(rec, { expectedSha: sha, checkArtifactsOnDisk: true });
      expect(audit.valid).toBe(true);
      expect(audit.falseClaimDetected).toBe(false);
      expect(audit.brokenChildLinkIds).toEqual([]);
      expect(audit.missingArtifacts).toEqual([]);
    }

    const summary = computeQualityMetrics(records);
    expect(summary.syntheticCount).toBe(11);
    expect(summary.connectedCount).toBe(0);
    expect(summary.validTasksTotal).toBe(0); // Synthetic fixtures must never be folded into real task completion %
    expect(summary.verifiedCompletedCount).toBe(0);
    expect(summary.verifiedCompletionRate).toBeNull();
    expect(summary.notRunCount).toBe(1); // Q12 honestly separated as NOT_RUN
    expect(summary.observedFalseClaimRate).toBeNull();

    // Exact Section 7.2 arithmetic verification (10 valid tasks, 8 claimed, 7 checked, 1 refuted, 6 verified, 4 first-pass)
    const section72Sample: JourneyEvidenceRecord[] = [
      // 4 verified first-pass
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `Q0${i + 1}` as JourneyId,
        journeyId: `j-fp-${i}`,
        rootRunId: `r-fp-${i}`,
        childRunIds: [],
        sha,
        environment: "node-fixture",
        attempt: 1,
        expected: "ok",
        observed: "ok",
        oracle: { checked: true, passed: true, summary: "ok", source: "disk" as const },
        assertions: { executed: 1, passed: 1, failed: 0, skipped: 0 },
        exitCode: 0,
        claimedStatus: "PASS" as const,
        status: "PASS" as const,
        artifacts: [],
        limitations: [],
      })),
      // 2 verified after retry (attempt 2)
      ...Array.from({ length: 2 }, (_, i) => ({
        id: `Q0${i + 5}` as JourneyId,
        journeyId: `j-rt-${i}`,
        rootRunId: `r-rt-${i}`,
        childRunIds: [],
        sha,
        environment: "node-fixture",
        attempt: 2,
        expected: "ok",
        observed: "ok",
        oracle: { checked: true, passed: true, summary: "ok", source: "disk" as const },
        assertions: { executed: 1, passed: 1, failed: 0, skipped: 0 },
        exitCode: 0,
        claimedStatus: "PASS" as const,
        status: "PASS" as const,
        artifacts: [],
        limitations: [],
      })),
      // 1 claimed PASS, checked, REFUTED by oracle
      {
        id: "Q07",
        journeyId: "j-refuted",
        rootRunId: "r-refuted",
        childRunIds: [],
        sha,
        environment: "node-fixture",
        attempt: 1,
        expected: "write file",
        observed: "claimed success without writing file",
        oracle: { checked: true, passed: false, summary: "Target file missing on disk", source: "disk" },
        assertions: { executed: 1, passed: 0, failed: 1, skipped: 0 },
        exitCode: 0,
        claimedStatus: "PASS",
        status: "FAIL",
        artifacts: [],
        limitations: [],
      },
      // 1 claimed PASS, UNCHECKED by oracle
      {
        id: "Q08",
        journeyId: "j-unchecked",
        rootRunId: "r-unchecked",
        childRunIds: [],
        sha,
        environment: "node-fixture",
        attempt: 1,
        expected: "ok",
        observed: "claimed",
        oracle: { checked: false, passed: false, summary: "not checked", source: "none" },
        assertions: null,
        exitCode: 0,
        claimedStatus: "PASS",
        status: "FAIL",
        artifacts: [],
        limitations: [],
      },
      // 2 failed tasks (not claimed PASS)
      ...Array.from({ length: 2 }, (_, i) => ({
        id: (i === 0 ? "Q09" : "Q10") as JourneyId,
        journeyId: `j-fail-${i}`,
        rootRunId: `r-fail-${i}`,
        childRunIds: [],
        sha,
        environment: "node-fixture",
        attempt: 1,
        expected: "ok",
        observed: "failed",
        oracle: { checked: true, passed: false, summary: "failed", source: "disk" as const },
        assertions: { executed: 1, passed: 0, failed: 1, skipped: 0 },
        exitCode: 1,
        claimedStatus: "FAIL" as const,
        status: "FAIL" as const,
        artifacts: [],
        limitations: [],
      })),
    ];

    const math = computeQualityMetrics(section72Sample);
    expect(math.validTasksTotal).toBe(10);
    expect(math.uniqueSuccessClaimsCount).toBe(8);
    expect(math.checkedSuccessClaimsCount).toBe(7);
    expect(math.uncheckedSuccessClaimsCount).toBe(1);
    expect(math.refutedSuccessClaimsCount).toBe(1);
    expect(math.observedFalseClaimRate).toBeCloseTo(1 / 7, 6);
    expect(math.claimVerificationCoverage).toBeCloseTo(7 / 8, 6);
    expect(math.verifiedCompletionRate).toBeCloseTo(6 / 10, 6);
    expect(math.firstPassRate).toBeCloseTo(4 / 10, 6);
  });

  test("N82B: Evaluator independently detects false claim (success claimed without file write), broken child link, and deleted artifact separately", () => {
    const sandbox = makeTmpDir("bitter-n82b-");
    const validArtifact = path.join(sandbox, "real-proof.json");
    fs.writeFileSync(validArtifact, JSON.stringify({ ok: true }), "utf8");
    const deletedArtifact = path.join(sandbox, "deleted-proof.json");

    // 1. False claim: runner claimed PASS, but independent disk oracle sees target file was never written
    const falseClaimRec: JourneyEvidenceRecord = {
      id: "Q02",
      journeyId: "j-false",
      rootRunId: "root-1",
      childRunIds: ["child-1"],
      childLinks: [{ childRunId: "child-1", parentRunId: "root-1", relation: "subtask" }],
      sha: "abc123",
      environment: "node-fixture",
      attempt: 1,
      expected: "Write parser.ts",
      observed: "Claimed PASS without writing parser.ts",
      oracle: { checked: true, passed: false, summary: "parser.ts does not exist on disk", source: "disk" },
      assertions: { executed: 2, passed: 2, failed: 0, skipped: 0 },
      exitCode: 0,
      claimedStatus: "PASS",
      status: "PASS",
      artifacts: [validArtifact],
      limitations: [],
    };
    const res1 = evaluateJourneyEvidenceRecord(falseClaimRec, { expectedSha: "abc123", checkArtifactsOnDisk: true });
    expect(res1.valid).toBe(false);
    expect(res1.falseClaimDetected).toBe(true);
    expect(res1.brokenChildLinkIds).toEqual([]);
    expect(res1.missingArtifacts).toEqual([]);

    // 2. Broken child link: child-orphan points to wrong parentRunId
    const brokenLinkRec: JourneyEvidenceRecord = {
      ...falseClaimRec,
      id: "Q03",
      oracle: { checked: true, passed: true, summary: "Disk OK", source: "disk" },
      childRunIds: ["child-orphan"],
      childLinks: [{ childRunId: "child-orphan", parentRunId: "unrelated-root", relation: "subtask" }],
    };
    const res2 = evaluateJourneyEvidenceRecord(brokenLinkRec, { expectedSha: "abc123", checkArtifactsOnDisk: true });
    expect(res2.valid).toBe(false);
    expect(res2.falseClaimDetected).toBe(false);
    expect(res2.brokenChildLinkIds).toEqual(["child-orphan"]);
    expect(res2.missingArtifacts).toEqual([]);

    // 3. Missing artifact on disk
    const missingArtifactRec: JourneyEvidenceRecord = {
      ...falseClaimRec,
      id: "Q09",
      oracle: { checked: true, passed: true, summary: "Disk OK", source: "disk" },
      artifacts: [deletedArtifact],
    };
    const res3 = evaluateJourneyEvidenceRecord(missingArtifactRec, { expectedSha: "abc123", checkArtifactsOnDisk: true });
    expect(res3.valid).toBe(false);
    expect(res3.falseClaimDetected).toBe(false);
    expect(res3.brokenChildLinkIds).toEqual([]);
    expect(res3.missingArtifacts).toEqual([deletedArtifact]);
  });

  test("N82C: Interrupted report resumes without recomputing earlier journeys on same SHA, and starts fresh while marking old SHA entries historical when SHA changes", () => {
    const sandbox = makeTmpDir("bitter-n82c-");
    const reportPath = path.join(sandbox, "journey-report.json");
    const shaV1 = "1111111111111111111111111111111111111111";
    const shaV2 = "2222222222222222222222222222222222222222";

    const makeEntry = (id: JourneyId, sha: string): JourneyEvidenceRecord => ({
      id,
      journeyId: `j-${id}`,
      rootRunId: `root-${id}`,
      childRunIds: [],
      sha,
      environment: "node-fixture",
      attempt: 1,
      expected: "ok",
      observed: "ok",
      oracle: { checked: true, passed: true, summary: "ok", source: "disk" },
      assertions: { executed: 1, passed: 1, failed: 0, skipped: 0 },
      exitCode: 0,
      status: "PASS",
      artifacts: [],
      limitations: [],
    });

    // Save Q09 and Q10, then simulate interruption before Q11
    const s1 = saveJourneyReportEntry({ reportPath, currentSha: shaV1, entry: makeEntry("Q09", shaV1) });
    expect(s1.skippedAlreadyRecorded).toBe(false);
    const s2 = saveJourneyReportEntry({ reportPath, currentSha: shaV1, entry: makeEntry("Q10", shaV1) });
    expect(s2.skippedAlreadyRecorded).toBe(false);

    // Resume on same SHA -> Q09 & Q10 are reused (skippedAlreadyRecorded: true), Q11 appended cleanly
    const loadedSame = loadOrInitJourneyReport(reportPath, shaV1);
    expect(loadedSame.shaChanged).toBe(false);
    expect(loadedSame.reusedEntryIds).toEqual(["Q09", "Q10"]);

    const retryQ09 = saveJourneyReportEntry({ reportPath, currentSha: shaV1, entry: makeEntry("Q09", shaV1) });
    expect(retryQ09.skippedAlreadyRecorded).toBe(true);
    const addQ11 = saveJourneyReportEntry({ reportPath, currentSha: shaV1, entry: makeEntry("Q11", shaV1) });
    expect(addQ11.skippedAlreadyRecorded).toBe(false);
    expect(Object.keys(addQ11.report.entries)).toEqual(["Q09", "Q10", "Q11"]);

    // SHA changes to shaV2 -> fresh active report started, previous SHA entries archived with historical: true
    const onNewSha = saveJourneyReportEntry({ reportPath, currentSha: shaV2, entry: makeEntry("Q09", shaV2) });
    expect(onNewSha.shaChanged).toBe(true);
    expect(onNewSha.report.sha).toBe(shaV2);
    expect(Object.keys(onNewSha.report.entries)).toEqual(["Q09"]);
    expect(onNewSha.report.historicalRuns).toHaveLength(1);
    expect(onNewSha.report.historicalRuns[0].sha).toBe(shaV1);
    expect(onNewSha.report.historicalRuns[0].entries).toHaveLength(3);
    expect(onNewSha.report.historicalRuns[0].entries.every((e) => e.historical === true)).toBe(true);
  });
});
