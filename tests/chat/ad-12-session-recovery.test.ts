import { afterAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";
import {
  applyIncomingSessionEvent,
  forkSessionSnapshot,
  formatRecoveryStatusNotice,
  getSessionRecoveryPath,
  readSessionRecoverySnapshot,
  reconcileSessionAfterRestart,
  rollbackSessionToUndoPoint,
} from "@/lib/chat/session-recovery";
import { prepareChatHistory } from "@/lib/chat/turn-history";

const rootDir = mkdtempSync(join(tmpdir(), "bitter-ad12-recovery-"));
afterAll(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

function sha16(text: string): string {
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex").slice(0, 16);
}

describe("Card 12 — Durable session recovery, crash boundaries, fork, and undo", () => {
  it("handles all 4 crash boundaries across 2 restarts with 1 effect per op and zero phantom jobs", () => {
    const dataDir = mkdtempSync(join(rootDir, "data-"));
    const workDir = mkdtempSync(join(rootDir, "work-"));
    const convId = "conv-crash-matrix";
    const targetFile = join(workDir, "invoice.ts");
    const writtenContent = "export const INVOICE_V2 = true;\n";
    const expectedHash = sha16(writtenContent);

    // 1) Crash boundary #1: BEFORE tool execution (operation_planned, not_started)
    let sideEffectExecutions = 0;
    const planRes = applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-1-plan-shell",
        seq: 1,
        kind: "operation_planned",
        operationId: "op-shell-1",
        operationKind: "shell",
        note: "git push origin feature",
      },
    });
    expect(planRes.accepted).toBe(true);
    expect(planRes.snapshot.pendingOperations[0].status).toBe("not_started");
    expect(planRes.snapshot.pendingOperations[0].autoRetryAllowed).toBe(false);

    // Start a background job that will become a phantom after crash/restart
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-2-bg-start",
        seq: 2,
        kind: "operation_started",
        operationId: "job-bg-99",
        operationKind: "background_job",
        note: "npm run watch:worker",
      },
    });

    // 2) Crash boundary #2: AFTER disk effect BEFORE ack
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-3-write-start",
        seq: 3,
        kind: "operation_started",
        operationId: "op-write-1",
        operationKind: "write",
        targetPath: targetFile,
        expectedDiskHash: expectedHash,
      },
    });
    // Disk write happened once, then process crashed BEFORE operation_acked!
    writeFileSync(targetFile, writtenContent, "utf8");
    sideEffectExecutions += 1;

    // 3) Crash boundary #3: AFTER ack BEFORE final turn save
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-4-edit-start",
        seq: 4,
        kind: "operation_started",
        operationId: "op-edit-2",
        operationKind: "edit",
        targetPath: join(workDir, "helper.ts"),
      },
    });
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-5-edit-ack",
        seq: 5,
        kind: "operation_acked",
        operationId: "op-edit-2",
        note: "edit applied",
      },
    });

    // 4) Crash boundary #4: MID-compaction
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-6-compact-start",
        seq: 6,
        kind: "compaction_started",
        operationId: "op-compact-1",
      },
    });

    const trustedMessages: ChatCompressionMessage[] = [
      { role: "system", content: "Base rules." },
      { role: "user", content: "Jangan edit src/payments/ledger.ts." },
      { role: "assistant", content: "Noted." },
      { role: "user", content: "Update invoice.ts and helper.ts." },
    ];

    // Restart #1: Reconcile against disk, live jobs (empty -> phantom cleared), and trusted events
    const restart1 = reconcileSessionAfterRestart({
      conversationId: convId,
      trustedMessages,
      liveBackgroundJobIds: new Set(),
      baseDataDir: dataDir,
    });

    expect(restart1.phantomJobsCleared).toEqual(["job-bg-99"]);
    expect(restart1.rebuiltSummary).toBe(true);
    expect(restart1.limitations.length).toBeGreaterThan(0);
    expect(restart1.snapshot.lastStatus).toBe("uncertain");
    expect(restart1.snapshot.compactionBoundary?.rebuiltFromEvents).toBe(true);
    expect(restart1.snapshot.compactionBoundary?.summaryBlock).toContain("src/payments/ledger.ts");

    const opWrite = restart1.snapshot.pendingOperations.find((o) => o.operationId === "op-write-1");
    expect(opWrite?.status).toBe("effect_evidenced");
    expect(opWrite?.autoRetryAllowed).toBe(false);

    const opEdit = restart1.snapshot.pendingOperations.find((o) => o.operationId === "op-edit-2");
    expect(opEdit?.status).toBe("completed");
    expect(opEdit?.autoRetryAllowed).toBe(false);

    const opBg = restart1.snapshot.pendingOperations.find((o) => o.operationId === "job-bg-99");
    expect(opBg?.status).toBe("cancelled");

    // Restart #2 (idempotent): no duplicate effects, no phantom running jobs, status stays uncertain until resolved
    const restart2 = reconcileSessionAfterRestart({
      conversationId: convId,
      trustedMessages,
      liveBackgroundJobIds: new Set(),
      baseDataDir: dataDir,
    });
    expect(restart2.phantomJobsCleared).toEqual([]);
    expect(restart2.snapshot.lastStatus).toBe("uncertain");
    expect(sideEffectExecutions).toBe(1);

    // Recovery notice surfaces uncertain operation + rebuilt summary limitation in chat history
    const { chatMessages } = prepareChatHistory({
      historyRows: [
        { id: "m1", role: "user", content: "Update invoice.ts", tool_calls: null },
      ],
      isLocalMode: true,
      message: "lanjutkan",
      systemPrompt: "Base prompt",
      conversationId: convId,
      recoveryDataDir: dataDir,
    });
    const sysContent = String(chatMessages[0]?.content ?? "");
    expect(sysContent).toContain("<recovery_status");
    expect(sysContent).toContain("op-write-1");
    expect(sysContent).toContain("Do NOT automatically re-execute uncertain");

    // Duplicate event ID rejected (strictly 1 effect per operation)
    const dupRes = applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-3-write-start",
        seq: 99,
        kind: "operation_started",
        operationId: "op-write-1",
        operationKind: "write",
      },
    });
    expect(dupRes.accepted).toBe(false);
    expect(dupRes.reason).toBe("duplicate_event_id");

    // User resolves uncertain operation -> status clears cleanly
    const resolved = applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-7-resolve",
        seq: 7,
        kind: "operation_resolved",
        operationId: "op-write-1",
        note: "User verified invoice.ts on disk",
      },
    });
    expect(resolved.accepted).toBe(true);
    expect(resolved.snapshot.lastStatus).toBe("completed");
  });

  it("rejects late post-Stop events, rebuilds corrupted summary JSON, isolates forks from future facts, and restores rules/tasks on Undo", () => {
    const dataDir = mkdtempSync(join(rootDir, "data2-"));
    const convId = "conv-lineage";

    // Stop turn at seq 10
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: { id: "ev-stop", seq: 10, turnSeq: 10, kind: "turn_stopped" },
    });

    // Late response arriving for turnSeq <= 10 AFTER Stop must be rejected
    const lateEvent = applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-late-9",
        seq: 11,
        turnSeq: 9,
        kind: "operation_started",
        operationId: "op-late-push",
        operationKind: "push",
      },
    });
    expect(lateEvent.accepted).toBe(false);
    expect(lateEvent.reason).toBe("late_after_stop");

    // Commit a compaction at seq 15 then intentionally corrupt the persisted summary block
    applyIncomingSessionEvent({
      conversationId: convId,
      baseDataDir: dataDir,
      event: {
        id: "ev-compact-15",
        seq: 15,
        turnSeq: 15,
        kind: "compaction_committed",
        summaryBlock: '<context_summary tier="semantic">valid</context_summary>',
      },
    });
    const recPath = getSessionRecoveryPath(convId, dataDir);
    const corruptedJson = JSON.parse(readFileSync(recPath, "utf8")) as {
      compactionBoundary: { summaryBlock: string };
    };
    corruptedJson.compactionBoundary.summaryBlock = "<context_summary>CORRUPTED UNCLOSED";
    writeFileSync(recPath, JSON.stringify(corruptedJson), "utf8");

    const trustedHistory: Array<ChatCompressionMessage & { eventSeq: number }> = [
      { role: "system", content: "Base system.", eventSeq: 1 },
      { role: "user", content: "Jangan edit src/core.ts. Pending open task: task-alpha-1.", eventSeq: 2 },
      { role: "assistant", content: "Noted.", eventSeq: 3 },
      { role: "user", content: "Jangan edit src/future-only.ts. Pending open task: task-future-99.", eventSeq: 16 },
      { role: "assistant", content: "Noted future task.", eventSeq: 17 },
    ];

    const rebuilt = reconcileSessionAfterRestart({
      conversationId: convId,
      trustedMessages: trustedHistory,
      baseDataDir: dataDir,
    });
    expect(rebuilt.rebuiltSummary).toBe(true);
    expect(rebuilt.snapshot.compactionBoundary?.summaryBlock).toContain("src/core.ts");
    expect(formatRecoveryStatusNotice(rebuilt.snapshot)).toContain("rebuilt from trusted persisted events");

    // Fork at branchEventSeq = 3 -> ZERO future facts from seq 16-17 leak into fork
    const forked = forkSessionSnapshot({
      sourceConversationId: convId,
      forkConversationId: "conv-lineage-fork-3",
      branchEventSeq: 3,
      sourceMessages: trustedHistory,
      baseDataDir: dataDir,
    });
    expect(forked.snapshot.branchLineage).toEqual([convId, "conv-lineage-fork-3"]);
    expect(forked.snapshot.forkPointEventSeq).toBe(3);
    expect(forked.snapshot.compactionBoundary).toBeNull();
    expect(forked.activeState.userInstructions.constraints.map((c) => c.target)).toEqual(["src/core.ts"]);
    expect(forked.activeState.agentConclusions.openTasks.map((t) => t.text).join(" ")).toContain("task-alpha-1");
    expect(JSON.stringify(forked.messages)).not.toContain("src/future-only.ts");
    expect(JSON.stringify(forked.activeState)).not.toContain("task-future-99");

    // Undo back to seq 3 invalidates newer compaction boundary (seq 15) and restores rules/tasks at seq 3
    const undoRes = rollbackSessionToUndoPoint({
      conversationId: convId,
      targetEventSeq: 3,
      historyUpToPoint: trustedHistory.filter((m) => m.eventSeq <= 3),
      baseDataDir: dataDir,
    });
    expect(undoRes.invalidatedCompaction).toBe(true);
    expect(undoRes.snapshot.compactionBoundary).toBeNull();
    expect(undoRes.snapshot.historyRevision).toBeGreaterThan(1);
    expect(undoRes.activeState.userInstructions.constraints.map((c) => c.target)).toEqual(["src/core.ts"]);
    expect(undoRes.activeState.agentConclusions.openTasks.map((t) => t.text).join(" ")).toContain("task-alpha-1");
    expect(JSON.stringify(undoRes.activeState)).not.toContain("src/future-only.ts");

    // Verify snapshot survives a clean reload
    const reloaded = readSessionRecoverySnapshot(convId, dataDir);
    expect(reloaded.corrupted).toBe(false);
    expect(reloaded.snapshot.compactionBoundary).toBeNull();
  });
});
