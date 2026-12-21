import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimScheduleOccurrence,
  closeSchedulerDb,
  evaluateScheduleDue,
  formatZonedTimestamp,
  listScheduleOccurrences,
  previewUpcomingRuns,
  SCHEDULE_RUNTIME_SCOPE,
} from "@/lib/automations/scheduler-engine";
import {
  applyMonotonicBoardEvent,
  canAccessBoardEvidence,
  maskBoardSensitiveText,
  projectAgentBoardCards,
} from "@/lib/workflow/board-projection";
import type { EngineeringTaskData, WorkflowRunData } from "@/lib/types";

let tempDataDir = "";

vi.mock("@/lib/mcp-store", () => ({
  getBitterDataDir: () => tempDataDir,
}));
vi.mock("@/lib/auth", () => ({
  resolveAuth: vi.fn(async () => ({ userId: "owner-1", email: "local@bitter.invalid" })),
}));
vi.mock("@/lib/local-fs", () => ({
  isLocalDesktopRuntime: () => true,
}));

beforeEach(() => {
  tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-card20-"));
});

afterEach(() => {
  closeSchedulerDb(tempDataDir);
  try {
    fs.rmSync(tempDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // ignore Windows WAL cleanup lag
  }
});

describe("Card 20: Scheduler ownership, timezone/DST, dedup, and live Agent Board", () => {
  it("keeps GET /api/automations?tick=1 strictly read-only and deduplicates concurrent POST ticks across two tabs", async () => {
    const { GET, POST } = await import("@/app/api/automations/route");
    const { createAutomation } = await import("@/lib/automations-store");

    const anchor = Date.parse("2026-01-15T00:00:00.000Z");
    const created = createAutomation({
      name: "Fixture Scheduled Check",
      prompt: "Check repo health",
      intervalMinutes: 60,
      timezone: "Asia/Jakarta",
      missedRunPolicy: "catch_up_one",
      createdAt: new Date(anchor).toISOString(),
    });

    // GET ?tick=1 MUST NOT execute due automations (read-only list only)
    const getRes = await GET(new Request("http://localhost/api/automations?tick=1"));
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      automations: Array<{ id: string; runCount: number }>;
      ranIds: string[];
      runtimeScope: string;
    };
    expect(getJson.ranIds).toEqual([]);
    expect(getJson.runtimeScope).toBe(SCHEDULE_RUNTIME_SCOPE);
    expect(getJson.automations.find((a) => a.id === created.id)?.runCount).toBe(0);

    // Two tabs calling explicit POST action='tick' at the same due time produce strictly ONE execution
    const dueTime = anchor + 60 * 60_000;
    const req1 = new Request("http://localhost/api/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "tick", nowMs: dueTime, dryRun: true }),
    });
    const req2 = new Request("http://localhost/api/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "tick", nowMs: dueTime, dryRun: true }),
    });
    const r1 = (await (await POST(req1)).json()) as { ranIds: string[]; skippedDuplicateIds: string[] };
    const r2 = (await (await POST(req2)).json()) as { ranIds: string[]; skippedDuplicateIds: string[] };

    expect(r1.ranIds).toEqual([created.id]);
    expect(r2.ranIds).toEqual([]);
    expect(listScheduleOccurrences(created.id, tempDataDir)).toHaveLength(1);
  });

  it("handles timezone/DST transitions, bounded missed-run catch-up, approval gating, and immutable running job permissions", () => {
    // America/New_York spring-forward DST transition on 2026-03-08 (EST GMT-5 -> EDT GMT-4)
    const beforeDst = Date.parse("2026-03-08T06:30:00.000Z"); // 01:30 EST (-05:00)
    const afterDst = Date.parse("2026-03-08T07:30:00.000Z"); // 03:30 EDT (-04:00)
    const beforeFmt = formatZonedTimestamp(beforeDst, "America/New_York");
    const afterFmt = formatZonedTimestamp(afterDst, "America/New_York");
    expect(beforeFmt).toContain("GMT-5");
    expect(afterFmt).toContain("GMT-4");

    // Asia/Jakarta fixed +07:00
    expect(formatZonedTimestamp(beforeDst, "Asia/Jakarta")).toContain("GMT+7");

    // Missed runs: 5 slots elapsed -> catch_up_one returns AT MOST 1 slot (no unbounded backlog)
    const schedule = {
      id: "sched-dst",
      intervalMinutes: 60,
      timezone: "America/New_York",
      enabled: true,
      paused: false,
      createdAt: "2026-03-08T00:00:00.000Z",
      lastRunAt: null,
      missedRunPolicy: "catch_up_one" as const,
      requiresApproval: true,
      allowedTools: ["read_file"],
      workspaceCwd: "/fixture/ws-a",
    };
    const fiveHoursLater = Date.parse("2026-03-08T05:30:00.000Z");
    const evalCatchUp = evaluateScheduleDue({ schedule, nowMs: fiveHoursLater });
    expect(evalCatchUp.dueOccurrenceIso).toBe("2026-03-08T05:00:00.000Z");
    expect(evalCatchUp.missedSlotsCount).toBe(4);

    // Skip policy skips stale missed slots outside grace window
    const evalSkip = evaluateScheduleDue({
      schedule: { ...schedule, missedRunPolicy: "skip" },
      nowMs: fiveHoursLater,
    });
    expect(evalSkip.dueOccurrenceIso).toBeNull();

    // Preview shows upcoming runs in target timezone
    const previews = previewUpcomingRuns({ schedule, nowMs: fiveHoursLater, count: 3 });
    expect(previews).toHaveLength(3);
    expect(previews[0].localFormatted).toContain("America/New_York");

    // Claiming an approval-required schedule starts in 'awaiting_approval' and pins permissions
    const claim1 = claimScheduleOccurrence({
      schedule,
      ownerId: "owner-1",
      scheduledForIso: evalCatchUp.dueOccurrenceIso!,
      nowMs: fiveHoursLater,
      baseDataDir: tempDataDir,
    });
    expect(claim1.claimed).toBe(true);
    expect(claim1.occurrence.state).toBe("awaiting_approval");
    expect(claim1.occurrence.permissionSnapshot.allowedTools).toEqual(["read_file"]);

    // Second worker trying the same occurrence gets deduplicated even if schedule config was edited
    const editedSchedule = { ...schedule, allowedTools: ["read_file", "run_shell"] };
    const claim2 = claimScheduleOccurrence({
      schedule: editedSchedule,
      ownerId: "owner-1",
      scheduledForIso: evalCatchUp.dueOccurrenceIso!,
      nowMs: fiveHoursLater + 100,
      baseDataDir: tempDataDir,
    });
    expect(claim2.claimed).toBe(false);
    // Running/waiting job keeps original pinned permissions, NOT the mutated schedule permissions
    expect(claim2.occurrence.permissionSnapshot.allowedTools).toEqual(["read_file"]);
  });

  it("projects live board cards with monotonic event ordering, secret masking, and workspace-scoped evidence", () => {
    const tasks: EngineeringTaskData[] = [
      {
        id: "t-1",
        workspaceId: "ws-A",
        title: "Fix parser token sk-1234567890abcdef",
        description: "Auth header Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
        status: "in_review",
        priority: "p0",
        workflowPreset: "build_review_verify",
        activeRunId: "run-A",
        linkedConversationId: null,
        tags: [],
        position: 0,
        createdAt: 1000,
        updatedAt: 2000,
      },
      {
        id: "t-foreign",
        workspaceId: "ws-B",
        title: "Secret foreign workspace task",
        description: "Must not leak to ws-A",
        status: "in_progress",
        priority: "p1",
        workflowPreset: "build_review_verify",
        activeRunId: "run-B",
        linkedConversationId: null,
        tags: [],
        position: 1,
        createdAt: 1000,
        updatedAt: 2000,
      },
    ];

    const runs: WorkflowRunData[] = [
      {
        id: "run-A",
        taskId: "t-1",
        workspaceId: "ws-A",
        workspaceName: "Alpha",
        workspaceCwd: "/ws-a",
        title: "Fix parser",
        prompt: "Fix parser",
        preset: "build_review_verify",
        autonomy: "semi_auto",
        model: "mock-smart-v2",
        status: "awaiting_approval",
        currentStage: "merge_gate",
        worktreePath: null,
        worktreeBranch: null,
        targetBranch: "refs/heads/main",
        changedFiles: ["src/parser.ts"],
        diffPreview: "+fix",
        reviewSummary: "Verified clean",
        reviewFindings: [],
        autoFixRounds: 1,
        verifyStatus: "passed",
        verifyCommand: "npm test",
        verifyOutput: "ok",
        error: null,
        startedAt: 1000,
        updatedAt: 3000,
        finishedAt: 3000,
        stages: [
          {
            id: "s1",
            runId: "run-A",
            stageIndex: 0,
            stageKey: "review",
            role: "Independent Review",
            status: "done",
            modelUsed: "mock-reviewer-v1",
            stepsCount: 2,
          },
        ],
      },
      {
        id: "run-B",
        taskId: "t-foreign",
        workspaceId: "ws-B",
        workspaceName: "Beta",
        workspaceCwd: "/ws-b",
        title: "Foreign run",
        prompt: "Foreign",
        preset: "build_review_verify",
        autonomy: "semi_auto",
        model: null,
        status: "running",
        currentStage: "implement",
        worktreePath: null,
        worktreeBranch: null,
        targetBranch: null,
        changedFiles: ["secret.ts"],
        diffPreview: null,
        reviewSummary: null,
        reviewFindings: [],
        autoFixRounds: 0,
        verifyStatus: "pending",
        verifyCommand: null,
        verifyOutput: null,
        error: null,
        startedAt: 1000,
        updatedAt: 3000,
        finishedAt: null,
        stages: [],
      },
    ];

    const cards = projectAgentBoardCards({ workspaceId: "ws-A", tasks, runs });
    expect(cards).toHaveLength(1);
    const card = cards[0];
    expect(card.column).toBe("awaiting_decision");
    expect(card.modelActual).toBe("mock-reviewer-v1");
    expect(card.attempt).toBe(2);
    expect(card.title).not.toContain("sk-1234567890abcdef");
    expect(card.title).toContain("[REDACTED]");
    expect(maskBoardSensitiveText("token=ghp_abcdefghijklmno12345")).not.toContain("ghp_");

    // Workspace-scoped evidence access check
    expect(canAccessBoardEvidence({ evidence: card.evidenceLinks[0], activeWorkspaceId: "ws-A" })).toBe(true);
    expect(canAccessBoardEvidence({ evidence: card.evidenceLinks[0], activeWorkspaceId: "ws-B" })).toBe(false);

    // Monotonic event ordering: terminal 'done' cannot regress to 'running', duplicate seq ignored
    const toDone = applyMonotonicBoardEvent(card, {
      cardId: card.id,
      seq: 4000,
      column: "done",
      lastProgressAt: 4000,
    });
    expect(toDone.applied).toBe(true);
    expect(toDone.card.column).toBe("done");

    const dup = applyMonotonicBoardEvent(toDone.card, {
      cardId: card.id,
      seq: 4000,
      column: "done",
      lastProgressAt: 4000,
    });
    expect(dup.applied).toBe(false);

    const regress = applyMonotonicBoardEvent(toDone.card, {
      cardId: card.id,
      seq: 5000,
      column: "running",
      lastProgressAt: 5000,
    });
    expect(regress.applied).toBe(false);
    expect(regress.card.column).toBe("done");
  });
});
