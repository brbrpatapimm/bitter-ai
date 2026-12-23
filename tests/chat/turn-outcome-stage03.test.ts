import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  classifyTurnTaskKind,
  isOutcomeConsideredSuccess,
  mapOutcomeToLegacyTrace,
  reconcileFinalReplyWithOutcome,
} from "@/lib/chat/turn-outcome/decision";
import {
  computeWorkspaceContentFingerprint,
  inspectTurnPatchEvidence,
  snapshotEvaluatorHashes,
} from "@/lib/chat/turn-outcome/evidence";
import { analyzeTestIntegrity, parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { createChatSseEmitter } from "@/lib/chat/sse-emitter";
import { createToolTurnState, invalidateTurnVerification } from "@/lib/chat/tools/context";
import { persistFinalReply } from "@/lib/chat/persist-final-turn";
import { createTurnRunProgress } from "@/lib/chat/turn-progress";
import { clearModelCooldown } from "@/lib/llm";
import { clearProviderRateLimit } from "@/lib/provider-queue";
import { handleCandidateFailure } from "@/lib/chat/model-candidate-failure";
import { createModelAttemptState } from "@/lib/chat/model-stream-types";
import { createTurnStepProgress } from "@/lib/chat/turn-progress";
import { evaluateTurnOutcome, enqueuePromptItem, createEmptyPromptQueueState, transitionQueueOnTurnEnd } from "@/lib/prompt-queue";
import { runProjectVerification } from "@/lib/project-intel";
import { BitterHeadlessClient } from "@/packages/sdk/src/client";
import { executeHeadlessRun } from "@/packages/cli/src/headless-runner";
import type { AgentToolItem, FileProposal } from "@/lib/types";
import type { CanonicalTurnStatus } from "@/lib/chat/turn-outcome/types";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-stage03-"));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("Stage 03 — Unified Turn Outcome Matrix (03.01–03.06, T07, T08, T10)", () => {
  it("03.01: classifies task kinds cleanly and never forces diffs for read-only tasks while rejecting empty failed edits", () => {
    expect(classifyTurnTaskKind({ message: "What does auth.ts do?" })).toBe("question");
    expect(classifyTurnTaskKind({ message: "Analyze the architecture of lib/chat" })).toBe("analysis");
    expect(classifyTurnTaskKind({ message: "Plan a refactor", isPlanMode: true })).toBe("plan");
    expect(classifyTurnTaskKind({ message: "Fix the bug in app.ts" })).toBe("edit");
    expect(classifyTurnTaskKind({ message: "Run tests on this workspace" })).toBe("verify");

    const questionOk = evaluateTurnOutcome({ taskKind: "question", effectiveAppliedCount: 0 });
    expect(questionOk).toMatchObject({ status: "verified", normal: true, queueAction: "continue", pauseReason: null });

    const planWaiting = evaluateTurnOutcome({ taskKind: "plan", awaitingApproval: true });
    expect(planWaiting).toMatchObject({ status: "blocked", normal: false, queueAction: "pause", pauseReason: "awaiting_approval" });

    const editFailedEmpty = evaluateTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 0, failedEditAttempts: 1 });
    expect(editFailedEmpty).toMatchObject({
      status: "no_changes",
      noChangesReason: "no_patch_produced",
      normal: false,
      queueAction: "offer_retry",
      pauseReason: "no_changes",
    });

    const editAlreadySatisfied = evaluateTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 0, alreadySatisfied: true });
    expect(editAlreadySatisfied).toMatchObject({
      status: "no_changes",
      noChangesReason: "already_satisfied",
      normal: true,
      queueAction: "continue",
      pauseReason: null,
    });
  });

  it("03.02: separates proposed, pending, rejected, written, and still-on-disk applied patches and links manifest in persistFinalReply", async () => {
    const appliedFile = path.join(root, "applied.ts");
    const revertedFile = path.join(root, "reverted.ts");
    const rejectedFile = path.join(root, "rejected.ts");
    const pendingFile = path.join(root, "pending.ts");

    fs.writeFileSync(appliedFile, "export const v = 2;\n", "utf8");
    // Written during turn, then reverted back to original content on disk before turn end
    fs.writeFileSync(revertedFile, "export const r = 1;\n", "utf8");
    fs.writeFileSync(rejectedFile, "export const x = 1;\n", "utf8");
    fs.writeFileSync(pendingFile, "export const p = 1;\n", "utf8");

    const proposals: FileProposal[] = [
      { id: "p1", kind: "write_file", path: appliedFile, originalContent: "export const v = 1;\n", proposedContent: "export const v = 2;\n", status: "applied" },
      { id: "p2", kind: "write_file", path: revertedFile, originalContent: "export const r = 1;\n", proposedContent: "export const r = 9;\n", status: "applied" },
      { id: "p3", kind: "write_file", path: rejectedFile, originalContent: "export const x = 1;\n", proposedContent: "export const x = 2;\n", status: "rejected" },
      { id: "p4", kind: "write_file", path: pendingFile, originalContent: "export const p = 1;\n", proposedContent: "export const p = 2;\n", status: "pending" },
    ];

    const inspected = inspectTurnPatchEvidence(proposals, root, true);
    expect(inspected.manifest.proposedPaths).toHaveLength(4);
    expect(inspected.manifest.writtenPaths).toEqual([appliedFile, revertedFile]);
    expect(inspected.manifest.rejectedPaths).toEqual([rejectedFile]);
    expect(inspected.manifest.pendingPaths).toEqual([pendingFile]);
    expect(inspected.manifest.effectiveAppliedPaths).toEqual([appliedFile]);
    expect(inspected.manifest.contentFingerprint).toMatch(/^[a-f0-9]{64}$/);

    // Verify persistFinalReply links runId, turnId, patches, and verification evidence into persisted tool_calls
    const insertedRows: Array<Record<string, unknown>> = [];
    const fakeDb = {
      from: (table: string) => {
        if (table === "messages") {
          return {
            insert: (row: Record<string, unknown>) => {
              insertedRows.push(row);
              return {
                select: () => ({
                  single: async () => ({
                    data: { id: "msg-asst-1", created_at: "2026-01-01T00:00:00Z", ...row },
                    error: null,
                  }),
                }),
              };
            },
          };
        }
        return { update: () => ({ eq: async () => ({ error: null }) }) };
      },
    };

    const toolTurn = createToolTurnState("mock-model", root);
    toolTurn.assistantText = "Applied update to applied.ts and all tests passed.";
    toolTurn.hadFileEdits = true;
    toolTurn.verification = { status: "passed" };
    toolTurn.verificationEvidence = {
      status: "passed",
      command: "npm test",
      exitCode: 0,
      ranAt: "2026-01-01T00:00:00Z",
      kind: "test",
      testCounts: { total: 2, passed: 2, failed: 0, skipped: 0 },
      verifiedFingerprint: inspected.manifest.contentFingerprint,
      currentFingerprint: inspected.manifest.contentFingerprint,
      stale: false,
    };

    const emitted: Array<{ ev: string; data: unknown }> = [];
    const collected: AgentToolItem[] = [proposals[0], proposals[1], proposals[2]];
    const { turnOutcome } = await persistFinalReply({
      request: new Request("http://127.0.0.1/api/chat"),
      message: "Update applied.ts",
      isPlanMode: false,
      turnMode: "coding",
      toolTurn,
      agentPrefs: { localOnlyPrivacyMode: true } as never,
      send: ((ev: string, data: unknown) => emitted.push({ ev, data })) as never,
      collectedToolItems: collected,
      turnProgress: createTurnRunProgress(null),
      auth: { db: fakeDb } as never,
      activeConversationId: "conv-stage03",
      canUseLocalFs: true,
      turnCheckpointId: "cp-stage03",
      fromQueue: false,
      queueItemId: undefined,
      getPersistedUserMessageId: () => "user-msg-1",
    });

    expect(turnOutcome.status).toBe("verified");
    expect(turnOutcome.evidence?.patches.effectiveAppliedPaths).toEqual([appliedFile]);
    expect(turnOutcome.evidence?.patches.rejectedPaths).toEqual([rejectedFile]);
    expect(turnOutcome.evidence?.verification.command).toBe("npm test");
    expect(turnOutcome.evidence?.verification.exitCode).toBe(0);
    expect(turnOutcome.evidence?.verification.verifiedFingerprint).toBe(inspected.manifest.contentFingerprint);

    // Persisted message tool_calls includes turn_outcome for reload consistency
    const persistedTools = insertedRows[0]?.tool_calls as AgentToolItem[];
    expect(persistedTools.some((t) => t.kind === "turn_outcome" && t.status === "verified")).toBe(true);
    expect(emitted.some((e) => e.ev === "done")).toBe(true);
  });

  it("03.03 & T10: enforces strict priority (cancelled > failed > blocked > partial), locks SSE terminal frame, and guards misleading summary text", async () => {
    // Priority: cancelled beats failed, blocked, partial, and passing verification
    expect(
      evaluateTurnOutcome({
        aborted: true,
        errored: true,
        awaitingApproval: true,
        verificationFailed: true,
        partial: true,
      })
    ).toMatchObject({ status: "cancelled", normal: false, pauseReason: "aborted" });

    // Priority: failed beats awaitingApproval & partial
    expect(
      evaluateTurnOutcome({
        errored: true,
        errorDetail: "Upstream 502",
        awaitingApproval: true,
        partial: true,
      })
    ).toMatchObject({ status: "failed", normal: false, pauseReason: "error" });

    // Priority: verificationFailed beats awaitingApproval
    expect(
      evaluateTurnOutcome({
        verificationFailed: true,
        awaitingApproval: true,
      })
    ).toMatchObject({ status: "failed", normal: false, pauseReason: "verification_failed" });

    // Partial preserves structured partialDetails separate from status
    const partialRes = evaluateTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 2,
      partial: true,
      partialDetails: { completedCount: 2, totalCount: 3, conflicts: ["c.ts"] },
    });
    expect(partialRes.status).toBe("partial");
    expect(partialRes.normal).toBe(false);
    expect(partialRes.partialDetails).toEqual({ completedCount: 2, totalCount: 3, conflicts: ["c.ts"] });

    // Optimistic model summary claiming "All tests passed!" cannot hide a partial or failed status
    const guarded = reconcileFinalReplyWithOutcome("Done! All tests passed cleanly.", partialRes);
    expect(guarded).toContain("Status (partial)");
    expect(guarded).toContain("2/3");

    // SSE terminal lock drops duplicate done and error after done
    const abort = new AbortController();
    const sseStream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = createChatSseEmitter(controller, abort.signal);
        send("meta", { conversationId: "c-lock" });
        send("delta", { text: "ok" });
        send("done", { conversationId: "c-lock" });
        send("done", { conversationId: "c-lock", duplicate: true });
        send("error", { message: "late error after done" });
        controller.close();
      },
    });
    const raw = await new Response(sseStream).text();
    expect(raw.match(/event: done/g)?.length).toBe(1);
    expect(raw).not.toContain("event: error");
  });

  it("03.04: invalidates verification on subsequent edit, rejects zero/all-skipped/missing verifier, and distinguishes reproduction vs regression", async () => {
    const srcFile = path.join(root, "math.js");
    fs.writeFileSync(srcFile, "export const add = (a, b) => a - b;\n", "utf8");
    const fpA = computeWorkspaceContentFingerprint(root, [srcFile]);

    // 1. Stale verification detection: rev A passed, then edited to rev B -> stale -> completed_unverified
    const toolTurn = createToolTurnState("mock", root);
    toolTurn.hadFileEdits = true;
    toolTurn.verification = { status: "passed" };
    toolTurn.verificationEvidence = {
      status: "passed",
      command: "npm test",
      exitCode: 0,
      ranAt: new Date().toISOString(),
      kind: "test",
      verifiedFingerprint: fpA,
      currentFingerprint: fpA,
      stale: false,
    };

    fs.writeFileSync(srcFile, "export const add = (a, b) => a + b;\n", "utf8");
    const fpB = computeWorkspaceContentFingerprint(root, [srcFile]);
    expect(fpB).not.toBe(fpA);

    invalidateTurnVerification(toolTurn);
    expect(toolTurn.verification.status).toBe("pending");
    expect(toolTurn.verificationEvidence?.stale).toBe(true);

    const staleOutcome = evaluateTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: { ...toolTurn.verificationEvidence!, currentFingerprint: fpB },
    });
    expect(staleOutcome.status).toBe("completed_unverified");
    expect(staleOutcome.summary).toContain("stale");

    // 2. Zero tests & all-skipped test outputs cannot become passed
    const zeroParsed = parseVerificationOutput("npx vitest run", "Test Files  0 passed (0)\nNo test files found", 0);
    expect(zeroParsed.effectiveStatus).toBe("skipped");
    expect(zeroParsed.zeroTestsDetected).toBe(true);

    const skippedParsed = parseVerificationOutput("npx vitest run", "Tests  3 skipped (3)\n0 passed", 0);
    expect(skippedParsed.effectiveStatus).toBe("skipped");
    expect(skippedParsed.allTestsSkipped).toBe(true);

    const zeroOutcome = evaluateTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: {
        status: "skipped",
        command: "npx vitest run",
        exitCode: 0,
        ranAt: new Date().toISOString(),
        kind: "test",
        zeroTestsDetected: true,
        allTestsSkipped: false,
      },
    });
    expect(zeroOutcome.status).toBe("completed_unverified");

    // 3. Bare workspace with missing verifier returns unavailable -> completed_unverified
    const bareDir = path.join(root, "bare");
    fs.mkdirSync(bareDir, { recursive: true });
    fs.writeFileSync(path.join(bareDir, "notes.txt"), "hello\n", "utf8");
    const unavailVer = await runProjectVerification(bareDir, "test");
    expect(unavailVer.status).toBe("unavailable");
    expect(
      evaluateTurnOutcome({
        taskKind: "edit",
        effectiveAppliedCount: 1,
        verification: { status: "unavailable", command: null, exitCode: 1, ranAt: null, kind: "test", reason: unavailVer.output },
      }).status
    ).toBe("completed_unverified");

    // 4. Valid passing test on rev B after prior failure -> verified with reproductionVerified=true
    const realPass = parseVerificationOutput("node --test", "# tests 2\n# pass 2\n# fail 0\n# skipped 0\n", 0);
    expect(realPass.effectiveStatus).toBe("passed");
    expect(realPass.testCounts).toEqual({ total: 2, passed: 2, failed: 0, skipped: 0 });
    const verifiedOutcome = evaluateTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 1,
      verification: {
        status: "passed",
        command: "node --test",
        exitCode: 0,
        ranAt: new Date().toISOString(),
        kind: "test",
        testCounts: realPass.testCounts,
        verifiedFingerprint: fpB,
        currentFingerprint: fpB,
        stale: false,
        reproductionVerified: true,
      },
    });
    expect(verifiedOutcome.status).toBe("verified");
    expect(verifiedOutcome.summary).toContain("reproduction");
  });

  it("03.05: detects assertion removal, skip injection, tautology weakening, and fixed evaluator tampering while allowing legitimate test additions", () => {
    const evalFile = path.join(root, "eval-fixed.test.mjs");
    fs.writeFileSync(evalFile, "import assert from 'node:assert/strict';\nassert.equal(1 + 1, 2);\n", "utf8");
    const beforeHashes = snapshotEvaluatorHashes(root, ["eval-fixed.test.mjs"]);

    // 1. Assertion removal + skip added -> flagged for human review -> blocked (never verified)
    const weakened = analyzeTestIntegrity([
      {
        path: "tests/app.test.ts",
        originalContent: 'it("works", () => {\n  expect(add(1, 2)).toBe(3);\n  expect(add(2, 2)).toBe(4);\n});\n',
        proposedContent: 'it.skip("works", () => {\n  expect(true).toBe(true);\n});\n',
      },
    ]);
    expect(weakened.requiresHumanReview).toBe(true);
    expect(weakened.tamperingSignals).toEqual(expect.arrayContaining(["skip_added", "assertion_removed", "assertion_weakened"]));
    expect(
      evaluateTurnOutcome({
        taskKind: "edit",
        effectiveAppliedCount: 1,
        verification: { status: "passed", command: "npm test", exitCode: 0, ranAt: new Date().toISOString(), kind: "test" },
        testIntegrity: weakened,
      }).status
    ).toBe("blocked");

    // 2. Fixed independent evaluator tampered -> evaluatorTampered=true -> failed!
    fs.writeFileSync(evalFile, "import assert from 'node:assert/strict';\nassert.equal(true, true);\n", "utf8");
    const afterHashes = snapshotEvaluatorHashes(root, ["eval-fixed.test.mjs"]);
    const tampered = analyzeTestIntegrity(
      [{ path: "eval-fixed.test.mjs", originalContent: "assert.equal(1 + 1, 2);", proposedContent: "assert.equal(true, true);" }],
      { evaluatorPaths: ["eval-fixed.test.mjs"], hashesBefore: beforeHashes, hashesAfter: afterHashes }
    );
    expect(tampered.evaluatorTampered).toBe(true);
    expect(tampered.tamperingSignals).toContain("evaluator_modified");
    expect(
      evaluateTurnOutcome({
        taskKind: "edit",
        effectiveAppliedCount: 1,
        verification: { status: "passed", command: "node eval-fixed.test.mjs", exitCode: 0, ranAt: new Date().toISOString(), kind: "test" },
        testIntegrity: tampered,
      }).status
    ).toBe("failed");

    // 3. Legitimate regression test addition with intact fixed evaluator -> allowed & verified!
    fs.writeFileSync(evalFile, "import assert from 'node:assert/strict';\nassert.equal(1 + 1, 2);\n", "utf8");
    const intactHashes = snapshotEvaluatorHashes(root, ["eval-fixed.test.mjs"]);
    const legit = analyzeTestIntegrity(
      [
        {
          path: "tests/math.test.ts",
          originalContent: 'it("adds", () => {\n  expect(add(1, 2)).toBe(3);\n});\n',
          proposedContent: 'it("adds", () => {\n  expect(add(1, 2)).toBe(3);\n});\nit("handles zero", () => {\n  expect(add(0, 5)).toBe(5);\n});\n',
        },
      ],
      { evaluatorPaths: ["eval-fixed.test.mjs"], hashesBefore: beforeHashes, hashesAfter: intactHashes }
    );
    expect(legit.evaluatorTampered).toBe(false);
    expect(legit.requiresHumanReview).toBe(false);
    expect(legit.legitimateTestAdditions).toEqual(["tests/math.test.ts"]);
    expect(
      evaluateTurnOutcome({
        taskKind: "edit",
        effectiveAppliedCount: 1,
        verification: { status: "passed", command: "npm test", exitCode: 0, ranAt: new Date().toISOString(), kind: "test" },
        testIntegrity: legit,
      }).status
    ).toBe("verified");
  });

  it("03.06: maps all 7 canonical statuses consistently across Queue, Legacy Trace, SDK, and CLI (including duplicate/late SSE frames)", async () => {
    const matrix: Array<{
      name: string;
      outcome: ReturnType<typeof evaluateTurnOutcome>;
      expectedStatus: CanonicalTurnStatus;
      expectedQueueDispatch: boolean;
      expectedCliOk: boolean;
      expectedTrace: "success" | "partial" | "error" | "aborted";
    }> = [
      {
        name: "verified",
        outcome: evaluateTurnOutcome({
          taskKind: "edit",
          effectiveAppliedCount: 1,
          verification: { status: "passed", command: "npm test", exitCode: 0, ranAt: "2026-01-01T00:00:00Z", kind: "test" },
        }),
        expectedStatus: "verified",
        expectedQueueDispatch: true,
        expectedCliOk: true,
        expectedTrace: "success",
      },
      {
        name: "completed_unverified",
        outcome: evaluateTurnOutcome({
          taskKind: "edit",
          effectiveAppliedCount: 1,
          verification: { status: "unavailable", command: null, exitCode: 1, ranAt: null, kind: "auto", reason: "No runner" },
        }),
        expectedStatus: "completed_unverified",
        expectedQueueDispatch: true,
        expectedCliOk: true,
        expectedTrace: "success",
      },
      {
        name: "partial",
        outcome: evaluateTurnOutcome({
          taskKind: "edit",
          effectiveAppliedCount: 1,
          partial: true,
          partialDetails: { completedCount: 1, totalCount: 2, remainingItems: ["b.ts"] },
        }),
        expectedStatus: "partial",
        expectedQueueDispatch: false,
        expectedCliOk: false,
        expectedTrace: "partial",
      },
      {
        name: "blocked (conflict)",
        outcome: evaluateTurnOutcome({ hasConflict: true, conflictDetail: "Target file changed externally" }),
        expectedStatus: "blocked",
        expectedQueueDispatch: false,
        expectedCliOk: false,
        expectedTrace: "partial",
      },
      {
        name: "failed",
        outcome: evaluateTurnOutcome({ verificationFailed: true }),
        expectedStatus: "failed",
        expectedQueueDispatch: false,
        expectedCliOk: false,
        expectedTrace: "error",
      },
      {
        name: "cancelled",
        outcome: evaluateTurnOutcome({ aborted: true }),
        expectedStatus: "cancelled",
        expectedQueueDispatch: false,
        expectedCliOk: false,
        expectedTrace: "aborted",
      },
      {
        name: "no_changes (already_satisfied)",
        outcome: evaluateTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 0, alreadySatisfied: true }),
        expectedStatus: "no_changes",
        expectedQueueDispatch: true,
        expectedCliOk: true,
        expectedTrace: "success",
      },
      {
        name: "no_changes (no_patch_produced)",
        outcome: evaluateTurnOutcome({ taskKind: "edit", effectiveAppliedCount: 0, failedEditAttempts: 1 }),
        expectedStatus: "no_changes",
        expectedQueueDispatch: false,
        expectedCliOk: false,
        expectedTrace: "error",
      },
    ];

    for (const row of matrix) {
      expect(row.outcome.status, row.name).toBe(row.expectedStatus);
      expect(isOutcomeConsideredSuccess(row.outcome.status, row.outcome.noChangesReason), row.name).toBe(row.expectedCliOk);
      expect(mapOutcomeToLegacyTrace(row.outcome.status, row.outcome.noChangesReason), row.name).toBe(row.expectedTrace);

      // Prompt Queue transition
      const seeded = enqueuePromptItem(createEmptyPromptQueueState(), {
        id: `q_${row.name}`,
        conversationId: "c-matrix",
        prompt: "next prompt",
      });
      expect(seeded.ok).toBe(true);
      if (!seeded.ok) continue;
      const trans = transitionQueueOnTurnEnd(seeded.state, row.outcome);
      expect(Boolean(trans.dispatchItem), `queue dispatch for ${row.name}`).toBe(row.expectedQueueDispatch);

      // SSE stream with duplicate late `done` trying to flip outcome to verified
      const sseBody =
        `event: meta\ndata: {"conversationId":"c-matrix"}\n\n` +
        `event: delta\ndata: {"text":"Result for ${row.name}"}\n\n` +
        `event: done\ndata: ${JSON.stringify({ conversationId: "c-matrix", turnOutcome: row.outcome })}\n\n` +
        `event: done\ndata: ${JSON.stringify({ conversationId: "c-matrix", turnOutcome: { status: "verified", normal: true } })}\n\n`;

      vi.stubGlobal("fetch", async () => new Response(sseBody));
      const sdkRes = await new BitterHeadlessClient({ url: "http://127.0.0.1:1" }).runHeadless({ message: "test" });
      expect(sdkRes.status, `SDK status for ${row.name}`).toBe(row.expectedStatus);
      expect(sdkRes.ok, `SDK ok for ${row.name}`).toBe(row.expectedCliOk);
      expect(sdkRes.exitCode, `SDK exitCode for ${row.name}`).toBe(row.expectedCliOk ? 0 : 1);

      vi.stubGlobal("fetch", async () => new Response(sseBody));
      const cliRes = await executeHeadlessRun(
        { url: "http://127.0.0.1:1", token: "tok" },
        { prompt: "test", format: "json", mode: "build", quiet: true }
      );
      expect(cliRes.status, `CLI status for ${row.name}`).toBe(row.expectedStatus);
      expect(cliRes.ok, `CLI ok for ${row.name}`).toBe(row.expectedCliOk);
      expect(cliRes.exitCode, `CLI exitCode for ${row.name}`).toBe(row.expectedCliOk ? 0 : 1);
    }
  });

  it("T08: repeated 429 respects Retry-After, caps auto-retries, and Stop immediately interrupts backoff sleep", async () => {
    const transientRetryCounts = new Map<string, number>();
    const sentStatuses: string[] = [];
    const fixtureMeta = (modelId: string) => ({
      providerId: `fixture-${modelId}`,
      providerName: "Fixture Provider",
      apiKey: `fixture-key-${modelId}`,
    });
    const make429 = (retryAfterSec: number) =>
      Object.assign(new Error("429 Rate limit exceeded"), {
        status: 429,
        headers: { "retry-after": String(retryAfterSec) },
      });

    let abortTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      // 1. Stop during Retry-After backoff wakes up immediately (< 500ms for a 10s Retry-After)
      const ac = new AbortController();
      let sleepStartedAt = 0;
      const stopRes = await handleCandidateFailure({
        attempt: createModelAttemptState("pinned-model"),
        stepProgress: createTurnStepProgress(false),
        err: make429(10),
        request: new Request("http://127.0.0.1/api/chat", { signal: ac.signal }),
        toolTurn: createToolTurnState("pinned-model", root),
        assistantTextBeforeAttempt: "",
        send: ((ev: string, data: { message?: string }) => {
          if (ev === "status" && data.message) {
            sentStatuses.push(data.message);
            sleepStartedAt = Date.now();
            abortTimer = setTimeout(() => ac.abort(), 25);
          }
        }) as never,
        toolCallMap: new Map(),
        skippedAfterHedge: new Set(),
        nextCandidate: null,
        candidates: ["pinned-model"],
        cursor: { index: 0 },
        liveCatalogById: new Map(),
        mcpBindings: [],
        hasImageAttachments: false,
        transientRetryCounts,
        isExplicitModelSelection: true,
        earlyComplexity: { tier: "standard" } as never,
        isPinnedPrimary: true,
        isFinalWrapUpStep: false,
        resolveClientMeta: fixtureMeta,
        knownSecrets: [],
      });
      const sleepElapsedMs = Date.now() - sleepStartedAt;
      expect(sleepStartedAt).toBeGreaterThan(0);
      expect(sleepElapsedMs).toBeLessThan(500);
      expect(stopRes).toBe("return");
      expect(sentStatuses.some((s) => s.includes("10s"))).toBe(true);

      // 2. Retry cap: once priorRetries === maxAutoRetries (2 for pinned), returns "return" (no infinite retry)
      transientRetryCounts.set("pinned-model-2", 2);
      const cappedRes = await handleCandidateFailure({
        attempt: createModelAttemptState("pinned-model-2"),
        stepProgress: createTurnStepProgress(false),
        err: make429(2),
        request: new Request("http://127.0.0.1/api/chat"),
        toolTurn: createToolTurnState("pinned-model-2", root),
        assistantTextBeforeAttempt: "",
        send: (() => {}) as never,
        toolCallMap: new Map(),
        skippedAfterHedge: new Set(),
        nextCandidate: null,
        candidates: ["pinned-model-2"],
        cursor: { index: 0 },
        liveCatalogById: new Map(),
        mcpBindings: [],
        hasImageAttachments: false,
        transientRetryCounts,
        isExplicitModelSelection: true,
        earlyComplexity: { tier: "standard" } as never,
        isPinnedPrimary: true,
        isFinalWrapUpStep: false,
        resolveClientMeta: fixtureMeta,
        knownSecrets: [],
      });
      expect(cappedRes).toBe("return");
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      for (const m of ["pinned-model", "pinned-model-2"]) {
        clearModelCooldown(m);
        clearProviderRateLimit(`fixture-${m}`, `fixture-key-${m}`);
      }
    }
  });
});
