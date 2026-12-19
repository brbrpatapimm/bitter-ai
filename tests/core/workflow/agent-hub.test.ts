import { checkAgentHubWiring } from "./agent-hub-wiring";
import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("v0.14.0-agent-hub-control-center: SQLite WAL board, staged workflows, finding parser, metrics & Agent Hub UI", async () => {
  const engStore = (await import(
    "@/lib/engineering-store"
  )) as typeof import("@/lib/engineering-store");
  const wfOrch = (await import(
    "@/lib/workflow-orchestrator"
  )) as typeof import("@/lib/workflow-orchestrator");
  const engMetrics = (await import(
    "@/lib/engineering-metrics"
  )) as typeof import("@/lib/engineering-metrics");

  // 1. Preset definitions & bounds
  assert.equal(wfOrch.MAX_CONCURRENT_WORKFLOWS, 2);
  assert.equal(wfOrch.MAX_WORKFLOW_AUTOFIX_ROUNDS, 2);
  assert.equal(wfOrch.getPresetStageDefinitions("build_review_verify").length, 5);
  assert.equal(wfOrch.getPresetStageDefinitions("plan_build_review").length, 6);
  assert.equal(wfOrch.getPresetStageDefinitions("parallel_slices").length, 6);
  assert.equal(wfOrch.getPresetStageDefinitions("deep_audit").length, 3);

  // 2. Reviewer findings parser (JSON & markdown) + blocking classifier
  const jsonRev = wfOrch.parseReviewerFindingsFromText(
    'Review complete.\n```json\n{"summary":"Found 1 critical bug","findings":[{"severity":"critical","file":"lib/a.ts","line":42,"issue":"null deref","fix":"add guard"},{"severity":"low","file":"lib/b.ts","issue":"minor wording","fix":"optional"}]}\n```'
  );
  assert.equal(jsonRev.findings.length, 2);
  assert.equal(wfOrch.hasBlockingReviewFindings(jsonRev.findings), true);
  assert.equal(
    wfOrch.hasBlockingReviewFindings([
      { severity: "medium", file: "lib/a.ts", issue: "note", fix: "clean" },
    ]),
    false
  );
  const mdRev = wfOrch.parseReviewerFindingsFromText(
    "- [HIGH] app/api/foo.ts:19 — missing auth check -> add resolveAuth"
  );
  assert.equal(mdRev.findings.length, 1);
  assert.equal(mdRev.findings[0].severity, "high");
  assert.equal(mdRev.findings[0].file, "app/api/foo.ts");
  assert.equal(mdRev.findings[0].line, 19);

  // Multi-fence JSON: ignores earlier unrelated JSON block and extracts last valid { findings }
  const multiFence = wfOrch.parseReviewerFindingsFromText(
    'Example payload:\n```json\n{"example":true}\n```\nFinal verdict:\n```json\n{"summary":"All clear","findings":[{"severity":"high","file":"lib/lock.ts","line":12,"issue":"unsynchronized merge","fix":"wrap with mutex"}]}\n```'
  );
  assert.equal(multiFence.findings.length, 1);
  assert.equal(multiFence.findings[0].file, "lib/lock.ts");

  // Bold severity & filename-less bullet (must not misparse first word as filename)
  const boldAndNoFile = wfOrch.parseReviewerFindingsFromText(
    "- **[HIGH]** Race condition in merge lock -> serialize per gitRoot\n- **[CRITICAL]** `lib/store.ts:88` — unvalidated position"
  );
  assert.equal(boldAndNoFile.findings.length, 2);
  assert.equal(boldAndNoFile.findings[0].severity, "high");
  assert.equal(boldAndNoFile.findings[0].file, "workspace");
  assert.match(boldAndNoFile.findings[0].issue, /Race condition/);
  assert.equal(boldAndNoFile.findings[1].severity, "critical");
  assert.equal(boldAndNoFile.findings[1].file, "lib/store.ts");
  assert.equal(boldAndNoFile.findings[1].line, 88);

  // Unclosed / truncated ```json block after a bare markdown heading (exact wf_b9fe427148 regression!)
  const truncatedAudit = wfOrch.parseReviewerFindingsFromText(
    '### Aggregated Audit Summary\n\nFound 3 logic bugs in Minecraft MCP.\n\n```json\n{"summary":"Found 3 verified logic bugs","findings":[{"severity":"high","file":"SafetyGuard.java","line":232,"issue":"Lock-held callback deadlock","fix":"Invoke hook outside synchronized block"},{"severity":"high","file":"LocalPathfinder.java","line":275,"issue":"Staircase midpoint deleted","fix":"Preserve vertical transition"},{"severity":"medium","file":"EventWaiter.java","line":90,"issue":"Unfinished truncated'
  );
  assert.equal(truncatedAudit.findings.length, 2, "Must salvage complete finding objects from unclosed truncated JSON");
  assert.equal(truncatedAudit.summary, "Found 3 verified logic bugs");
  assert.notEqual(truncatedAudit.summary, "### Aggregated Audit Summary");

  // Grouped severity headings (#### Critical / #### High) with numbered items & bare heading stripped from summary
  const groupedAudit = wfOrch.parseReviewerFindingsFromText(
    "### Aggregated Audit Summary\n\nAudit uncovered critical locking and pathfinding bugs.\n\n#### Critical\n1. `SafetyGuard.java:232` — calls expiry hook while holding leaseLock -> release lock first\n\n#### High\n- `LocalPathfinder.java:275` — deletes staircase midpoint -> check dy change"
  );
  assert.equal(groupedAudit.findings.length, 2, "Must extract findings under grouped severity headings");
  assert.equal(groupedAudit.findings[0].severity, "critical");
  assert.equal(groupedAudit.findings[0].file, "SafetyGuard.java");
  assert.equal(groupedAudit.findings[0].line, 232);
  assert.equal(groupedAudit.findings[1].severity, "high");
  assert.match(groupedAudit.summary, /Audit uncovered critical locking/);

  const slices = wfOrch.parseParallelSliceSpecs(
    '```json\n{"slices":[{"role":"Backend Slice","files":["app/api/a.ts"],"prompt":"Update API"},{"role":"UI Slice","files":["components/b.tsx"],"prompt":"Update UI"}]}\n```',
    "fallback"
  );
  assert.equal(slices.length, 2);
  assert.ok(slices[0].prompt.includes("app/api/a.ts"));

  // 3. Isolated SQLite WAL persistence, restart recovery, global worktree list, stage reset & real TurnTraceRecord metrics
  const tmpHubDir = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-agent-hub-"));
  try {
    // enqueueWorkflowRun must reject missing or file-path workspaceCwd (never fall back to process.cwd())
    const dummyFile = path.join(tmpHubDir, "not-a-dir.txt");
    fs.writeFileSync(dummyFile, "x", "utf8");
    assert.throws(
      () =>
        wfOrch.enqueueWorkflowRun({
          workspaceId: "ws_hub_1",
          workspaceCwd: path.join(tmpHubDir, "does-not-exist"),
          title: "Invalid CWD",
          prompt: "Should fail",
          preset: "build_review_verify",
          autonomy: "semi_auto",
        }),
      /valid local workspace folder/i
    );
    assert.throws(
      () =>
        wfOrch.enqueueWorkflowRun({
          workspaceId: "ws_hub_1",
          workspaceCwd: dummyFile,
          title: "File CWD",
          prompt: "Should fail",
          preset: "build_review_verify",
          autonomy: "semi_auto",
        }),
      /valid local workspace folder/i
    );

    const t1 = engStore.createEngineeringTask(
      {
        workspaceId: "ws_hub_1",
        title: "Implement cache invalidation",
        description: "Invalidate stale entries on write",
        priority: "p0",
        workflowPreset: "build_review_verify",
        tags: ["perf"],
      },
      tmpHubDir
    );
    assert.equal(t1.status, "backlog");
    assert.equal(t1.priority, "p0");

    const run = engStore.createWorkflowRun(
      {
        taskId: t1.id,
        workspaceId: "ws_hub_1",
        title: t1.title,
        prompt: t1.description,
        preset: "build_review_verify",
        autonomy: "semi_auto",
        initialStages: wfOrch.getPresetStageDefinitions("build_review_verify"),
      },
      tmpHubDir
    );
    assert.equal(run.stages.length, 5);
    engStore.updateEngineeringTask(
      t1.id,
      { status: "in_progress", activeRunId: run.id },
      tmpHubDir
    );
    engStore.updateWorkflowRun(
      run.id,
      {
        status: "running",
        currentStage: "review",
        worktreePath: path.join(tmpHubDir, "wt-1"),
        reviewFindings: jsonRev.findings,
      },
      tmpHubDir
    );

    // Second workspace active worktree must be visible globally (cross-workspace prune safety)
    const runOtherWs = engStore.createWorkflowRun(
      {
        workspaceId: "ws_hub_2",
        title: "Other workspace run",
        prompt: "Other",
        preset: "build_review_verify",
        autonomy: "semi_auto",
        initialStages: wfOrch.getPresetStageDefinitions("build_review_verify"),
      },
      tmpHubDir
    );
    engStore.updateWorkflowRun(
      runOtherWs.id,
      { status: "awaiting_approval", worktreePath: path.join(tmpHubDir, "wt-2") },
      tmpHubDir
    );
    const activeWts = engStore.listAllActiveWorkflowWorktreePaths(tmpHubDir);
    assert.equal(activeWts.size, 2, "Global active worktree query must include all workspaces");

    // Stage restart must clear stale durationMs, finishedAt & handoff
    engStore.upsertWorkflowStageRun(
      {
        runId: run.id,
        stageIndex: 1,
        stageKey: "review",
        role: "Independent Review",
        status: "done",
        stepsCount: 3,
        durationMs: 4200,
        handoff: { summary: "Old review summary", scopeFiles: [], findings: [] },
        startedAt: Date.now() - 5000,
        finishedAt: Date.now() - 800,
      },
      tmpHubDir
    );
    engStore.upsertWorkflowStageRun(
      {
        runId: run.id,
        stageIndex: 1,
        stageKey: "review",
        role: "Independent Review",
        status: "running",
        stepsCount: 0,
        startedAt: Date.now(),
      },
      tmpHubDir
    );
    const reloadedStage = engStore.getWorkflowRun(run.id, tmpHubDir)?.stages.find((s) => s.stageIndex === 1);
    assert.equal(reloadedStage?.status, "running");
    assert.equal(reloadedStage?.durationMs, null);
    assert.equal(reloadedStage?.finishedAt, null);
    assert.equal(reloadedStage?.handoff, null);

    // stopWorkflowRun returns ok:false for unknown/non-active runs
    const stopMissingRes = wfOrch.stopWorkflowRun("wf_nonexistent_test_id");
    assert.equal(stopMissingRes.ok, false);
    assert.match(stopMissingRes.message, /not found/i);

    // Simulate restart recovery
    const recovered = engStore.recoverInterruptedWorkflowRuns(tmpHubDir);
    assert.equal(recovered, 1);
    const afterRecoverRun = engStore.getWorkflowRun(run.id, tmpHubDir);
    assert.equal(afterRecoverRun?.status, "stopped");
    assert.match(afterRecoverRun?.error || "", /Interrupted by app restart/);
    const afterRecoverTask = engStore.getEngineeringTask(t1.id, tmpHubDir);
    assert.equal(afterRecoverTask?.status, "backlog");

    // Real TurnTraceRecord JSONL schema (ISO startedAt + tools[] entries) + 7d cutoff check
    const tracesDir = path.join(tmpHubDir, "traces");
    fs.mkdirSync(tracesDir, { recursive: true });
    const nowMs = Date.now();
    const lines = [
      JSON.stringify({
        startedAt: new Date(nowMs - 1000).toISOString(),
        durationMs: 4000,
        outcome: "success",
        guardsTriggered: [],
        tools: [
          { name: "edit_file", ok: true, durationMs: 20, target: "lib/a.ts" },
          { name: "run_command", ok: true, durationMs: 800, target: "npm test" },
        ],
      }),
      JSON.stringify({
        startedAt: new Date(nowMs - 2000).toISOString(),
        durationMs: 6000,
        outcome: "success",
        guardsTriggered: ["verify_retry:attempt_1"],
        tools: [
          { name: "edit_file", ok: true, durationMs: 25, target: "lib/a.ts" },
          { name: "write_file", ok: true, durationMs: 30, target: "lib/b.ts" },
          { name: "run_command", ok: false, durationMs: 600, target: "npx tsc --noEmit" },
          { name: "run_command", ok: true, durationMs: 700, target: "npx tsc --noEmit" },
        ],
      }),
      JSON.stringify({
        startedAt: new Date(nowMs - 3000).toISOString(),
        durationMs: 5000,
        outcome: "success",
        guardsTriggered: [],
        tools: [{ name: "read_file", ok: true, durationMs: 10, target: "README.md" }],
      }),
      JSON.stringify({
        startedAt: new Date(nowMs - 4000).toISOString(),
        durationMs: 9000,
        outcome: "error",
        guardsTriggered: ["loop_breaker"],
        tools: [{ name: "edit_file", ok: true, durationMs: 15, target: "lib/a.ts" }],
      }),
      // Out-of-window record (10 days ago) — must be excluded from 7d window
      JSON.stringify({
        startedAt: new Date(nowMs - 10 * 86_400_000).toISOString(),
        durationMs: 99999,
        outcome: "error",
        guardsTriggered: ["loop_breaker"],
        tools: [{ name: "edit_file", ok: true, durationMs: 10, target: "lib/old.ts" }],
      }),
    ];
    fs.writeFileSync(path.join(tracesDir, "turns-2026-12-16.jsonl"), lines.join("\n"), "utf8");

    engMetrics.invalidateEngineeringMetricsCache();
    const metrics = await engMetrics.computeEngineeringMetrics({
      workspaceId: "ws_hub_1",
      localCwd: null,
      windowDays: 7,
      baseDataDir: tmpHubDir,
    });
    assert.equal(metrics.agent.totalTurns, 4);
    assert.equal(metrics.agent.turnSuccessRate, 75);
    assert.equal(metrics.agent.firstPassVerifyRate, 50);
    assert.equal(metrics.agent.loopBreakerRate, 25);
    assert.equal(metrics.agent.topModifiedFiles[0]?.path, "lib/a.ts");
    assert.equal(metrics.agent.topModifiedFiles[0]?.touches, 3);
    assert.equal(metrics.board.bugsCaughtByReviewer, 1);

    assert.equal(engStore.deleteEngineeringTask(t1.id, tmpHubDir), true);
    engStore.closeEngineeringDb(tmpHubDir);
  } finally {
    fs.rmSync(tmpHubDir, { recursive: true, force: true });
  }

  // 4. Security, Orchestrator Safety, API, Chat Bridge & UI contract assertions
  checkAgentHubWiring();
});
