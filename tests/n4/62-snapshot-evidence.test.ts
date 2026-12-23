import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { closeEngineeringDb } from "@/lib/engineering/db";
import {
  appendVerificationEvidenceRecord,
  CURRENT_EVIDENCE_POLICY_VERSION,
  loadVerificationEvidenceForRun,
} from "@/lib/engineering/verification-evidence-store";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { recordTeamArtifact, upsertTeamBoardItem } from "@/lib/workforce/team-board";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import {
  computePatchFingerprint,
  isVersionedPatchFingerprint,
} from "@/lib/workflow/review-loop-guard";
import { evaluateWorkflowMergeDecision } from "@/lib/workflow/verification-decision";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("Card 62 · Full untruncated patch identity & restart-resilient evidence store (N62A–N62C)", () => {
  let tmpRoot: string;
  let dbDir: string;
  let repoDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n4-62-"));
    dbDir = path.join(tmpRoot, "profile");
    repoDir = path.join(tmpRoot, "repo");
    fs.mkdirSync(repoDir, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);

    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Fixture User"]);
    git(repoDir, ["config", "user.email", "fixture@bitter.local"]);
    git(repoDir, ["config", "core.autocrlf", "false"]);
    fs.writeFileSync(path.join(repoDir, "keep.txt"), "base\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "rename-me.txt"), "rename body\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "delete-me.txt"), "bye\n", "utf8");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "baseline"]);
  });

  afterEach(() => {
    closeEngineeringDb(dbDir);
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("N62A: Staged, authorized untracked, rename, delete, and binary changes yield stable v2 manifest and survive DB reopen", async () => {
    // Staged edit + authorized untracked + rename + delete + binary file
    fs.writeFileSync(path.join(repoDir, "keep.txt"), "staged edit\n", "utf8");
    git(repoDir, ["add", "keep.txt"]);
    fs.writeFileSync(path.join(repoDir, "new-untracked.ts"), "export const x = 1;\n", "utf8");
    git(repoDir, ["mv", "rename-me.txt", "renamed.txt"]);
    git(repoDir, ["rm", "delete-me.txt"]);
    fs.writeFileSync(path.join(repoDir, "asset.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

    const snap1 = await inspectWorktreeDiff(repoDir, repoDir);
    const snap2 = await inspectWorktreeDiff(repoDir, repoDir);

    expect(snap1.manifestComplete).toBe(true);
    expect(isVersionedPatchFingerprint(snap1.patchFingerprint)).toBe(true);
    expect(snap1.patchFingerprint).toBe(snap2.patchFingerprint);

    const byPath = new Map((snap1.patchManifest ?? []).map((e) => [e.path, e]));
    expect(byPath.get("keep.txt")?.staged).toBe(true);
    expect(byPath.get("keep.txt")?.stagedSha256).toBeTruthy();
    expect(byPath.get("new-untracked.ts")?.operation).toBe("untracked");
    expect(byPath.get("renamed.txt")?.operation).toBe("renamed");
    expect(byPath.get("renamed.txt")?.renameFrom).toBe("rename-me.txt");
    expect(byPath.get("delete-me.txt")?.operation).toBe("deleted");
    expect(byPath.get("delete-me.txt")?.bytesSha256).toBeNull();
    expect(byPath.get("asset.bin")?.isBinary).toBe(true);
    expect(byPath.get("asset.bin")?.bytesSha256).toMatch(/^[0-9a-f]{64}$/);

    // Persist evidence, close DB, reopen DB -> decision remains verified identically
    for (const kind of ["unit", "negative_control"] as const) {
      const saved = appendVerificationEvidenceRecord({
        ownerId: "u1",
        workspaceId: "ws1",
        runId: "run-62a",
        attempt: 1,
        evidence: {
          evidenceId: `ev-62a-${kind}`,
          runner: "vitest",
          kind,
          status: "passed",
          exitCode: 0,
          assertionsExecuted: 2,
          assertionsSkipped: 0,
          consoleErrors: 0,
          patchFingerprint: snap1.patchFingerprint!,
          generation: 1,
          runId: "run-62a",
          artifactIds: [],
          finishedAt: "2026-12-23T00:00:00.000Z",
        },
        baseDataDir: dbDir,
      });
      expect(saved.ok).toBe(true);
    }

    closeEngineeringDb(dbDir);
    const reopened = loadVerificationEvidenceForRun({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62a",
      activePatchFingerprint: snap2.patchFingerprint!,
      activeGeneration: 1,
      requiredKinds: ["unit", "negative_control"],
      baseDataDir: dbDir,
    });
    expect(reopened.fresh).toHaveLength(2);
    expect(reopened.missingRequiredKinds).toEqual([]);

    const decision = evaluateWorkflowMergeDecision({
      runId: "run-62a",
      changedFiles: snap2.fullChangedFiles!,
      currentPatchFingerprint: snap2.patchFingerprint!,
      currentGeneration: 1,
      evidence: reopened.fresh,
      reviewSucceeded: true,
      hasBlockingFindings: false,
      reviewedPatchFingerprint: snap2.patchFingerprint!,
      verifiedPatchFingerprint: snap2.patchFingerprint!,
    });
    expect(decision.allowMerge).toBe(true);
  });

  test("N62B: Mutating file #61 or byte past char 22,000 invalidates evidence even when preview is identical; missing artifact, policy change, and partial manifest fail closed", async () => {
    // 1. 61 files: file #61 is outside the 60-file UI preview list
    for (let i = 1; i <= 61; i++) {
      const name = `f_${String(i).padStart(2, "0")}.ts`;
      fs.writeFileSync(path.join(repoDir, name), `export const n = ${i};\n`, "utf8");
    }
    const snap61a = await inspectWorktreeDiff(repoDir, repoDir);
    expect(snap61a.changedFiles).toHaveLength(60); // UI preview stays bounded
    expect(snap61a.fullChangedFiles!.length).toBeGreaterThanOrEqual(61);

    // Mutate ONLY file #61 -> UI changedFiles list is identical, but v2 patchFingerprint MUST change!
    fs.writeFileSync(path.join(repoDir, "f_61.ts"), "export const n = 999;\n", "utf8");
    const snap61b = await inspectWorktreeDiff(repoDir, repoDir);
    expect(snap61b.changedFiles).toEqual(snap61a.changedFiles);
    expect(snap61b.patchFingerprint).not.toBe(snap61a.patchFingerprint);

    // 2. Long diff (>25,000 chars): mutate byte in a second file past 22,000-char diffPreview cap
    //    so diffPreview (including git index headers) is byte-for-byte identical!
    const bigPath = path.join(repoDir, "a_big.ts");
    const tailPath = path.join(repoDir, "z_tail.ts");
    const head = `export const head = "${"A".repeat(23_000)}";\n`;
    fs.writeFileSync(bigPath, head, "utf8");
    fs.writeFileSync(tailPath, "export const tail = 1;\n", "utf8");
    git(repoDir, ["add", "a_big.ts", "z_tail.ts"]);
    git(repoDir, ["commit", "-m", "add big and tail"]);

    fs.writeFileSync(bigPath, `export const head = "${"B".repeat(23_000)}";\n`, "utf8");
    fs.writeFileSync(tailPath, "export const tail = 2;\n", "utf8");
    const longSnapA = await inspectWorktreeDiff(repoDir, repoDir);
    fs.writeFileSync(tailPath, "export const tail = 3;\n", "utf8");
    const longSnapB = await inspectWorktreeDiff(repoDir, repoDir);
    expect(longSnapA.diffPreview).toBe(longSnapB.diffPreview);
    expect(longSnapA.patchFingerprint).not.toBe(longSnapB.patchFingerprint);

    // 3. Missing artifact on disk & policy version change both fail closed
    const artPath = path.join(repoDir, "evidence.log");
    fs.writeFileSync(artPath, "ok\n", "utf8");
    upsertTeamBoardItem({
      taskId: "t-62b",
      ownerId: "u1",
      workspaceRoot: repoDir,
      title: "artifact test",
      assigneeAgentId: "lead",
      baseDataDir: dbDir,
    });
    const art = recordTeamArtifact({
      taskId: "t-62b",
      ownerId: "u1",
      workspaceRoot: repoDir,
      revision: 1,
      kind: "report",
      locatorPath: artPath,
      preview: "ok",
      baseDataDir: dbDir,
    });
    appendVerificationEvidenceRecord({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62b",
      policyVersion: CURRENT_EVIDENCE_POLICY_VERSION,
      evidence: {
        evidenceId: "ev-art-1",
        runner: "vitest",
        kind: "unit",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 2,
        assertionsSkipped: 0,
        consoleErrors: 0,
        patchFingerprint: longSnapB.patchFingerprint!,
        generation: 1,
        runId: "run-62b",
        artifactIds: [art.artifactId],
        finishedAt: "2026-12-23T00:00:00.000Z",
      },
      baseDataDir: dbDir,
    });
    // Policy version changed -> old evidence becomes stale
    const policyMismatch = loadVerificationEvidenceForRun({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62b",
      activePatchFingerprint: longSnapB.patchFingerprint!,
      activeGeneration: 1,
      expectedPolicyVersion: "v3-strict",
      baseDataDir: dbDir,
    });
    expect(policyMismatch.fresh).toHaveLength(0);
    expect(policyMismatch.stale).toHaveLength(1);

    // Delete artifact from disk -> artifactErrors reported and evidence moved out of fresh
    fs.rmSync(artPath, { force: true });
    const missingArt = loadVerificationEvidenceForRun({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62b",
      activePatchFingerprint: longSnapB.patchFingerprint!,
      activeGeneration: 1,
      artifactScope: { ownerId: "u1", workspaceRoot: repoDir, baseDataDir: dbDir },
      baseDataDir: dbDir,
    });
    expect(missingArt.fresh).toHaveLength(0);
    expect(missingArt.artifactErrors.length).toBeGreaterThan(0);

    // Partial manifest produces untrusted sentinel fingerprint
    expect(
      computePatchFingerprint({
        changedFiles: ["a.ts"],
        diffPreview: "+x",
        manifestComplete: false,
      })
    ).toBe("incomplete:untrusted");
  });

  test("N62C: Crash after saving 1 evidence kind resumes only missing kinds, blocks older-generation late events, and marks legacy v1 format stale", () => {
    const fp = "v2:1234567890abcdef12345678";

    // Save 1 of 2 required backend checks, then simulate crash (close DB)
    const first = appendVerificationEvidenceRecord({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62c",
      evidence: {
        evidenceId: "ev-62c-unit",
        runner: "vitest",
        kind: "unit",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 3,
        assertionsSkipped: 0,
        consoleErrors: 0,
        patchFingerprint: fp,
        generation: 2,
        runId: "run-62c",
        artifactIds: [],
        finishedAt: "2026-12-23T00:00:00.000Z",
      },
      baseDataDir: dbDir,
    });
    expect(first.ok).toBe(true);

    // Older-generation late event (gen 1 < active gen 2) is rejected!
    const lateOldGen = appendVerificationEvidenceRecord({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62c",
      evidence: {
        evidenceId: "ev-62c-old",
        runner: "vitest",
        kind: "negative_control",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 1,
        assertionsSkipped: 0,
        consoleErrors: 0,
        patchFingerprint: fp,
        generation: 1,
        runId: "run-62c",
        artifactIds: [],
        finishedAt: "2026-12-23T00:00:01.000Z",
      },
      baseDataDir: dbDir,
    });
    expect(lateOldGen.ok).toBe(false);

    // Legacy v1 format evidence is stored as stale and NEVER auto-verified
    appendVerificationEvidenceRecord({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62c-legacy",
      fingerprintVersion: 1,
      evidence: {
        evidenceId: "ev-legacy-v1",
        runner: "vitest",
        kind: "unit",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 2,
        assertionsSkipped: 0,
        consoleErrors: 0,
        patchFingerprint: "legacy24charhash00000000",
        generation: 1,
        runId: "run-62c-legacy",
        artifactIds: [],
        finishedAt: "2026-12-23T00:00:00.000Z",
      },
      baseDataDir: dbDir,
    });

    // Simulate process restart
    closeEngineeringDb(dbDir);

    const resumed = loadVerificationEvidenceForRun({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62c",
      activePatchFingerprint: fp,
      activeGeneration: 2,
      requiredKinds: ["unit", "negative_control"],
      baseDataDir: dbDir,
    });
    expect(resumed.fresh.map((r) => r.kind)).toEqual(["unit"]);
    expect(resumed.missingRequiredKinds).toEqual(["negative_control"]);

    const legacyLoaded = loadVerificationEvidenceForRun({
      ownerId: "u1",
      workspaceId: "ws1",
      runId: "run-62c-legacy",
      activePatchFingerprint: "legacy24charhash00000000",
      activeGeneration: 1,
      requiredKinds: ["unit"],
      baseDataDir: dbDir,
    });
    expect(legacyLoaded.legacyFormatDetected).toBe(true);
    expect(legacyLoaded.fresh).toHaveLength(0);
    expect(legacyLoaded.stale).toHaveLength(1);
  });
});
