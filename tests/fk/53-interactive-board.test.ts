import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  handoffBoardNode,
  projectInteractiveBoard,
  retryBoardNode,
  stopBoardSubtree,
  updateBoardNodeDependencies,
  upsertBoardNode,
} from "@/lib/workforce/interactive-board";

describe("Card 53 · Interactive dependency board, handoff fencing & subtree stop (FK53A–FK53C)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let ws: string;
  const now = 1_798_300_000_000;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk53-"));
    dataDir = path.join(tmpRoot, "data");
    ws = path.join(tmpRoot, "ws");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
  });

  afterEach(() => {
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("FK53A: Moving node B dependencies updates both list and graph projections from one server snapshot and rejects cycles", () => {
    upsertBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "A",
      title: "Create schema.ts",
      ownerAgentId: "agent-a",
      status: "done",
      artifacts: ["src/schema.ts"],
      nowMs: now,
      baseDataDir: dataDir,
    });
    upsertBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "B",
      title: "Consume schema.ts",
      ownerAgentId: "agent-b",
      status: "waiting_dependency",
      dependsOn: ["A"],
      inputs: ["src/schema.ts"],
      nowMs: now + 10,
      baseDataDir: dataDir,
    });
    upsertBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "C",
      title: "Independent docs task",
      ownerAgentId: "agent-c",
      status: "running",
      nowMs: now + 20,
      baseDataDir: dataDir,
    });

    const initial = projectInteractiveBoard({ ownerId: "owner-1", workspaceRoot: ws, baseDataDir: dataDir });
    expect(initial.edges).toEqual([{ from: "A", to: "B" }]);
    expect(initial.hasCycle).toBe(false);

    // Cycle attempt (A -> B while B -> A) rejected with explicit cycle chain
    const cycleRes = updateBoardNodeDependencies({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "A",
      dependsOn: ["B"],
      nowMs: now + 30,
      baseDataDir: dataDir,
    });
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.cycleChains?.length).toBeGreaterThan(0);

    // Moving B off A updates both nodes list AND graph edges atomically
    const detached = updateBoardNodeDependencies({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "B",
      dependsOn: [],
      nowMs: now + 40,
      baseDataDir: dataDir,
    });
    expect(detached.ok).toBe(true);
    expect(detached.projection?.edges).toEqual([]);
    expect(detached.projection?.nodes.find((n) => n.nodeId === "B")?.dependsOn).toEqual([]);
    expect(detached.projection?.nodes.find((n) => n.nodeId === "C")?.status).toBe("running");
  });

  test("FK53B: Stale tab retry after handoff returns HTTP 409, fences old worker lease, and keeps C running", () => {
    const nodeB = upsertBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "B",
      title: "Consumer task",
      ownerAgentId: "agent-b-old",
      status: "failed",
      nowMs: now,
      baseDataDir: dataDir,
    });
    upsertBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "C",
      title: "Independent task",
      ownerAgentId: "agent-c",
      status: "running",
      nowMs: now + 5,
      baseDataDir: dataDir,
    });

    const staleRev = nodeB.node!.revision;
    const staleGen = nodeB.node!.generation;

    // Atomic handoff from agent-b-old to agent-b-new
    const handoff = handoffBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "B",
      fromAgentId: "agent-b-old",
      toAgentId: "agent-b-new",
      expectedRevision: staleRev,
      nowMs: now + 20,
      baseDataDir: dataDir,
    });
    expect(handoff.ok).toBe(true);
    expect(handoff.node?.ownerAgentId).toBe("agent-b-new");
    expect(handoff.node?.generation).toBe(staleGen + 1);

    // Old tab tries to retry using old owner & stale generation -> REJECTED 409!
    const staleRetry = retryBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "B",
      actorAgentId: "agent-b-old",
      expectedRevision: staleRev,
      expectedGeneration: staleGen,
      idempotencyKey: "old-tab-retry-1",
      nowMs: now + 30,
      baseDataDir: dataDir,
    });
    expect(staleRetry.ok).toBe(false);
    expect(staleRetry.status).toBe(409);
    expect(staleRetry.reason).toMatch(/agent-b-new/);

    // New owner CAN retry idempotently
    const okRetry = retryBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "B",
      actorAgentId: "agent-b-new",
      expectedRevision: handoff.node!.revision,
      expectedGeneration: handoff.node!.generation,
      idempotencyKey: "new-owner-retry-1",
      nowMs: now + 40,
      baseDataDir: dataDir,
    });
    expect(okRetry.ok).toBe(true);
    expect(okRetry.node?.attempt).toBe(2);

    // Replaying exact idempotencyKey does NOT bump attempt twice
    const replayRetry = retryBoardNode({
      ownerId: "owner-1",
      workspaceRoot: ws,
      nodeId: "B",
      actorAgentId: "agent-b-new",
      expectedRevision: handoff.node!.revision,
      expectedGeneration: handoff.node!.generation,
      idempotencyKey: "new-owner-retry-1",
      nowMs: now + 45,
      baseDataDir: dataDir,
    });
    expect(replayRetry.idempotent).toBe(true);
    expect(replayRetry.node?.attempt).toBe(2);

    // Independent C remains running
    const proj = projectInteractiveBoard({ ownerId: "owner-1", workspaceRoot: ws, baseDataDir: dataDir });
    expect(proj.nodes.find((n) => n.nodeId === "C")?.status).toBe("running");
  });

  test("FK53C: Stop subtree stops root and all descendants across reopen while keeping independent C running", () => {
    upsertBoardNode({ ownerId: "owner-1", workspaceRoot: ws, nodeId: "A", title: "Root A", ownerAgentId: "a", status: "running", baseDataDir: dataDir });
    upsertBoardNode({ ownerId: "owner-1", workspaceRoot: ws, nodeId: "B", title: "Child B", ownerAgentId: "b", status: "waiting_dependency", dependsOn: ["A"], baseDataDir: dataDir });
    upsertBoardNode({ ownerId: "owner-1", workspaceRoot: ws, nodeId: "B2", title: "Grandchild B2", ownerAgentId: "b2", status: "queued", dependsOn: ["B"], baseDataDir: dataDir });
    upsertBoardNode({ ownerId: "owner-1", workspaceRoot: ws, nodeId: "C", title: "Parallel C", ownerAgentId: "c", status: "running", baseDataDir: dataDir });

    const stopped = stopBoardSubtree({
      ownerId: "owner-1",
      workspaceRoot: ws,
      rootNodeId: "A",
      nowMs: now + 50,
      baseDataDir: dataDir,
    });
    expect(stopped.stoppedNodeIds).toEqual(["A", "B", "B2"]);

    // Close and reopen SQLite DB (simulate worker reconnect)
    closeWorkforceDb(dataDir);

    const reopened = projectInteractiveBoard({ ownerId: "owner-1", workspaceRoot: ws, baseDataDir: dataDir });
    expect(reopened.nodes.find((n) => n.nodeId === "A")?.status).toBe("stopped");
    expect(reopened.nodes.find((n) => n.nodeId === "B")?.status).toBe("stopped");
    expect(reopened.nodes.find((n) => n.nodeId === "B2")?.status).toBe("stopped");
    expect(reopened.nodes.find((n) => n.nodeId === "C")?.status).toBe("running");
  });
});
