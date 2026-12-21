import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildIsolatedDelegationPacket,
  DelegationBudgetPool,
  DelegationStopTree,
  evaluateDelegationReports,
  resolveChildPermissions,
  scheduleDelegationWaves,
  selectDelegationModels,
} from "@/lib/subagents";
import { executeSubagentToolCall } from "@/lib/subagents/tool-executor";

const tempRoot = mkdtempSync(join(tmpdir(), "bitter-ad17-delegation-"));
afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe("Card 17 — Delegated specialization, scope isolation, stop-tree, and overlap scheduling", () => {
  it("intersects parent/role/policy permissions, blocks out-of-scope writes, enforces depth 1 & 2, and filters non-tool models", async () => {
    // 1) Least-privilege permission intersection
    const explorerPerms = resolveChildPermissions({
      role: "explorer",
      parent: { allowWrite: true, allowVerify: true, allowShell: true },
    });
    expect(explorerPerms.canWrite).toBe(false);
    expect(explorerPerms.canRunShell).toBe(false);
    expect(explorerPerms.autoMergeAllowed).toBe(false);

    const planLockedImpl = resolveChildPermissions({
      role: "implementer",
      parent: { allowWrite: true, allowVerify: true, allowShell: true, isPlanOnly: true },
    });
    expect(planLockedImpl.canWrite).toBe(false);
    expect(planLockedImpl.canRunShell).toBe(false);

    const scopedImpl = resolveChildPermissions({
      role: "implementer",
      parent: {
        allowWrite: true,
        allowVerify: true,
        allowShell: false,
        allowedTargets: ["src/api/", "src/shared/"],
        forbiddenTargets: ["src/api/secret.ts"],
      },
      requestedTargets: ["src/api/orders.ts", "src/billing/core.ts"],
    });
    expect(scopedImpl.canWrite).toBe(true);
    expect(scopedImpl.canRunShell).toBe(false);
    expect(scopedImpl.allowedTargets).toEqual(["src/api/orders.ts"]);
    expect(scopedImpl.forbiddenTargets).toEqual(["src/api/secret.ts"]);

    // 2) Live executeSubagentToolCall blocks out-of-scope and forbidden writes!
    const wsDir = mkdtempSync(join(tempRoot, "ws-"));
    writeFileSync(join(wsDir, "allowed.ts"), "export const a = 1;\n", "utf8");
    writeFileSync(join(wsDir, "outside.ts"), "export const b = 1;\n", "utf8");

    const blockedWrite = JSON.parse(
      await executeSubagentToolCall(
        "write_file",
        { path: "outside.ts", content: "export const b = 999;\n" },
        {
          canUseLocalFs: true,
          canWrite: true,
          canVerify: true,
          localCwd: wsDir,
          fileMap: new Map(),
          role: "Scoped Implementer",
          subCheckpointId: "cp-17",
          allowedTargets: ["allowed.ts"],
          onFileEdited: () => undefined,
          onProjectVerified: () => undefined,
        }
      )
    ) as { ok?: boolean; blocked?: boolean; error?: string };
    expect(blockedWrite.ok).toBe(false);
    expect(blockedWrite.blocked).toBe(true);
    expect(blockedWrite.error).toMatch(/outside delegated allowedTargets/i);
    expect(readFileSync(join(wsDir, "outside.ts"), "utf8")).toBe("export const b = 1;\n");

    // 3) Depth limit 1 and 2 enforcement
    expect(
      buildIsolatedDelegationPacket({
        taskId: "t-d1",
        planRevision: 1,
        depth: 1,
        maxDepth: 1,
        goal: "Inspect module",
        baselineHash: "abc123",
      }).ok
    ).toBe(true);
    expect(
      buildIsolatedDelegationPacket({
        taskId: "t-d2-over1",
        planRevision: 1,
        depth: 2,
        maxDepth: 1,
        goal: "Nested child",
        baselineHash: "abc123",
      }).ok
    ).toBe(false);
    expect(
      buildIsolatedDelegationPacket({
        taskId: "t-d2-ok",
        planRevision: 1,
        depth: 2,
        maxDepth: 2,
        goal: "Nested child allowed at limit 2",
        baselineHash: "abc123",
      }).ok
    ).toBe(true);
    expect(
      buildIsolatedDelegationPacket({
        taskId: "t-d3-over2",
        planRevision: 1,
        depth: 3,
        maxDepth: 2,
        goal: "Grandchild over limit 2",
        baselineHash: "abc123",
      }).ok
    ).toBe(false);

    // 4) Model capability matching excludes non-tool models when tools are required
    const filtered = selectDelegationModels({
      candidates: [
        { id: "text-only", name: "Text Only", contextWindow: 64_000, supportsTools: false },
        { id: "tiny-tools", name: "Tiny Tools", contextWindow: 4_096, supportsTools: true },
        { id: "full-tools", name: "Full Tools", contextWindow: 128_000, supportsTools: true },
      ],
      requireTools: true,
      minContextWindow: 16_000,
    });
    expect(filtered.map((m) => m.id)).toEqual(["full-tools"]);
  });

  it("reserves/releases parent budget, serializes overlapping/unknown-scope writers, propagates Stop parent->child->grandchild, and blocks conflicting or partial merges", () => {
    // 1) Budget reservation & unused remainder release
    const pool = new DelegationBudgetPool({ maxCalls: 10, maxCostUsd: 1.0 });
    expect(pool.reserve("child-1", 6, 0.6).ok).toBe(true);
    expect(pool.remainingCalls()).toBe(4);
    expect(pool.reserve("child-2", 6, 0.5).ok).toBe(false);
    // Child-1 finishes having spent only 2 calls and $0.20 -> releases 4 calls & $0.40 back to parent!
    pool.release("child-1", 2, 0.2);
    expect(pool.remainingCalls()).toBe(8);
    expect(pool.remainingCostUsd()).toBe(0.8);
    expect(pool.reserve("child-2", 6, 0.5).ok).toBe(true);

    // 2) Overlap scheduler: disjoint writers parallelize; overlapping or unknown-scope serialize
    const plan = scheduleDelegationWaves(
      [
        { taskId: "w-a", role: "implementer", allowedTargets: ["src/auth/"] },
        { taskId: "w-b", role: "implementer", allowedTargets: ["src/billing/"] },
        { taskId: "w-c-overlap", role: "implementer", allowedTargets: ["src/auth/login.ts"] },
        { taskId: "w-d-unknown", role: "implementer", allowedTargets: [] },
      ],
      2
    );
    expect(plan.waves[0].map((t) => t.taskId)).toEqual(["w-a", "w-b"]);
    expect(plan.overlaps.some((o) => o.taskA === "w-a" && o.taskB === "w-c-overlap")).toBe(true);
    expect(plan.unknownScopeSerialized).toEqual(["w-d-unknown"]);
    // w-c-overlap and w-d-unknown are never placed in wave 0 alongside w-a
    expect(plan.waves.length).toBeGreaterThanOrEqual(3);

    // 3) Recursive Stop-Tree: parent -> child -> grandchild + rejects late child spawn
    const tree = new DelegationStopTree();
    const pSig = tree.register("parent");
    const cSig = tree.register("child-1", "parent");
    const gSig = tree.register("grandchild-1", "child-1");
    expect(pSig.aborted || cSig.aborted || gSig.aborted).toBe(false);

    const aborted = tree.stopTree("parent", "User clicked Stop");
    expect(aborted).toEqual(["parent", "child-1", "grandchild-1"]);
    expect(pSig.aborted && cSig.aborted && gSig.aborted).toBe(true);
    // Late spawn under already-stopped parent immediately arrives aborted
    const lateSig = tree.register("child-late", "parent");
    expect(lateSig.aborted).toBe(true);

    // 4) Conflicting child patches enter review; stale revision ignored; one failure prevents overallOk
    const conflictEval = evaluateDelegationReports({
      activePlanRevision: 2,
      reports: [
        {
          taskId: "w-1",
          planRevision: 2,
          status: "done",
          changedFiles: ["src/shared.ts"],
          evidenceVerified: true,
          assumptions: [],
          blockers: [],
        },
        {
          taskId: "w-2",
          planRevision: 2,
          status: "done",
          changedFiles: ["src/shared.ts"],
          evidenceVerified: true,
          assumptions: [],
          blockers: [],
        },
        {
          taskId: "w-stale",
          planRevision: 1,
          status: "done",
          changedFiles: ["src/old.ts"],
          evidenceVerified: true,
          assumptions: [],
          blockers: [],
        },
      ],
    });
    expect(conflictEval.overallOk).toBe(false);
    expect(conflictEval.conflictingFiles).toEqual(["src/shared.ts"]);
    expect(conflictEval.ignoredStaleRevision.map((r) => r.taskId)).toEqual(["w-stale"]);

    const partialFailEval = evaluateDelegationReports({
      activePlanRevision: 2,
      reports: [
        {
          taskId: "w-ok",
          planRevision: 2,
          status: "done",
          changedFiles: ["src/a.ts"],
          evidenceVerified: true,
          assumptions: [],
          blockers: [],
        },
        {
          taskId: "w-fail",
          planRevision: 2,
          status: "failed",
          changedFiles: [],
          evidenceVerified: false,
          assumptions: [],
          blockers: ["test failed"],
          error: "unit test failure",
        },
      ],
    });
    expect(partialFailEval.overallOk).toBe(false);
    expect(partialFailEval.failedTasks).toEqual(["w-fail"]);
  });

  it("compares single mode vs 2 readers vs 2 disjoint writers on the same fixture without synthetic delay speedup claims", () => {
    const readerTasks = [
      { taskId: "r-1", role: "explorer" as const, allowedTargets: ["src/a.ts"] },
      { taskId: "r-2", role: "reviewer" as const, allowedTargets: ["src/b.ts"] },
    ];
    const writerTasks = [
      { taskId: "w-1", role: "implementer" as const, allowedTargets: ["src/a.ts"] },
      { taskId: "w-2", role: "implementer" as const, allowedTargets: ["src/b.ts"] },
    ];

    const singlePlan = scheduleDelegationWaves(writerTasks, 1);
    const twoReadersPlan = scheduleDelegationWaves(readerTasks, 2);
    const twoWritersPlan = scheduleDelegationWaves(writerTasks, 2);

    expect(singlePlan.waves).toHaveLength(2);
    expect(twoReadersPlan.waves).toHaveLength(1);
    expect(twoWritersPlan.waves).toHaveLength(1);
    expect(twoWritersPlan.overlaps).toEqual([]);
  });
});
