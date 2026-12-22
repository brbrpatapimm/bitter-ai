import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import { recordTeamArtifact, upsertTeamBoardItem } from "@/lib/workforce/team-board";
import {
  deriveVerificationPolicy,
  evaluateUnifiedVerificationGate,
  type TrustedVerificationEvidence,
} from "@/lib/testing/verification-gate";

describe("Card 47 · Single canonical verification gate across all surfaces (FK47A–FK47C)", () => {
  let tmp: string;
  let dbDir: string;
  let ws: string;

  const ownerId = "fk47-owner";

  function makeUiEvidence(
    patchFingerprint: string,
    generation: number,
    artifactId: string,
    overrides?: Partial<TrustedVerificationEvidence>
  ): TrustedVerificationEvidence[] {
    const base = {
      runner: "vitest+playwright",
      status: "passed" as const,
      exitCode: 0,
      assertionsExecuted: 4,
      assertionsSkipped: 0,
      consoleErrors: 0,
      patchFingerprint,
      generation,
      runId: `run-g${generation}`,
      artifactIds: [artifactId],
      finishedAt: "2026-12-22T12:00:00.000Z",
      ...overrides,
    };
    return [
      { ...base, evidenceId: `ev-unit-g${generation}`, kind: "unit" },
      { ...base, evidenceId: `ev-neg-g${generation}`, kind: "negative_control" },
      { ...base, evidenceId: `ev-browser-g${generation}`, kind: "browser" },
      { ...base, evidenceId: `ev-dom-g${generation}`, kind: "dom" },
      { ...base, evidenceId: `ev-visual-g${generation}`, kind: "visual" },
    ];
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk47-"));
    dbDir = path.join(tmp, "profile");
    ws = path.join(tmp, "repo");
    fs.mkdirSync(ws, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);
  });

  afterEach(() => {
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("FK47A: UI change with unit, browser, dom, visual evidence and matching artifact hash displays verified identically across all four surfaces", () => {
    const artFile = path.join(ws, "ui-diff.patch");
    fs.writeFileSync(artFile, "--- a/ui.tsx\n+++ b/ui.tsx\n", "utf8");
    upsertTeamBoardItem({
      taskId: "t-47a",
      ownerId,
      workspaceRoot: ws,
      title: "UI verification task",
      assigneeAgentId: "lead",
      baseDataDir: dbDir,
    });
    const art = recordTeamArtifact({
      taskId: "t-47a",
      ownerId,
      workspaceRoot: ws,
      revision: 1,
      kind: "diff",
      locatorPath: artFile,
      preview: "ui diff",
      baseDataDir: dbDir,
    });

    const policy = deriveVerificationPolicy(["ui"]);
    const verdict = evaluateUnifiedVerificationGate({
      policy,
      currentPatchFingerprint: "fp-v1",
      currentGeneration: 1,
      evidence: makeUiEvidence("fp-v1", 1, art.artifactId),
      reviewSucceeded: true,
      reviewedPatchFingerprint: "fp-v1",
      artifactScope: { ownerId, workspaceRoot: ws, baseDataDir: dbDir },
    });

    expect(verdict.status).toBe("verified");
    expect(verdict.allowMerge).toBe(true);
    expect(verdict.surfaces.chat.status).toBe("verified");
    expect(verdict.surfaces.board.status).toBe("verified");
    expect(verdict.surfaces.workflow.status).toBe("verified");
    expect(verdict.surfaces.mergeGate.status).toBe("verified");
    expect(verdict.surfaces.mergeGate.allowMerge).toBe(true);
  });

  test("FK47B: missing artifact, drifted file digest, all-skipped assertions, console errors, and model self-claims reject merge with reasons", () => {
    const artFile = path.join(ws, "report.txt");
    fs.writeFileSync(artFile, "clean report v1\n", "utf8");
    upsertTeamBoardItem({
      taskId: "t-47b",
      ownerId,
      workspaceRoot: ws,
      title: "Negative gate checks",
      assigneeAgentId: "lead",
      baseDataDir: dbDir,
    });
    const art = recordTeamArtifact({
      taskId: "t-47b",
      ownerId,
      workspaceRoot: ws,
      revision: 1,
      kind: "report",
      locatorPath: artFile,
      preview: "clean report",
      baseDataDir: dbDir,
    });

    const policy = deriveVerificationPolicy(["ui"]);

    // 1. Drifted artifact file on disk
    fs.writeFileSync(artFile, "tampered report v2\n", "utf8");
    const drifted = evaluateUnifiedVerificationGate({
      policy,
      currentPatchFingerprint: "fp-v1",
      currentGeneration: 1,
      evidence: makeUiEvidence("fp-v1", 1, art.artifactId),
      reviewSucceeded: true,
      reviewedPatchFingerprint: "fp-v1",
      artifactScope: { ownerId, workspaceRoot: ws, baseDataDir: dbDir },
    });
    expect(drifted.allowMerge).toBe(false);
    expect(drifted.status).toBe("failed");
    expect(drifted.artifactErrors.some((e) => /digest changed/i.test(e))).toBe(true);

    // 2. Deleted artifact on disk
    fs.rmSync(artFile, { force: true });
    const missing = evaluateUnifiedVerificationGate({
      policy,
      currentPatchFingerprint: "fp-v1",
      currentGeneration: 1,
      evidence: makeUiEvidence("fp-v1", 1, art.artifactId),
      reviewSucceeded: true,
      reviewedPatchFingerprint: "fp-v1",
      artifactScope: { ownerId, workspaceRoot: ws, baseDataDir: dbDir },
    });
    expect(missing.allowMerge).toBe(false);
    expect(missing.artifactErrors.some((e) => /missing/i.test(e))).toBe(true);

    // 3. All assertions skipped + console error + model claim ignored
    const badEv = makeUiEvidence("fp-v1", 1, art.artifactId, {
      assertionsExecuted: 3,
      assertionsSkipped: 3,
      consoleErrors: 2,
      artifactIds: [],
    });
    badEv.push({
      evidenceId: "ev-model-claim",
      runner: "model_claim",
      kind: "unit",
      status: "passed",
      exitCode: 0,
      assertionsExecuted: 99,
      assertionsSkipped: 0,
      patchFingerprint: "fp-v1",
      generation: 1,
      runId: "run-g1",
      finishedAt: "2026-12-22T12:05:00.000Z",
    });
    const skippedAndErr = evaluateUnifiedVerificationGate({
      policy,
      currentPatchFingerprint: "fp-v1",
      currentGeneration: 1,
      evidence: badEv,
      reviewSucceeded: true,
      reviewedPatchFingerprint: "fp-v1",
      manualAttestation: {
        reviewerId: "human-1",
        scope: "ui",
        recordedAt: "2026-12-22T12:06:00.000Z",
        note: "Manual inspection does not override failed checks",
      },
    });
    expect(skippedAndErr.allowMerge).toBe(false);
    expect(skippedAndErr.status).toBe("failed");
    expect(skippedAndErr.ignoredUntrustedEvidenceIds).toEqual(["ev-model-claim"]);
    expect(skippedAndErr.reasons.some((r) => /skipped all assertions/i.test(r))).toBe(true);
    expect(skippedAndErr.manualAttestation?.reviewerId).toBe("human-1");
  });

  test("FK47C: patch hash change invalidates old evidence as stale, rerun on new hash restores verified, and late older-generation response cannot overwrite", () => {
    const policy = deriveVerificationPolicy(["backend"]);
    const oldEvidence: TrustedVerificationEvidence[] = [
      {
        evidenceId: "ev-old-unit",
        runner: "vitest",
        kind: "unit",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 5,
        assertionsSkipped: 0,
        patchFingerprint: "fp-v1",
        generation: 1,
        runId: "run-g1",
        finishedAt: "2026-12-22T12:00:00.000Z",
      },
      {
        evidenceId: "ev-old-neg",
        runner: "vitest",
        kind: "negative_control",
        status: "passed",
        exitCode: 0,
        assertionsExecuted: 2,
        assertionsSkipped: 0,
        patchFingerprint: "fp-v1",
        generation: 1,
        runId: "run-g1",
        finishedAt: "2026-12-22T12:00:00.000Z",
      },
    ];

    // Patch changed to fp-v2 -> old evidence is stale
    const staleVerdict = evaluateUnifiedVerificationGate({
      policy,
      currentPatchFingerprint: "fp-v2",
      currentGeneration: 2,
      evidence: oldEvidence,
      reviewSucceeded: true,
      reviewedPatchFingerprint: "fp-v2",
    });
    expect(staleVerdict.status).toBe("stale");
    expect(staleVerdict.allowMerge).toBe(false);
    expect(staleVerdict.invalidatedEvidenceIds).toEqual(["ev-old-unit", "ev-old-neg"]);

    // Rerun on fp-v2 gen 2 passes, AND a late FAILED response from gen 1 arrives AFTER it
    const rerunAndLate = evaluateUnifiedVerificationGate({
      policy,
      currentPatchFingerprint: "fp-v2",
      currentGeneration: 2,
      evidence: [
        {
          evidenceId: "ev-v2-unit",
          runner: "vitest",
          kind: "unit",
          status: "passed",
          exitCode: 0,
          assertionsExecuted: 6,
          assertionsSkipped: 0,
          patchFingerprint: "fp-v2",
          generation: 2,
          runId: "run-g2",
          finishedAt: "2026-12-22T12:02:00.000Z",
        },
        {
          evidenceId: "ev-v2-neg",
          runner: "vitest",
          kind: "negative_control",
          status: "passed",
          exitCode: 0,
          assertionsExecuted: 2,
          assertionsSkipped: 0,
          patchFingerprint: "fp-v2",
          generation: 2,
          runId: "run-g2",
          finishedAt: "2026-12-22T12:02:00.000Z",
        },
        {
          evidenceId: "ev-late-g1-fail",
          runner: "vitest",
          kind: "unit",
          status: "failed",
          exitCode: 1,
          assertionsExecuted: 5,
          assertionsSkipped: 0,
          patchFingerprint: "fp-v1",
          generation: 1,
          runId: "run-g1",
          finishedAt: "2026-12-22T12:59:00.000Z",
        },
      ],
      reviewSucceeded: true,
      reviewedPatchFingerprint: "fp-v2",
    });
    expect(rerunAndLate.status).toBe("verified");
    expect(rerunAndLate.allowMerge).toBe(true);
    expect(rerunAndLate.invalidatedEvidenceIds).toContain("ev-late-g1-fail");
    expect(rerunAndLate.surfaces.chat.status).toBe("verified");
    expect(rerunAndLate.surfaces.board.status).toBe("verified");
    expect(rerunAndLate.surfaces.workflow.status).toBe("verified");
    expect(rerunAndLate.surfaces.mergeGate.status).toBe("verified");
  });
});
