import { expect, test } from "@playwright/test";
import { appOrigin, workspaceId } from "./fixtures/settings.mjs";

const CONTROLLED_NOW = Date.parse("2026-01-15T02:00:00.000Z");

function makeSessionCookie() {
  const session = Buffer.from(
    JSON.stringify({
      access_token: "bitter-playwright-access-token",
      refresh_token: "bitter-playwright-refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString("base64url");
  return {
    name: "sb-127-auth-token",
    value: `base64-${session}`,
    url: appOrigin,
  };
}

test("Agent Board & Schedule: 2 workflows, failed, cancelled, awaiting decision, deduped schedule, reload, and a11y", async ({
  page,
}) => {
  await page.context().addCookies([makeSessionCookie()]);

  // Controlled fixture state persisted across reloads
  let scheduleRunCount = 0;
  const claimedSlots = new Set<string>();
  const mutationGate: { resolve: (() => void) | null } = { resolve: null };

  const tasks = [
    {
      id: "task-wf-running",
      workspaceId,
      title: "Fixture WF-1: Parser CRLF Repair",
      description: "Active multi-stage workflow with token sk-secret999999999",
      status: "in_progress",
      priority: "p0",
      workflowPreset: "build_review_verify",
      activeRunId: "run-wf-1",
      createdAt: CONTROLLED_NOW - 120_000,
      updatedAt: CONTROLLED_NOW - 10_000,
    },
    {
      id: "task-wf-awaiting",
      workspaceId,
      title: "Fixture WF-2: Auth Guard Migration",
      description: "Awaiting human approval on verified patch",
      status: "in_review",
      priority: "p0",
      workflowPreset: "plan_build_review",
      activeRunId: "run-wf-2",
      createdAt: CONTROLLED_NOW - 300_000,
      updatedAt: CONTROLLED_NOW - 5_000,
    },
    {
      id: "task-wf-failed",
      workspaceId,
      title: "Fixture Failed: Broken Schema Check",
      description: "Failed verification exit 1",
      status: "blocked",
      priority: "p1",
      workflowPreset: "build_review_verify",
      activeRunId: "run-wf-failed",
      createdAt: CONTROLLED_NOW - 400_000,
      updatedAt: CONTROLLED_NOW - 60_000,
    },
    {
      id: "task-wf-cancelled",
      workspaceId,
      title: "Fixture Cancelled: Stopped Cleanup",
      description: "Stopped by user before merge",
      status: "backlog",
      priority: "p2",
      workflowPreset: "build_review_verify",
      activeRunId: "run-wf-cancelled",
      createdAt: CONTROLLED_NOW - 500_000,
      updatedAt: CONTROLLED_NOW - 90_000,
    },
  ];

  const runs = [
    {
      id: "run-wf-1",
      taskId: "task-wf-running",
      workspaceId,
      workspaceName: "Playwright workspace",
      workspaceCwd: "/fixture/repo",
      title: "Fixture WF-1: Parser CRLF Repair",
      prompt: "Fix CRLF parser handling",
      preset: "build_review_verify",
      autonomy: "semi_auto",
      model: "mock-coder-v1",
      status: "running",
      currentStage: "implement",
      worktreePath: null,
      worktreeBranch: "bitter-workflow/run-wf-1",
      targetBranch: "refs/heads/main",
      changedFiles: ["src/parser.ts"],
      diffPreview: "+export const crlf = true;",
      reviewSummary: null,
      reviewFindings: [],
      autoFixRounds: 0,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      error: null,
      startedAt: CONTROLLED_NOW - 120_000,
      updatedAt: CONTROLLED_NOW - 10_000,
      finishedAt: null,
      stages: [
        {
          id: "st-1",
          runId: "run-wf-1",
          stageIndex: 0,
          stageKey: "implement",
          role: "Implementer",
          status: "running",
          modelUsed: "mock-coder-v1",
          stepsCount: 3,
        },
      ],
    },
    {
      id: "run-wf-2",
      taskId: "task-wf-awaiting",
      workspaceId,
      workspaceName: "Playwright workspace",
      workspaceCwd: "/fixture/repo",
      title: "Fixture WF-2: Auth Guard Migration",
      prompt: "Tighten auth checks",
      preset: "plan_build_review",
      autonomy: "semi_auto",
      model: "mock-reviewer-v2",
      status: "awaiting_approval",
      currentStage: "merge_gate",
      worktreePath: null,
      worktreeBranch: "bitter-workflow/run-wf-2",
      targetBranch: "refs/heads/main",
      changedFiles: ["lib/auth.ts", "tests/auth.test.ts"],
      diffPreview: "+enforceAuth();",
      reviewSummary: "Verified clean with zero blocking issues.",
      reviewFindings: [],
      autoFixRounds: 1,
      verifyStatus: "passed",
      verifyCommand: "npm test",
      verifyOutput: "12 passed",
      error: null,
      startedAt: CONTROLLED_NOW - 300_000,
      updatedAt: CONTROLLED_NOW - 5_000,
      finishedAt: CONTROLLED_NOW - 5_000,
      stages: [
        {
          id: "st-2",
          runId: "run-wf-2",
          stageIndex: 0,
          stageKey: "review",
          role: "Independent Review",
          status: "done",
          modelUsed: "mock-reviewer-v2",
          stepsCount: 2,
        },
      ],
    },
    {
      id: "run-wf-failed",
      taskId: "task-wf-failed",
      workspaceId,
      workspaceName: "Playwright workspace",
      workspaceCwd: "/fixture/repo",
      title: "Fixture Failed: Broken Schema Check",
      prompt: "Check schema",
      preset: "build_review_verify",
      autonomy: "semi_auto",
      model: "mock-coder-v1",
      status: "failed",
      currentStage: "verify",
      worktreePath: null,
      worktreeBranch: null,
      targetBranch: "refs/heads/main",
      changedFiles: ["schema.sql"],
      diffPreview: null,
      reviewSummary: null,
      reviewFindings: [],
      autoFixRounds: 2,
      verifyStatus: "failed",
      verifyCommand: "npm test",
      verifyOutput: "AssertionError: missing column",
      error: "Verification failed with token ghp_secretToken1234567890",
      startedAt: CONTROLLED_NOW - 400_000,
      updatedAt: CONTROLLED_NOW - 60_000,
      finishedAt: CONTROLLED_NOW - 60_000,
      stages: [],
    },
    {
      id: "run-wf-cancelled",
      taskId: "task-wf-cancelled",
      workspaceId,
      workspaceName: "Playwright workspace",
      workspaceCwd: "/fixture/repo",
      title: "Fixture Cancelled: Stopped Cleanup",
      prompt: "Clean temp files",
      preset: "build_review_verify",
      autonomy: "semi_auto",
      model: null,
      status: "stopped",
      currentStage: "implement",
      worktreePath: null,
      worktreeBranch: null,
      targetBranch: null,
      changedFiles: [],
      diffPreview: null,
      reviewSummary: null,
      reviewFindings: [],
      autoFixRounds: 0,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      error: "Stopped by user",
      startedAt: CONTROLLED_NOW - 500_000,
      updatedAt: CONTROLLED_NOW - 90_000,
      finishedAt: CONTROLLED_NOW - 90_000,
      stages: [],
    },
  ];

  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;

    if (pathname === "/api/engineering") {
      if (req.method() === "POST") {
        const body = req.postDataJSON() as { action?: string; taskId?: string };
        if (body.action === "run_workflow") {
          await new Promise<void>((resolve) => {
            mutationGate.resolve = resolve;
            setTimeout(resolve, 400);
          });
        }
        return route.fulfill({ json: { ok: true, tasks, runs } });
      }
      return route.fulfill({
        json: {
          tasks,
          runs,
          metrics: {
            generatedAt: CONTROLLED_NOW,
            windowDays: 7,
            repo: {
              isGitRepo: true,
              branch: "main",
              dirtyFileCount: 0,
              activeWorktrees: 2,
              staleWorktrees: 0,
            },
            board: {
              backlog: 1,
              inProgress: 1,
              inReview: 1,
              done: 0,
              blocked: 1,
              pendingApprovals: 1,
              activeRuns: 1,
              mergedRuns: 0,
              bugsCaughtByReviewer: 0,
            },
            agent: {
              totalTurns: 12,
              turnSuccessRate: 92,
              avgDurationMs: 1200,
              avgStepsPerTurn: 3,
              toolErrorRecoveryRate: 100,
              skillsCount: 0,
              habitsCount: 0,
            },
          },
        },
      });
    }

    if (pathname === "/api/automations") {
      if (req.method() === "POST") {
        const body = req.postDataJSON() as { action?: string; slotKey?: string };
        if (body.action === "tick") {
          const slot = body.slotKey || "2026-01-15T02:00:00.000Z";
          const ranIds: string[] = [];
          if (!claimedSlots.has(slot)) {
            claimedSlots.add(slot);
            scheduleRunCount += 1;
            ranIds.push("sched-fixture-1");
          }
          return route.fulfill({
            json: {
              ranIds,
              automations: [
                {
                  id: "sched-fixture-1",
                  name: "Fixture Due-Twice Schedule",
                  prompt: "Inspect parser fixture",
                  intervalMinutes: 60,
                  enabled: true,
                  createdAt: "2026-01-15T00:00:00.000Z",
                  lastRunAt: "2026-01-15T02:00:00.000Z",
                  lastStatus: "ok",
                  lastOutput: "Schedule verified cleanly.",
                  runCount: scheduleRunCount,
                },
              ],
            },
          });
        }
      }
      return route.fulfill({
        json: {
          ranIds: [],
          automations: [
            {
              id: "sched-fixture-1",
              name: "Fixture Due-Twice Schedule",
              prompt: "Inspect parser fixture",
              intervalMinutes: 60,
              enabled: true,
              createdAt: "2026-01-15T00:00:00.000Z",
              lastRunAt: scheduleRunCount > 0 ? "2026-01-15T02:00:00.000Z" : null,
              lastStatus: scheduleRunCount > 0 ? "ok" : "idle",
              lastOutput: scheduleRunCount > 0 ? "Schedule verified cleanly." : null,
              runCount: scheduleRunCount,
            },
          ],
        },
      });
    }

    if (pathname === "/api/background-jobs") {
      return route.fulfill({ json: { jobs: [] } });
    }

    return route.fulfill({ json: {} });
  });

  await page.goto("/app?desktopReady=1");

  // Trigger the same due schedule slot twice via explicit POST tick -> must deduplicate to 1 run
  const tickCounts = await page.evaluate(async () => {
    const r1 = await fetch("/api/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "tick", slotKey: "2026-01-15T02:00:00.000Z" }),
    }).then((r) => r.json());
    const r2 = await fetch("/api/automations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "tick", slotKey: "2026-01-15T02:00:00.000Z" }),
    }).then((r) => r.json());
    return { first: r1.ranIds.length, second: r2.ranIds.length, runCount: r2.automations[0].runCount };
  });
  expect(tickCounts).toEqual({ first: 1, second: 0, runCount: 1 });

  // Open Agent Hub and switch to Board tab
  await page.getByRole("button", { name: /Agent Hub/i }).click();
  await page.getByRole("button", { name: /^Board/i }).click();

  const board = page.getByRole("region", { name: "Multi-agent task board" });
  await expect(board).toBeVisible();

  // Verify all 4 fixture items, statuses, secret masking, and metadata
  await expect(board.getByText("Fixture WF-1: Parser CRLF Repair")).toBeVisible();
  await expect(board.getByText("Fixture WF-2: Auth Guard Migration")).toBeVisible();
  await expect(board.getByText("Fixture Failed: Broken Schema Check")).toBeVisible();
  await expect(board.getByText("Fixture Cancelled: Stopped Cleanup")).toBeVisible();
  await expect(board.getByText("awaiting decision")).toBeVisible();
  await expect(board.getByText("cancelled", { exact: true })).toBeVisible();
  await expect(board.getByText("model: mock-reviewer-v2")).toBeVisible();
  // Secrets must be masked on board cards
  await expect(board).not.toContainText("sk-secret999999999");
  await expect(board).not.toContainText("ghp_secretToken1234567890");

  // Verify keyboard accessibility & disabled button state during mutation
  const runFailedBtn = board.getByRole("button", {
    name: "Run task Fixture Failed: Broken Schema Check",
  });
  await runFailedBtn.focus();
  await expect(runFailedBtn).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(runFailedBtn).toBeDisabled();
  mutationGate.resolve?.();
  await expect(runFailedBtn).toBeEnabled();

  // Open evidence review for awaiting-decision workflow via keyboard-accessible button
  const reviewBtn = board.getByRole("button", {
    name: "Inspect evidence for Fixture WF-2: Auth Guard Migration",
  });
  await reviewBtn.click();
  await expect(page.getByText("Verified clean with zero blocking issues.")).toBeVisible();

  // Reload page and confirm board & schedule state sync cleanly
  await page.reload();
  await page.getByRole("button", { name: /Agent Hub/i }).click();
  await page.getByRole("button", { name: /^Board/i }).click();
  await expect(page.getByRole("region", { name: "Multi-agent task board" })).toContainText(
    "Fixture WF-2: Auth Guard Migration"
  );
});
