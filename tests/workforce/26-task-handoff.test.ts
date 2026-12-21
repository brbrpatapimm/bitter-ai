import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  acceptTaskHandoff,
  assertTaskWriteOwnership,
  createTaskAssignment,
  expirePendingHandoffs,
  getTaskAssignment,
  offerTaskHandoff,
  stopTaskAndCancelHandoffs,
  verifyHandoffArtifactIntegrity,
} from "@/lib/workforce/task-handoff";
import {
  createWorkforceFixtureSandbox,
  WORKFORCE_SIMULATED_NOW_MS,
  type WorkforceFixtureSandbox,
} from "./fixtures/workforce-fixture";

describe("Card 26 · Atomic single-owner task handoff (WF26A–WF26C)", () => {
  let fx: WorkforceFixtureSandbox;

  beforeEach(() => {
    fx = createWorkforceFixtureSandbox("bitter-wf26-");
  });

  afterEach(() => {
    closeWorkforceDb(fx.dataDir);
    fx.cleanup();
  });

  test("WF26A: Researcher offers result to coder, coder accepts, then hands to verifier — exactly one active owner per step with linked artifact integrity", () => {
    const artFile = path.join(fx.rootDir, "analysis.md");
    fs.writeFileSync(artFile, "CRLF bug reproduced in src/parser.ts\n", "utf8");
    const artSha = crypto.createHash("sha256").update(fs.readFileSync(artFile)).digest("hex");

    const created = createTaskAssignment({
      taskId: "task-26a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      assigneeAgentId: "reader",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const offer1 = offerTaskHandoff({
      taskId: "task-26a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fromAgentId: "reader",
      toAgentId: "coder",
      goal: "Fix CRLF line splitting",
      acceptanceCriteria: "CRLF test passes without regressing LF",
      artifactLinks: [{ artifactId: "art-a", label: "analysis.md", locatorPath: artFile, expectedSha256: artSha }],
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    expect(offer1.ok).toBe(true);
    if (!offer1.ok) return;
    // Never transfers one-time grants or private worktree creds
    expect(offer1.transferredGrants).toEqual([]);
    expect(offer1.transferredPrivateWorktree).toBe(false);
    expect(offer1.autoMergeAllowed).toBe(false);

    // While offer is pending, old owner's writes are FROZEN!
    const frozenWrite = assertTaskWriteOwnership({
      taskId: "task-26a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      agentId: "reader",
      expectedGeneration: 1,
      baseDataDir: fx.dataDir,
    });
    expect(frozenWrite.ok).toBe(false);

    // Coder accepts -> owner becomes coder, generation increments to 2
    const acc1 = acceptTaskHandoff({
      offerId: offer1.offer.offerId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      acceptingAgentId: "coder",
      expectedRevision: 1,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 200,
      baseDataDir: fx.dataDir,
    });
    expect(acc1.ok).toBe(true);
    if (!acc1.ok) return;
    expect(acc1.assignment.assigneeAgentId).toBe("coder");
    expect(acc1.assignment.generation).toBe(2);
    expect(acc1.autoMergeAllowed).toBe(false);

    // Artifact integrity valid on open
    expect(verifyHandoffArtifactIntegrity(acc1.offer.artifactLinks[0]).valid).toBe(true);

    // Coder hands off to checker (verifier) -> exactly one active owner (`checker`, generation 3)
    const offer2 = offerTaskHandoff({
      taskId: "task-26a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fromAgentId: "coder",
      toAgentId: "checker",
      goal: "Verify parser fix",
      acceptanceCriteria: "All tests pass",
      artifactLinks: offer1.offer.artifactLinks,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 300,
      baseDataDir: fx.dataDir,
    });
    expect(offer2.ok).toBe(true);
    if (!offer2.ok) return;
    const acc2 = acceptTaskHandoff({
      offerId: offer2.offer.offerId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      acceptingAgentId: "checker",
      expectedRevision: 2,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 400,
      baseDataDir: fx.dataDir,
    });
    expect(acc2.ok).toBe(true);
    if (!acc2.ok) return;
    expect(acc2.assignment.assigneeAgentId).toBe("checker");
    expect(acc2.assignment.generation).toBe(3);
  });

  test("WF26B: Two recipients accept same revision -> one succeeds, one gets 409 conflict, old owner generation fenced with zero effects", () => {
    createTaskAssignment({
      taskId: "task-26b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      assigneeAgentId: "reader",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });

    const offA = offerTaskHandoff({
      taskId: "task-26b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fromAgentId: "reader",
      toAgentId: "coder-1",
      goal: "Fix",
      acceptanceCriteria: "Pass",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 50,
      baseDataDir: fx.dataDir,
    });
    const offB = offerTaskHandoff({
      taskId: "task-26b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fromAgentId: "reader",
      toAgentId: "coder-2",
      goal: "Fix",
      acceptanceCriteria: "Pass",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 55,
      baseDataDir: fx.dataDir,
    });
    expect(offA.ok && offB.ok).toBe(true);
    if (!offA.ok || !offB.ok) return;

    const r1 = acceptTaskHandoff({
      offerId: offA.offer.offerId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      acceptingAgentId: "coder-1",
      expectedRevision: 1,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    const r2 = acceptTaskHandoff({
      offerId: offB.offer.offerId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      acceptingAgentId: "coder-2",
      expectedRevision: 1,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.status).toBe(409);

    // Stale old owner `reader` with old generation=1 attempts to apply -> fenced!
    const oldWrite = assertTaskWriteOwnership({
      taskId: "task-26b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      agentId: "reader",
      expectedGeneration: 1,
      baseDataDir: fx.dataDir,
    });
    expect(oldWrite.ok).toBe(false);
  });

  test("WF26C: Offline recipient expires cleanly returning control; parent Stop cancels second offer and blocks late accept", () => {
    createTaskAssignment({
      taskId: "task-26c",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      assigneeAgentId: "reader",
      nowMs: WORKFORCE_SIMULATED_NOW_MS,
      baseDataDir: fx.dataDir,
    });

    const off1 = offerTaskHandoff({
      taskId: "task-26c",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fromAgentId: "reader",
      toAgentId: "offline-coder",
      goal: "Handle task",
      acceptanceCriteria: "Done",
      ttlMs: 2_000,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 100,
      baseDataDir: fx.dataDir,
    });
    expect(off1.ok).toBe(true);
    if (!off1.ok) return;

    // Recipient stays offline past expiry -> expire sweeps cleanly & returns control to reader (no orphan task!)
    const expired = expirePendingHandoffs({
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 10_000,
      baseDataDir: fx.dataDir,
    });
    expect(expired.expiredOfferIds).toEqual([off1.offer.offerId]);
    const afterExpiry = getTaskAssignment({
      taskId: "task-26c",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      baseDataDir: fx.dataDir,
    });
    expect(afterExpiry?.assigneeAgentId).toBe("reader");
    expect(afterExpiry?.writeFrozen).toBe(false);

    // Second offer created, then parent calls Stop -> offer cancelled & late accept rejected!
    const off2 = offerTaskHandoff({
      taskId: "task-26c",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      fromAgentId: "reader",
      toAgentId: "coder-2",
      goal: "Second attempt",
      acceptanceCriteria: "Done",
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 11_000,
      baseDataDir: fx.dataDir,
    });
    expect(off2.ok).toBe(true);
    if (!off2.ok) return;

    const stopped = stopTaskAndCancelHandoffs({
      taskId: "task-26c",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 11_500,
      baseDataDir: fx.dataDir,
    });
    expect(stopped.stopped).toBe(true);
    expect(stopped.cancelledOffers).toBe(1);

    const lateAccept = acceptTaskHandoff({
      offerId: off2.offer.offerId,
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      acceptingAgentId: "coder-2",
      expectedRevision: 1,
      nowMs: WORKFORCE_SIMULATED_NOW_MS + 12_000,
      baseDataDir: fx.dataDir,
    });
    expect(lateAccept.ok).toBe(false);

    // Dependency cycle detection control
    createTaskAssignment({
      taskId: "dep-a",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      assigneeAgentId: "reader",
      dependsOn: ["dep-b"],
      baseDataDir: fx.dataDir,
    });
    const cycle = createTaskAssignment({
      taskId: "dep-b",
      ownerId: fx.profiles.p1,
      workspaceRoot: fx.projectARoot,
      assigneeAgentId: "coder",
      dependsOn: ["dep-a"],
      baseDataDir: fx.dataDir,
    });
    expect(cycle.ok).toBe(false);
  });
});
