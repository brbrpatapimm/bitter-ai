import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reconcileFinalReplyWithOutcome } from "@/lib/chat/turn-outcome/decision";
import { closeEngineeringDb } from "@/lib/engineering/db";
import {
  createWorkflowRun,
  getWorkflowRun,
  updateWorkflowRun,
} from "@/lib/engineering-store";
import {
  PINNED_VISUAL_ENVIRONMENT,
  runIsolatedVerificationRuntime,
} from "@/lib/testing/verification-runtime";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  applyTeamBoardUpdate,
  getTeamBoardSnapshot,
  reconcileBoardStreamSeq,
} from "@/lib/workforce/team-board";
import { projectAgentBoardCards } from "@/lib/workflow/board-projection";
import { inspectWorktreeDiff } from "@/lib/workflow/git/diff";
import { approveAndMergeWorkflowRun } from "@/lib/workflow/git/merge";
import { finalizeApprovalGateStage } from "@/lib/workflow/stages/approval";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeSolidRgba(r: number, g: number, b: number, pixels = 16): Uint8Array {
  const buf = new Uint8Array(pixels * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = 255;
  }
  return buf;
}

function makeGoodSnapshot() {
  return {
    viewportWidth: 1280,
    viewportHeight: 800,
    scrollWidth: 1280,
    requiredButtons: [
      {
        label: "Approve",
        visible: true,
        enabled: true,
        rect: { x: 24, y: 120, width: 96, height: 32 },
      },
    ],
    textBoxes: [
      { id: "title", label: "Title", x: 16, y: 16, width: 200, height: 24, visible: true },
      { id: "status", label: "Status", x: 300, y: 16, width: 100, height: 24, visible: true },
    ],
    statusLabels: { verify: "verified" },
    keyboard: { canFocusTarget: true, canCancelWithEscape: true, focusRestoredOnClose: true },
  };
}

