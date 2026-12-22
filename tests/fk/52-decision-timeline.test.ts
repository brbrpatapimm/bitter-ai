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
} from "@/lib/workflow/decision-timeline-store";

describe("Card 52 · Decision timeline & evidence projection (FK52A–FK52C)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let wsA: string;
  let wsB: string;
  const now = 1_798_200_000_000;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk52-"));
    dataDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "ws-a");
    wsB = path.join(tmpRoot, "ws-b");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
  });

  afterEach(() => {
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("FK52A: Shows replan, model fallback, file change, failed test, and scoped evidence links in one projection", () => {
    appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52a",
      eventId: "e1",
      kind: "replan",
      stage: "planner",
      reasonCode: "scope_expanded",
      timestampMs: now + 100,
      modelActual: "planner::fast",
      summary: "Replanned after CRLF mismatch detected in parser",
      baseDataDir: dataDir,
    });
    appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52a",
      eventId: "e2",
      kind: "model_fallback",
      stage: "executor",
      reasonCode: "rate_limited",
      timestampMs: now + 200,
      modelActual: "executor::backup",
      summary: "Fallback from primary to backup after HTTP 429",
      baseDataDir: dataDir,
    });
    appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52a",
      eventId: "e3",
      kind: "file_change",
      stage: "executor",
      reasonCode: "patch_applied",
      timestampMs: now + 300,
      modelActual: "executor::backup",
      summary: "Updated src/parser.ts to normalize CRLF",
      changedFiles: ["src/parser.ts"],
      evidenceRefs: [
        { id: "ev-diff-1", kind: "diff", label: "View diff", href: "#diff-run-52a" },
      ],
      baseDataDir: dataDir,
    });
    appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52a",
      eventId: "e4",
      kind: "test_failed",
      stage: "verify",
      reasonCode: "assertion_failed",
      timestampMs: now + 400,
      modelActual: "runner::vitest",
      summary: "Parser regression test failed on empty CRLF input",
      commandRaw: "npm run test:unit -- tests/parser.test.ts",
      evidenceRefs: [
        { id: "ev-test-1", kind: "test", label: "Test output", href: "#test-run-52a" },
      ],
      baseDataDir: dataDir,
    });

    const snap = getDecisionTimelineSnapshot({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52a",
      baseDataDir: dataDir,
    });
    expect(snap.events.map((e) => e.kind)).toEqual([
      "replan",
      "model_fallback",
      "file_change",
      "test_failed",
    ]);
    expect(snap.summary.firstFailureCause).toContain("empty CRLF input");
    expect(snap.summary.lastSuccessfulStep).toContain("src/parser.ts");
    expect(snap.events[2].evidenceRefs[0].kind).toBe("diff");
    expect(snap.events[3].evidenceRefs[0].kind).toBe("test");
    expect(snap.events[3].commandFiltered).toContain("tests/parser.test.ts");

    // Scope isolation: wsB cannot read wsA timeline
    const otherWs = getDecisionTimelineSnapshot({
      ownerId: "owner-1",
      workspaceRoot: wsB,
      runId: "run-52a",
      baseDataDir: dataDir,
    });
    expect(otherWs.events).toEqual([]);
  });

  test("FK52B: Duplicate IDs, out-of-order events, terminal resurrection attempts, and sensitive fixture logs never add fake steps or leak secrets", () => {
    const first = appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52b",
      eventId: "evt-1",
      kind: "stage",
      stage: "executor",
      reasonCode: "started",
      timestampMs: now + 100,
      summary: "Called API with api_key=sk-DUMMYSECRET99887766 and Bearer abcdefghij123456",
      commandRaw: "curl https://example.invalid -H Authorization",
      baseDataDir: dataDir,
    });
    expect(first.ok).toBe(true);
    expect(first.duplicate).toBe(false);

    // Duplicate eventId ignored
    const dup = appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52b",
      eventId: "evt-1",
      kind: "stage",
      stage: "executor",
      reasonCode: "started",
      timestampMs: now + 110,
      summary: "Duplicate retry",
      baseDataDir: dataDir,
    });
    expect(dup.duplicate).toBe(true);

    // Mark terminal failed on attempt 1
    appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52b",
      eventId: "evt-term",
      attempt: 1,
      kind: "failed",
      stage: "verify",
      reasonCode: "exit_1",
      timestampMs: now + 200,
      summary: "Verification failed with password=supersecretfixture",
      baseDataDir: dataDir,
    });

    // Stale non-terminal progress on attempt 1 rejected after terminal state
    const revive = appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52b",
      eventId: "evt-stale-revive",
      attempt: 1,
      kind: "progress",
      stage: "executor",
      reasonCode: "late_heartbeat",
      timestampMs: now + 250,
      summary: "Late stale heartbeat",
      baseDataDir: dataDir,
    });
    expect(revive.ok).toBe(false);
    expect(revive.rejectedTerminal).toBe(true);

    // New resumed attempt (attempt 2) IS allowed
    const resumed = appendDecisionTimelineEvent({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52b",
      eventId: "evt-attempt2",
      attempt: 2,
      kind: "stage",
      stage: "executor",
      reasonCode: "resumed",
      timestampMs: now + 300,
      summary: "Resumed attempt 2 after user retry",
      baseDataDir: dataDir,
    });
    expect(resumed.ok).toBe(true);

    const snap = getDecisionTimelineSnapshot({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52b",
      baseDataDir: dataDir,
    });
    expect(snap.events.map((e) => e.eventId)).toEqual(["evt-1", "evt-term", "evt-attempt2"]);
    expect(snap.events[0].commandFiltered).toBe("[filtered command]");

    const exported = JSON.stringify(exportSanitizedTimeline(snap));
    expect(exported).not.toContain("sk-DUMMYSECRET99887766");
    expect(exported).not.toContain("abcdefghij123456");
    expect(exported).not.toContain("supersecretfixture");
    expect(exported).toContain("[REDACTED]");

    // Out-of-order incoming event merged in client gap sync is dropped cleanly
    const synced = applyTimelineGapSync({
      runId: "run-52b",
      workspaceId: snap.workspaceId,
      existing: snap.events,
      incoming: [
        { ...snap.events[0], eventId: "evt-late-out-of-order", serverSeq: 1, attempt: 1 },
        { ...snap.events[0] }, // duplicate
      ],
    });
    expect(synced.events.map((e) => e.eventId)).toEqual(["evt-1", "evt-term", "evt-attempt2"]);
    expect(synced.droppedCount).toBe(2);
  });

  test("FK52C: Disconnect at step 4 and reconnect via cursor yields exact server order matching sanitized export", () => {
    for (let i = 1; i <= 6; i += 1) {
      appendDecisionTimelineEvent({
        ownerId: "owner-1",
        workspaceRoot: wsA,
        runId: "run-52c",
        eventId: `step-${i}`,
        kind: i === 6 ? "completed" : i === 4 ? "file_change" : "progress",
        stage: i <= 4 ? "build" : "verify",
        reasonCode: `step_${i}`,
        timestampMs: now + i * 100,
        summary: `Step ${i} executed`,
        baseDataDir: dataDir,
      });
    }

    // Client originally received steps 1..4 before disconnecting
    const fullServer = getDecisionTimelineSnapshot({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52c",
      baseDataDir: dataDir,
    });
    const beforeDisconnect = applyTimelineGapSync({
      runId: "run-52c",
      workspaceId: fullServer.workspaceId,
      existing: [],
      incoming: fullServer.events.slice(0, 4),
    });
    expect(beforeDisconnect.lastCursor).toBe(4);

    // Reconnect fetches gap after cursor=4
    const gap = getDecisionTimelineSnapshot({
      ownerId: "owner-1",
      workspaceRoot: wsA,
      runId: "run-52c",
      afterSeq: beforeDisconnect.lastCursor,
      baseDataDir: dataDir,
    });
    expect(gap.events.map((e) => e.eventId)).toEqual(["step-5", "step-6"]);

    const reconnected = applyTimelineGapSync({
      runId: "run-52c",
      workspaceId: fullServer.workspaceId,
      existing: beforeDisconnect.events,
      incoming: gap.events,
    });

    // Order in UI projection and sanitized export is identical to full server snapshot
    expect(reconnected.events.map((e) => e.serverSeq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(exportSanitizedTimeline(reconnected)).toEqual(exportSanitizedTimeline(fullServer));
  });
});
