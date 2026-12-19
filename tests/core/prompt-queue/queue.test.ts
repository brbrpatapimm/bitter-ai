import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("prompt-queue: FIFO, normal auto-send, pause on error/abort/stuck/loop/approval/verify-fail, 10-item cap & SQLite recovery", async () => {
  const pq = (await import(
    "@/lib/prompt-queue"
  )) as typeof import("@/lib/prompt-queue");
  const pqStore = (await import(
    "@/lib/prompt-queue-store"
  )) as typeof import("@/lib/prompt-queue-store");
  const cpMod = (await import(
    "@/lib/checkpoints"
  )) as typeof import("@/lib/checkpoints");

  // 1. FIFO ordering + sequential 3-prompt dispatch on normal turn completion
  let qState = pq.createEmptyPromptQueueState();
  for (const [idx, text] of ["First queued task", "Second queued task", "Third queued task"].entries()) {
    const enq = pq.enqueuePromptItem(qState, {
      id: `pq_fifo_${idx + 1}`,
      conversationId: "conv-fifo",
      prompt: text,
    });
    assert.equal(enq.ok, true);
    if (enq.ok) qState = enq.state;
  }
  assert.equal(qState.items.length, 3);
  assert.equal(qState.mode, "active");

  const dispatched: string[] = [];
  for (let i = 0;i < 3;i++) {
    const stepRes = pq.transitionQueueOnTurnEnd(qState, pq.evaluateTurnOutcome({}));
    assert.ok(stepRes.dispatchItem, `Turn ${i + 1} should auto-dispatch next FIFO prompt`);
    dispatched.push(stepRes.dispatchItem!.prompt);
    qState = stepRes.state;
  }
  assert.deepEqual(dispatched, ["First queued task", "Second queued task", "Third queued task"]);
  assert.equal(qState.mode, "idle");
  assert.equal(qState.items.length, 0);

  // 2. Pause on EVERY abnormal condition (error, abort, stuck, loop_breaker, awaiting_approval, verification_failed)
  const pauseCases: Array<{
    signals: Parameters<typeof pq.evaluateTurnOutcome>[0];
    expectedReason: string;
  }> = [
      { signals: { errored: true, errorDetail: "502 upstream" }, expectedReason: "error" },
      { signals: { aborted: true }, expectedReason: "aborted" },
      { signals: { stuckDetected: true }, expectedReason: "stuck" },
      { signals: { loopBreakerTriggered: true }, expectedReason: "loop_breaker" },
      { signals: { awaitingApproval: true }, expectedReason: "awaiting_approval" },
      { signals: { verificationFailed: true }, expectedReason: "verification_failed" },
    ];
  for (const tc of pauseCases) {
    const seeded = pq.enqueuePromptItem(pq.createEmptyPromptQueueState(), {
      id: `pq_${tc.expectedReason}`,
      conversationId: "conv-pause",
      prompt: "Follow-up task",
    });
    assert.equal(seeded.ok, true);
    if (!seeded.ok) continue;
    const outcome = pq.evaluateTurnOutcome(tc.signals);
    assert.equal(outcome.normal, false);
    assert.equal(outcome.pauseReason, tc.expectedReason);
    const trans = pq.transitionQueueOnTurnEnd(seeded.state, outcome);
    assert.equal(trans.dispatchItem, null, `Must NOT auto-send on ${tc.expectedReason}`);
    assert.equal(trans.state.mode, "paused");
    assert.equal(trans.state.pauseReason, tc.expectedReason);
    assert.equal(trans.state.items.length, 1);

    // Resume when idle dispatches cleanly
    const resumed = pq.resumePromptQueue(trans.state, false);
    assert.equal(resumed.dispatchItem?.prompt, "Follow-up task");
    assert.equal(resumed.state.mode, "idle");
  }

  // 3. Edit, drag-reorder, remove, clear & 10-item cap in state machine
  let capState = pq.createEmptyPromptQueueState();
  for (let i = 1;i <= pq.MAX_PROMPT_QUEUE_ITEMS;i++) {
    const r = pq.enqueuePromptItem(capState, {
      id: `pq_cap_${i}`,
      conversationId: "conv-cap",
      prompt: `Task ${i}`,
    });
    assert.equal(r.ok, true);
    if (r.ok) capState = r.state;
  }
  const overflow = pq.enqueuePromptItem(capState, {
    id: "pq_cap_11",
    conversationId: "conv-cap",
    prompt: "Task 11",
  });
  assert.equal(overflow.ok, false, "11th queued item must be rejected");

  const edited = pq.editPromptQueueItem(capState, "pq_cap_2", "Task 2 edited");
  assert.equal(edited.ok, true);
  if (edited.ok) capState = edited.state;
  assert.equal(capState.items[1].prompt, "Task 2 edited");

  capState = pq.reorderPromptQueueItems(capState, 2, 0);
  assert.equal(capState.items[0].id, "pq_cap_3");
  assert.equal(capState.items[0].position, 0);

  capState = pq.removePromptQueueItem(capState, "pq_cap_3");
  assert.equal(capState.items.length, 9);
  assert.equal(pq.clearPromptQueueState().items.length, 0);

  // 4. SQLite persistence, server-side 10-item cap, reorder & restart recovery (starts paused!)
  const tmpQueueDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-pqueue-"));
  try {
    const convId = "11111111-2222-4333-8444-555555555555";
    for (let i = 1;i <= 10;i++) {
      const dbEnq = pqStore.enqueuePromptInDb(
        { id: `db_q_${i}`, conversationId: convId, prompt: `Persisted prompt ${i}` },
        tmpQueueDir
      );
      assert.equal(dbEnq.ok, true);
    }
    const db11 = pqStore.enqueuePromptInDb(
      { id: "db_q_11", conversationId: convId, prompt: "Overflow prompt" },
      tmpQueueDir
    );
    assert.equal(db11.ok, false);
    if (!db11.ok) assert.equal(db11.status, 409);

    // Simulate orphaned "sending" row right before app crash/restart
    assert.equal(pqStore.setQueuedPromptStatusInDb(convId, "db_q_1", "sending", tmpQueueDir), true);
    pqStore.closePromptQueueDb(tmpQueueDir);

    // Reopen fresh DB after simulated restart -> recovers orphaned "sending" back to "pending" in FIFO order
    const recoveredRows = pqStore.recoverPromptQueueAfterRestartInDb(convId, tmpQueueDir);
    assert.equal(recoveredRows.length, 10);
    assert.equal(recoveredRows[0].id, "db_q_1");
    assert.equal(recoveredRows[0].status, "pending");

    const restoredState = pq.restorePromptQueueOnStartup(recoveredRows);
    assert.equal(restoredState.mode, "paused", "Restored queue MUST start in paused mode");
    assert.equal(restoredState.pauseReason, "restored");
    assert.equal(restoredState.items.length, 10);

    // Per-item checkpoint anchor creation
    const cpRes = await cpMod.ensureTurnCheckpoint({
      checkpointId: "cp_q_test_1234",
      cwd: tmpQueueDir,
      label: "Queued prompt: Persisted prompt 1",
      baseDataDir: tmpQueueDir,
    });
    assert.equal(cpRes.created, true);
    pqStore.closePromptQueueDb(tmpQueueDir);
  } finally {
    fs.rmSync(tmpQueueDir, { recursive: true, force: true });
  }

  // 5. Security & UI contract verification
  const queueApiSrc = fs.readFileSync(path.resolve(root, "app/api/prompt-queue/route.ts"), "utf8");
  const chatRouteSrc = readChatSource("turn-user-context.ts", "prepare-queue-turn.ts", "persist-final-turn.ts", "execute-step-tools.ts", "step-limits.ts");
  const crownSrc = fs.readFileSync(path.resolve(root, "components/app/prompt-queue-crown.tsx"), "utf8");
  const chatPaneSrc = [
    "components/app/chat/message-item.tsx",
    "components/app/chat/chat-composer.tsx",
    "components/app/chat/use-chat-composer.ts",
  ].map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8")).join("\n");
  assert.ok(queueApiSrc.includes("isLocalDesktopRuntime()") && queueApiSrc.includes("verifyConversationOwnership"));
  assert.ok(chatRouteSrc.includes("QUEUED_PROMPT_INTERNAL_NOTE") && chatRouteSrc.includes("ensureTurnCheckpoint(") && chatRouteSrc.includes("turnOutcome"));
  assert.ok(
    chatRouteSrc.includes("isSoftContextDedupe") &&
    chatRouteSrc.includes("isSoftPacingBudget") &&
    chatRouteSrc.includes("exitedByLoopBreaker") &&
    chatRouteSrc.includes("effectiveLoopBreakerTriggered") &&
    chatRouteSrc.includes("effectiveStuckDetected") &&
    chatRouteSrc.includes('!i.id.startsWith("ask_auto_")')
  );
  assert.ok(crownSrc.includes("queued") && crownSrc.includes("Clear queue") && crownSrc.includes("Send now") && crownSrc.includes("Resume") && crownSrc.includes("Add prompt to queue") && crownSrc.includes("Type queued prompt...") && !crownSrc.includes("GripVertical"));
  assert.ok(chatPaneSrc.includes("<span>Prompt Queue</span>") && chatPaneSrc.includes("<PromptQueueCrown") && chatPaneSrc.includes("openBlankQueueInput"));
  // Composer input must clear synchronously BEFORE awaiting onSendMessage so the prompt never stays stuck during streaming
  const submitIdx = chatPaneSrc.indexOf("const handleSubmit =");
  const submitSlice = chatPaneSrc.slice(submitIdx, submitIdx + 1800);
  assert.ok(
    submitSlice.indexOf('setInput("")') > 0 &&
    submitSlice.indexOf("await onSendMessage(") > submitSlice.indexOf('setInput("")'),
    "handleSubmit must clear input before awaiting onSendMessage"
  );
});