function startLocalHealthServer(
  port: number,
  payload: Record<string, unknown>
): Promise<{ server: http.Server; port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        server,
        port: boundPort,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

describe("Card 63 · Verification runtime across chat, board, workflow approval, and merge gate (N63A–N63C)", () => {
  let tmpRoot: string;
  let dbDir: string;
  let repoDir: string;
  let wtDir: string;
  const openServers: Array<() => Promise<void>> = [];

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n4-63-"));
    dbDir = path.join(tmpRoot, "profile");
    repoDir = path.join(tmpRoot, "repo");
    wtDir = path.join(tmpRoot, "wt-63");
    fs.mkdirSync(repoDir, { recursive: true });
    vi.stubEnv("BITTER_DATA_DIR", dbDir);

    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Fixture"]);
    git(repoDir, ["config", "user.email", "fixture@bitter.local"]);
    git(repoDir, ["config", "core.autocrlf", "false"]);
    fs.mkdirSync(path.join(repoDir, "components", "app"), { recursive: true });
    fs.mkdirSync(path.join(repoDir, "src-tauri", "src"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "components", "app", "panel.tsx"), "<button>Old</button>\n", "utf8");
    fs.writeFileSync(path.join(repoDir, "src-tauri", "src", "main.rs"), "fn main() {}\n", "utf8");
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "baseline"]);
    git(repoDir, ["worktree", "add", "-b", "bitter/run-63", wtDir, "main"]);
  });

  afterEach(async () => {
    while (openServers.length > 0) {
      const fn = openServers.pop();
      if (fn) await fn().catch(() => undefined);
    }
    closeEngineeringDb(dbDir);
    closeWorkforceDb(dbDir);
    vi.unstubAllEnvs();
    try {
      git(repoDir, ["worktree", "remove", "--force", wtDir]);
    } catch {
      // already removed on merge
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("N63A: Real UI patch yields 5 evidence kinds with identical decisionId, patchFingerprint, and verified status across chat, board, workflow, and merge handler", async () => {
    fs.writeFileSync(path.join(wtDir, "components", "app", "panel.tsx"), "<button>Save</button>\n", "utf8");
    const diff = await inspectWorktreeDiff(wtDir, repoDir);
    const patchFp = diff.patchFingerprint!;
    expect(patchFp.startsWith("v2:")).toBe(true);

    const run = createWorkflowRun({
      taskId: null,
      workspaceId: "ws-n63",
      workspaceName: "fixture-ui",
      workspaceCwd: repoDir,
      title: "Fix panel save button",
      prompt: "Update panel button label",
      preset: "plan_build_review",
      autonomy: "semi_auto",
    });
    updateWorkflowRun(run.id, {
      worktreePath: wtDir,
      worktreeBranch: "bitter/run-63",
      targetBranch: "refs/heads/main",
      status: "running",
    });

    const rgba = makeSolidRgba(16, 180, 120);
    const stableSamples = Array.from({ length: 5 }, () => Buffer.from(rgba));

    const runtimeRes = await runIsolatedVerificationRuntime({
      ownerId: "owner-63",
      workspaceId: "ws-n63",
      workspaceRoot: repoDir,
      taskId: "task-63a",
      taskTitle: "UI verification task",
      runId: run.id,
      revision: 1,
      attempt: 1,
      generation: 1,
      changedFiles: diff.fullChangedFiles!,
      patchFingerprint: patchFp,
      reviewSucceeded: true,
      baseDataDir: dbDir,
      startFixtureServer: async (manifest) => {
        const srv = await startLocalHealthServer(manifest.appPort, {
          ok: true,
          runId: manifest.runId,
          revision: manifest.revision,
          nonce: manifest.nonce,
        });
        openServers.push(srv.close);
        return {
          healthUrl: `http://127.0.0.1:${srv.port}/api/health`,
          stop: srv.close,
        };
      },
      runUnit: async () => ({
        runner: "vitest",
        exitCode: 0,
        assertionsExecuted: 4,
        assertionsSkipped: 0,
      }),
      runNegativeControl: async () => ({
        runner: "vitest",
        rejectionProven: true,
        exitCode: 0,
        assertionsExecuted: 2,
        assertionsSkipped: 0,
      }),
      runBrowserUi: async () => ({
        runner: "playwright",
        exitCode: 0,
        assertionsExecuted: 5,
        assertionsSkipped: 0,
        consoleErrors: 0,
        pageErrors: 0,
        baselineEnv: PINNED_VISUAL_ENVIRONMENT,
        currentEnv: PINNED_VISUAL_ENVIRONMENT,
        baselineSamples: stableSamples,
        beforeRgba: rgba,
        afterRgba: rgba,
        width: 4,
        height: 4,
        snapshot: makeGoodSnapshot(),
        expectedStatuses: { verify: "verified" },
      }),
    });

    expect(runtimeRes.setupBlockedReason).toBeNull();
    expect(runtimeRes.evidence.map((e) => e.kind).sort()).toEqual([
      "browser",
      "dom",
      "negative_control",
      "unit",
      "visual",
    ]);
    expect(runtimeRes.decision.status).toBe("verified");
    expect(runtimeRes.decision.allowMerge).toBe(true);
    expect(runtimeRes.cleanup.removedRoot).toBe(true);

    // Wire the exact evidence into Workflow Approval Gate
    const ctx = {
      run: getWorkflowRun(run.id)!,
      runId: run.id,
      gitRoot: repoDir,
      workCwd: wtDir,
      signal: new AbortController().signal,
    } as unknown as Parameters<typeof finalizeApprovalGateStage>[0];

    const approvalDecision = await finalizeApprovalGateStage(ctx, {
      mergeIdx: 1,
      reviewSucceeded: true,
      reviewedPatchFingerprint: patchFp,
      verifiedPatchFingerprint: patchFp,
      latestReviewSummary: "UI clean",
      latestFindings: [],
      autoFixRounds: 0,
      verifyStatus: "passed",
      verifyCommand: "vitest+playwright",
      verifyOutput: "all 5 evidence kinds passed",
      generation: 1,
      verificationEvidence: runtimeRes.evidence,
      artifactScope: { ownerId: "owner-63", workspaceRoot: repoDir, baseDataDir: dbDir },
    });

    const boardCards = projectAgentBoardCards({
      workspaceId: "ws-n63",
      tasks: [],
      runs: [getWorkflowRun(run.id)!],
    });

    // Execute real Git merge through merge handler
    const mergeRes = await approveAndMergeWorkflowRun(run.id, {
      expectedPatchFingerprint: patchFp,
      expectedGeneration: 1,
      artifactScope: { ownerId: "owner-63", workspaceRoot: repoDir, baseDataDir: dbDir },
    });

    // All 4 surfaces + board projection MUST match on decisionId, patchFingerprint, and status!
    const expectedId = runtimeRes.decision.decisionId;
    expect(runtimeRes.chatOutcome.status).toBe("verified");
    expect(runtimeRes.chatOutcome.verificationDecision?.decisionId).toBe(expectedId);
    expect(runtimeRes.chatOutcome.verificationDecision?.patchFingerprint).toBe(patchFp);
    expect(runtimeRes.boardItem.pendingDecisionId).toBe(expectedId);
    expect(runtimeRes.boardItem.patchFingerprint).toBe(patchFp);
    expect(runtimeRes.boardItem.decisionStatus).toBe("verified");
    expect(approvalDecision?.decisionId).toBe(expectedId);
    expect(approvalDecision?.patchFingerprint).toBe(patchFp);
    expect(boardCards[0]?.decisionId).toBe(expectedId);
    expect(boardCards[0]?.patchFingerprint).toBe(patchFp);
    expect(boardCards[0]?.decisionStatus).toBe("verified");
    expect(mergeRes.ok).toBe(true);
    expect(mergeRes.decisionId).toBe(expectedId);
    expect(mergeRes.patchFingerprint).toBe(patchFp);
    expect(mergeRes.decisionStatus).toBe("verified");
    expect(fs.readFileSync(path.join(repoDir, "components", "app", "panel.tsx"), "utf8")).toContain(
      "<button>Save</button>"
    );
  });

  test("N63B: Off-viewport DOM failure, console error, visual drift, foreign port server (kept alive), all-skipped tests, and unavailable native runner all hold verification", async () => {
    fs.writeFileSync(path.join(wtDir, "components", "app", "panel.tsx"), "<button>Mutated</button>\n", "utf8");
    const diff = await inspectWorktreeDiff(wtDir, repoDir);
    const patchFp = diff.patchFingerprint!;
    const rgba = makeSolidRgba(20, 40, 60);
    const stableSamples = Array.from({ length: 5 }, () => Buffer.from(rgba));

    // 1. DOM button outside viewport EVEN WHEN pixels are identical -> FAILS!
    const offViewportSnap = makeGoodSnapshot();
    offViewportSnap.requiredButtons[0].rect = { x: 1450, y: 120, width: 96, height: 32 };
    const domFail = await runIsolatedVerificationRuntime({
      ownerId: "owner-63",
      workspaceId: "ws-n63",
      workspaceRoot: repoDir,
      taskId: "task-63b-dom",
      runId: "run-63b-dom",
      revision: 1,
      attempt: 1,
      generation: 1,
      changedFiles: diff.fullChangedFiles!,
      patchFingerprint: patchFp,
      reviewSucceeded: true,
      baseDataDir: dbDir,
      runUnit: async () => ({ runner: "vitest", exitCode: 0, assertionsExecuted: 3, assertionsSkipped: 0 }),
      runNegativeControl: async () => ({
        runner: "vitest",
        rejectionProven: true,
        exitCode: 0,
        assertionsExecuted: 1,
        assertionsSkipped: 0,
      }),
      runBrowserUi: async () => ({
        runner: "playwright",
        exitCode: 0,
        assertionsExecuted: 3,
        assertionsSkipped: 0,
        consoleErrors: 0,
        pageErrors: 0,
        baselineEnv: PINNED_VISUAL_ENVIRONMENT,
        currentEnv: PINNED_VISUAL_ENVIRONMENT,
        baselineSamples: stableSamples,
        beforeRgba: rgba,
        afterRgba: rgba,
        width: 4,
        height: 4,
        snapshot: offViewportSnap,
        expectedStatuses: { verify: "verified" },
      }),
    });
    expect(domFail.decision.allowMerge).toBe(false);
    expect(domFail.decision.status).toBe("failed");
    expect(domFail.chatOutcome.status).toBe("failed");
    expect(domFail.boardItem.decisionStatus).toBe("failed");
    // Model self-claim string cannot disguise failed structured outcome!
    const reconciledReply = reconcileFinalReplyWithOutcome("All tests passed cleanly!", domFail.chatOutcome);
    expect(reconciledReply).toContain("Status (failed)");

    // 2. Foreign server occupying target port with wrong runId/nonce -> blocked & foreign server NOT killed!
    const foreign = await startLocalHealthServer(0, {
      ok: true,
      runId: "foreign-server-999",
      revision: "unrelated-sha",
      nonce: "foreign-nonce",
    });
    openServers.push(foreign.close);
    const foreignBlocked = await runIsolatedVerificationRuntime({
      ownerId: "owner-63",
      workspaceId: "ws-n63",
      workspaceRoot: repoDir,
      taskId: "task-63b-port",
      runId: "run-63b-port",
      revision: 1,
      attempt: 1,
      generation: 1,
      changedFiles: diff.fullChangedFiles!,
      patchFingerprint: patchFp,
      reviewSucceeded: true,
      baseDataDir: dbDir,
      startFixtureServer: async () => ({
        healthUrl: `http://127.0.0.1:${foreign.port}/api/health`,
        stop: () => undefined, // foreign server is NOT owned by this run
      }),
    });
    expect(foreignBlocked.decision.allowMerge).toBe(false);
    expect(foreignBlocked.decision.status).toBe("blocked");
    expect(foreignBlocked.setupBlockedReason).toMatch(/port_identity_mismatch/i);
    // Verify foreign server is STILL alive and responding!
    const foreignCheck = await fetch(`http://127.0.0.1:${foreign.port}/api/health`);
    expect(foreignCheck.ok).toBe(true);
    expect(((await foreignCheck.json()) as { runId: string }).runId).toBe("foreign-server-999");

    // 3. Console errors + all assertions skipped + visual env mismatch + unavailable native runner
    const mixedFail = await runIsolatedVerificationRuntime({
      ownerId: "owner-63",
      workspaceId: "ws-n63",
      workspaceRoot: repoDir,
      taskId: "task-63b-mixed",
      runId: "run-63b-mixed",
      revision: 1,
      attempt: 1,
      generation: 1,
      changedFiles: ["components/app/panel.tsx", "src-tauri/src/main.rs"],
      patchFingerprint: patchFp,
      reviewSucceeded: true,
      baseDataDir: dbDir,
      runUnit: async () => ({ runner: "vitest", exitCode: 0, assertionsExecuted: 3, assertionsSkipped: 3 }),
      runNegativeControl: async () => ({
        runner: "vitest",
        rejectionProven: false,
        exitCode: 0,
        assertionsExecuted: 1,
        assertionsSkipped: 0,
      }),
      runBrowserUi: async () => ({
        runner: "playwright",
        exitCode: 0,
        assertionsExecuted: 3,
        assertionsSkipped: 0,
        consoleErrors: 2,
        pageErrors: 1,
        baselineEnv: PINNED_VISUAL_ENVIRONMENT,
        currentEnv: { ...PINNED_VISUAL_ENVIRONMENT, browserVersion: "999.0" },
        baselineSamples: stableSamples,
        beforeRgba: rgba,
        afterRgba: makeSolidRgba(255, 0, 0),
        width: 4,
        height: 4,
        snapshot: makeGoodSnapshot(),
        expectedStatuses: { verify: "verified" },
      }),
      runNative: async () => ({
        runner: "cargo",
        available: false,
        buildExitCode: null,
        smokeExitCode: null,
        assertionsExecuted: 0,
        assertionsSkipped: 0,
      }),
    });
    expect(mixedFail.decision.policy.required).toEqual(
      expect.arrayContaining(["unit", "negative_control", "browser", "dom", "visual", "native_build", "native_smoke"])
    );
    expect(mixedFail.decision.allowMerge).toBe(false);
    expect(mixedFail.decision.status).toBe("failed");
    expect(mixedFail.decision.reasons.some((r) => /skipped all assertions/i.test(r))).toBe(true);
    expect(mixedFail.decision.reasons.some((r) => /native_build is blocked/i.test(r))).toBe(true);
  });

  test("N63C: Reconnect catches up to fixed patch revision/decisionId and late stale event from rev 1 cannot overwrite rev 2", async () => {
    fs.writeFileSync(path.join(wtDir, "components", "app", "panel.tsx"), "<button>Broken</button>\n", "utf8");
    const diff1 = await inspectWorktreeDiff(wtDir, repoDir);
    const fp1 = diff1.patchFingerprint!;
    const rgba = makeSolidRgba(40, 90, 140);
    const stableSamples = Array.from({ length: 5 }, () => Buffer.from(rgba));

    // Rev 1 fails (visual diff regression) and retains failure artifacts
    const rev1 = await runIsolatedVerificationRuntime({
      ownerId: "owner-63",
      workspaceId: "ws-n63",
      workspaceRoot: repoDir,
      taskId: "task-63c",
      runId: "run-63c",
      revision: 1,
      attempt: 1,
      generation: 1,
      changedFiles: diff1.fullChangedFiles!,
      patchFingerprint: fp1,
      reviewSucceeded: true,
      retainArtifactsOnFailure: true,
      baseDataDir: dbDir,
      runUnit: async () => ({ runner: "vitest", exitCode: 0, assertionsExecuted: 2, assertionsSkipped: 0 }),
      runNegativeControl: async () => ({
        runner: "vitest",
        rejectionProven: true,
        exitCode: 0,
        assertionsExecuted: 1,
        assertionsSkipped: 0,
      }),
      runBrowserUi: async () => ({
        runner: "playwright",
        exitCode: 0,
        assertionsExecuted: 2,
        assertionsSkipped: 0,
        consoleErrors: 0,
        pageErrors: 0,
        baselineEnv: PINNED_VISUAL_ENVIRONMENT,
        currentEnv: PINNED_VISUAL_ENVIRONMENT,
        baselineSamples: stableSamples,
        beforeRgba: rgba,
        afterRgba: makeSolidRgba(240, 10, 10),
        width: 4,
        height: 4,
        snapshot: makeGoodSnapshot(),
        expectedStatuses: { verify: "verified" },
      }),
    });
    expect(rev1.decision.status).toBe("failed");
    expect(rev1.cleanup.retainedRoot).toBeTruthy();
    if (rev1.cleanup.retainedRoot) {
      fs.rmSync(rev1.cleanup.retainedRoot, { recursive: true, force: true });
    }

    // Tab B records seq before disconnect
    const snapBeforeDisconnect = getTeamBoardSnapshot({
      ownerId: "owner-63",
      workspaceRoot: repoDir,
      baseDataDir: dbDir,
    });
    const tabBSeq = snapBeforeDisconnect.lastEventSeq;

    // Fix patch on disk -> Rev 2 / Gen 2 passes cleanly!
    fs.writeFileSync(path.join(wtDir, "components", "app", "panel.tsx"), "<button>Fixed</button>\n", "utf8");
    const diff2 = await inspectWorktreeDiff(wtDir, repoDir);
    const fp2 = diff2.patchFingerprint!;
    expect(fp2).not.toBe(fp1);

    const rev2 = await runIsolatedVerificationRuntime({
      ownerId: "owner-63",
      workspaceId: "ws-n63",
      workspaceRoot: repoDir,
      taskId: "task-63c",
      runId: "run-63c",
      revision: 2,
      attempt: 1,
      generation: 2,
      changedFiles: diff2.fullChangedFiles!,
      patchFingerprint: fp2,
      reviewSucceeded: true,
      baseDataDir: dbDir,
      runUnit: async () => ({ runner: "vitest", exitCode: 0, assertionsExecuted: 2, assertionsSkipped: 0 }),
      runNegativeControl: async () => ({
        runner: "vitest",
        rejectionProven: true,
        exitCode: 0,
        assertionsExecuted: 1,
        assertionsSkipped: 0,
      }),
      runBrowserUi: async () => ({
        runner: "playwright",
        exitCode: 0,
        assertionsExecuted: 2,
        assertionsSkipped: 0,
        consoleErrors: 0,
        pageErrors: 0,
        baselineEnv: PINNED_VISUAL_ENVIRONMENT,
        currentEnv: PINNED_VISUAL_ENVIRONMENT,
        baselineSamples: stableSamples,
        beforeRgba: rgba,
        afterRgba: rgba,
        width: 4,
        height: 4,
        snapshot: makeGoodSnapshot(),
        expectedStatuses: { verify: "verified" },
      }),
    });
    expect(rev2.decision.status).toBe("verified");
    expect(rev2.decision.decisionId).not.toBe(rev1.decision.decisionId);
    expect(rev2.cleanup.removedRoot).toBe(true);

    // Late stale update from revision 1 MUST be ignored monotonically!
    const lateStale = applyTeamBoardUpdate({
      taskId: "task-63c",
      ownerId: "owner-63",
      workspaceRoot: repoDir,
      revision: 1,
      attempt: 1,
      verificationStatus: "failed",
      pendingDecisionId: rev1.decision.decisionId,
      patchFingerprint: fp1,
      decisionStatus: "failed",
      baseDataDir: dbDir,
    });
    expect(lateStale.ok).toBe(true);
    if (lateStale.ok) {
      expect(lateStale.ignoredStale).toBe(true);
      expect(lateStale.item.decisionStatus).toBe("verified");
      expect(lateStale.item.pendingDecisionId).toBe(rev2.decision.decisionId);
      expect(lateStale.item.patchFingerprint).toBe(fp2);
    }

    // Tab B reconnects and reconciles stream gap -> snapshot catches up to rev 2!
    const snapAfterReconnect = getTeamBoardSnapshot({
      ownerId: "owner-63",
      workspaceRoot: repoDir,
      baseDataDir: dbDir,
    });
    expect(
      reconcileBoardStreamSeq({
        clientLastEventSeq: tabBSeq,
        incomingEventSeq: snapAfterReconnect.lastEventSeq,
      })
    ).not.toBe("ignore_duplicate");
    const caughtUp = snapAfterReconnect.items.find((i) => i.taskId === "task-63c");
    expect(caughtUp?.decisionStatus).toBe("verified");
    expect(caughtUp?.pendingDecisionId).toBe(rev2.decision.decisionId);
    expect(caughtUp?.patchFingerprint).toBe(fp2);
  });
});
