import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  applyTimelineGapSync,
  exportSanitizedTimeline,
} from "@/lib/workflow/decision-timeline";
import {
  appendDecisionTimelineEvent,
  getDecisionTimelineSnapshot,
  listTimelineRunIds,
} from "@/lib/workflow/decision-timeline-store";
import {
  emitModelFallbackEvent,
  emitReplanEvent,
  emitServerTimelineEvent,
  emitTerminalEvent,
  emitToolEffectEvent,
  emitTurnStartedEvent,
  emitVerificationEvent,
} from "@/lib/workflow/timeline-producer";
import {
  handoffBoardNode,
  projectInteractiveBoard,
  retryBoardNode,
  stopBoardSubtree,
  upsertBoardNode,
} from "@/lib/workforce/interactive-board";
import { handleCandidateFailure } from "@/lib/chat/model-candidate-failure";
import { createModelAttemptState } from "@/lib/chat/model-stream-types";
import { createTurnStepProgress } from "@/lib/chat/turn-progress";
import { createToolTurnState } from "@/lib/chat/tools/context";

describe("Card 74 · Authoritative server timeline producer & board linkage (N74A–N74C / Q06, Q11)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let wsA: string;
  let wsB: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n74-"));
    dataDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "ws-alpha");
    wsB = path.join(tmpRoot, "ws-beta");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
  });

  afterEach(() => {
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("N74A: Real turn, candidate fallback, tool effect, verification, and board handoff emit server-sequenced timeline rows sharing exact taskId without any HTTP POST", async () => {
    const ownerId = "owner-n74";
    const runId = "run-n74a-01";
    const taskId = "task-n74a-parser";
    const ctx = { ownerId, workspaceRoot: wsA, runId, taskId, attempt: 1, generation: 1, baseDataDir: dataDir };

    // 1. Register task on interactive board with the SAME taskId
    const boardUpsert = upsertBoardNode({
      ownerId,
      workspaceRoot: wsA,
      nodeId: taskId,
      title: "Fix parser edge case",
      ownerAgentId: "agent-coder-1",
      status: "running",
      baseDataDir: dataDir,
    });
    expect(boardUpsert.ok).toBe(true);

    // 2. Real turn start
    const started = emitTurnStartedEvent(ctx, { modelRequested: "fixture/primary-model" });
    expect(started.ok).toBe(true);
    expect(started.event?.source).toBe("server_producer");

    // 3. Real handleCandidateFailure triggers model_fallback directly via server producer
    const attempt = createModelAttemptState("fixture/primary-model");
    attempt.winnerRole = "primary";
    const stepProgress = createTurnStepProgress(false);
    const toolTurn = createToolTurnState("fixture/primary-model", wsA);
    const req = new Request("http://127.0.0.1/api/chat", { method: "POST" });
    const sentEvents: Array<{ event: string; data: unknown }> = [];
    const rateLimitErr = Object.assign(new Error("429 Too Many Requests"), { status: 429 });

    await handleCandidateFailure({
      attempt,
      stepProgress,
      err: rateLimitErr,
      request: req,
      toolTurn,
      assistantTextBeforeAttempt: "",
      send: (event, data) => { sentEvents.push({ event, data }); return true; },
      toolCallMap: new Map(),
      skippedAfterHedge: new Set(),
      nextCandidate: "fixture/backup-model",
      candidates: ["fixture/primary-model", "fixture/backup-model"],
      cursor: { index: 0 },
      liveCatalogById: new Map(),
      mcpBindings: [],
      hasImageAttachments: false,
      transientRetryCounts: new Map([["fixture/primary-model", 2]]),
      isExplicitModelSelection: false,
      earlyComplexity: { tier: "standard", reason: "test", skipSlowMcpWait: true, skipHeavyRepoMap: true },
      isPinnedPrimary: false,
      isFinalWrapUpStep: false,
      timelineContext: ctx,
    });

    // 4. Child handoff on board automatically emits timeline handoff on the same runId/taskId
    const handoff = handoffBoardNode({
      ownerId,
      workspaceRoot: wsA,
      nodeId: taskId,
      fromAgentId: "agent-coder-1",
      toAgentId: "agent-coder-2",
      expectedRevision: boardUpsert.node!.revision,
      runId,
      baseDataDir: dataDir,
    });
    expect(handoff.ok).toBe(true);
    expect(handoff.node?.ownerAgentId).toBe("agent-coder-2");

    // 5. Replan, file effect, verification, and terminal completion
    emitReplanEvent(ctx, { reasonCode: "scope_refined", summary: "Narrowed fix to parser module" });
    emitToolEffectEvent(ctx, {
      summary: "Updated src/parser.ts",
      changedFiles: ["src/parser.ts"],
      receiptId: "rcpt-n74a-diff",
    });
    emitVerificationEvent(ctx, {
      passed: true,
      commandRaw: "npm run test:unit -- tests/parser.test.ts",
      summary: "All parser checks passed",
      evidenceId: "ver-n74a-1",
    });
    emitTerminalEvent(ctx, {
      status: "completed",
      reasonCode: "turn_completed",
      modelActual: "fixture/backup-model",
      summary: "Task completed and verified",
    });

    // Reopen SQLite DB from disk and verify exact sequence, source, evidence refs, and shared taskId
    closeWorkforceDb(dataDir);
    const runIds = listTimelineRunIds({ ownerId, workspaceRoot: wsA, baseDataDir: dataDir });
    expect(runIds[0]).toBe(runId);

    const snap = getDecisionTimelineSnapshot({ ownerId, workspaceRoot: wsA, runId, baseDataDir: dataDir });
    expect(snap.events.map((e) => e.serverSeq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(snap.events.map((e) => e.kind)).toEqual([
      "stage",
      "model_fallback",
      "stage",
      "replan",
      "file_change",
      "test_passed",
      "completed",
    ]);
    expect(snap.events.every((e) => e.source === "server_producer")).toBe(true);
    expect(snap.events.every((e) => e.taskId === taskId)).toBe(true);

    // Evidence links point to exact revision/receipt
    const handoffEv = snap.events[2];
    expect(handoffEv.evidenceRefs[0]?.href).toBe(`#board-${taskId}-r${handoff.node!.revision}`);
    const diffEv = snap.events[4];
    expect(diffEv.evidenceRefs[0]?.href).toBe("#diff-rcpt-n74a-diff");

    // Interactive board and timeline share the exact same taskId
    const board = projectInteractiveBoard({ ownerId, workspaceRoot: wsA, baseDataDir: dataDir });
    expect(board.nodes.find((n) => n.nodeId === taskId)?.ownerAgentId).toBe("agent-coder-2");
  });

  test("N74B: Duplicate events, stale post-terminal progress, cross-workspace scope, and sensitive env/path strings are blocked and redacted from DB & export", () => {
    const ownerId = "owner-n74";
    const runId = "run-n74b-01";
    const ctx = { ownerId, workspaceRoot: wsA, runId, taskId: "task-b", attempt: 1, baseDataDir: dataDir };

    // Secret + private Windows & Unix path + env var in producer payload
    const first = emitModelFallbackEvent(ctx, {
      eventId: "ev-dedup-1",
      fromModel: "m1",
      toModel: "m2",
      reasonCode: "rate_limit",
      summary: "Switched after OPENAI_API_KEY=sk-LIVEFIXTURE999999 in C:\\Users\\alice\\secret\\repo and /home/bob/.env",
    });
    expect(first.ok).toBe(true);
    expect(first.duplicate).toBe(false);

    // Duplicate eventId ignored idempotently
    const dup = emitModelFallbackEvent(ctx, {
      eventId: "ev-dedup-1",
      fromModel: "m1",
      toModel: "m2",
      reasonCode: "rate_limit",
      summary: "Duplicate should be ignored",
    });
    expect(dup.ok).toBe(true);
    expect(dup.duplicate).toBe(true);

    // Terminal event seals attempt 1
    emitTerminalEvent(ctx, {
      eventId: "ev-term-1",
      status: "completed",
      reasonCode: "done",
      summary: "Completed attempt 1",
    });

    // Late non-terminal progress for same attempt cannot revive terminal run
    const staleRevive = emitServerTimelineEvent(ctx, {
      eventId: "ev-stale-progress",
      kind: "progress",
      stage: "executor",
      reasonCode: "late_chunk",
      summary: "Stale worker progress after terminal",
    });
    expect(staleRevive.ok).toBe(false);

    // Cross-workspace event in wsB must NEVER appear in wsA
    appendDecisionTimelineEvent({
      ownerId,
      workspaceRoot: wsB,
      runId,
      eventId: "ev-ws-b-only",
      kind: "stage",
      stage: "turn",
      reasonCode: "other_ws",
      summary: "Workspace B private work",
      baseDataDir: dataDir,
    });

    const snapA = getDecisionTimelineSnapshot({ ownerId, workspaceRoot: wsA, runId, baseDataDir: dataDir });
    expect(snapA.events).toHaveLength(2);
    expect(snapA.summary.status).toBe("completed");

    const exported = exportSanitizedTimeline(snapA);
    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain("sk-LIVEFIXTURE999999");
    expect(serialized).not.toContain("C:\\Users\\alice");
    expect(serialized).not.toContain("/home/bob");
    expect(serialized).not.toContain("Workspace B private work");
    expect(serialized).toContain("[private-path]");
  });

  test("N74C: Disconnect during handoff + Stop subtree recovers missed gap via cursor and blocks old worker from adding new effects", () => {
    const ownerId = "owner-n74";
    const runId = "run-n74c-01";
    const rootNodeId = "task-root-c";
    const childNodeId = "task-child-c";

    const rootNode = upsertBoardNode({
      ownerId,
      workspaceRoot: wsA,
      nodeId: rootNodeId,
      title: "Parent feature",
      ownerAgentId: "worker-old",
      status: "running",
      baseDataDir: dataDir,
    }).node!;
    upsertBoardNode({
      ownerId,
      workspaceRoot: wsA,
      nodeId: childNodeId,
      title: "Child subtask",
      ownerAgentId: "worker-child",
      status: "running",
      dependsOn: [rootNodeId],
      baseDataDir: dataDir,
    });

    const ctx = { ownerId, workspaceRoot: wsA, runId, taskId: rootNodeId, attempt: 1, baseDataDir: dataDir };
    emitTurnStartedEvent(ctx, { eventId: "c-ev-1", summary: "Parent started" });

    // Client captured snapshot at seq 1 before network disconnect
    const beforeDisconnect = getDecisionTimelineSnapshot({ ownerId, workspaceRoot: wsA, runId, baseDataDir: dataDir });
    expect(beforeDisconnect.lastCursor).toBe(1);

    // During disconnect: handoff occurs AND user clicks Stop on subtree
    const handoff = handoffBoardNode({
      ownerId,
      workspaceRoot: wsA,
      nodeId: rootNodeId,
      fromAgentId: "worker-old",
      toAgentId: "worker-new",
      expectedRevision: rootNode.revision,
      runId,
      baseDataDir: dataDir,
    });
    expect(handoff.ok).toBe(true);

    const stopped = stopBoardSubtree({
      ownerId,
      workspaceRoot: wsA,
      rootNodeId,
      runId,
      baseDataDir: dataDir,
    });
    expect(stopped.ok).toBe(true);
    expect(stopped.stoppedNodeIds).toEqual([childNodeId, rootNodeId]);

    // Old worker attempts to retry/write after handoff & Stop -> MUST be rejected (409)
    const oldWorkerWrite = retryBoardNode({
      ownerId,
      workspaceRoot: wsA,
      nodeId: rootNodeId,
      actorAgentId: "worker-old",
      expectedRevision: rootNode.revision,
      expectedGeneration: rootNode.generation,
      idempotencyKey: "old-worker-late-write",
      baseDataDir: dataDir,
    });
    expect(oldWorkerWrite.ok).toBe(false);
    expect(oldWorkerWrite.status).toBe(409);

    // Late progress from old worker after Stop cannot revive terminal timeline
    const lateTimeline = emitServerTimelineEvent(ctx, {
      eventId: "c-ev-late-old-worker",
      kind: "file_change",
      stage: "executor",
      reasonCode: "late_write",
      summary: "Old worker tried to emit late write",
      changedFiles: ["src/should-not-appear.ts"],
    });
    expect(lateTimeline.ok).toBe(false);

    // Reconnect fetches delta after seq 1 and merges seamlessly via applyTimelineGapSync
    const delta = getDecisionTimelineSnapshot({
      ownerId,
      workspaceRoot: wsA,
      runId,
      afterSeq: beforeDisconnect.lastCursor,
      baseDataDir: dataDir,
    });
    const reconnected = applyTimelineGapSync({
      runId,
      workspaceId: beforeDisconnect.workspaceId,
      existing: beforeDisconnect.events,
      incoming: delta.events,
    });
    expect(reconnected.events.map((e) => e.serverSeq)).toEqual([1, 2, 3]);
    expect(reconnected.events.map((e) => e.reasonCode)).toEqual([
      "turn_started",
      "handoff",
      "subtree_stopped",
    ]);
    expect(reconnected.summary.status).toBe("stopped");
    expect(reconnected.summary.isTerminal).toBe(true);
  });
});
