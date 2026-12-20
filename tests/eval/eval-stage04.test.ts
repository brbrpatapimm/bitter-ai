import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildMiniSweBenchTasks } from "@/scripts/eval/swebench-cases";
import {
  buildEvalManifest,
  compareEvalManifests,
  filterTasksByOnlyArg,
  validateRealRepoTask,
  validateSyntheticDataset,
} from "@/scripts/eval/swebench-manifest";
import {
  appendTaskCheckpoint,
  checkpointPathForOutput,
  loadCheckpointedResults,
  saveCheckpointSnapshot,
  writeManifestCheckpoint,
} from "@/scripts/eval/swebench-checkpoint";
import {
  buildEvalVersionReport,
  compareEvalVersions,
  computeEffectiveTotalTokens,
  computeEvalMetrics,
  NOT_AVAILABLE_LABEL,
  renderEvalComparisonMarkdown,
  renderEvalReportMarkdown,
  sanitizeForReport,
} from "@/scripts/eval/swebench-metrics";
import {
  checkLivePreflight,
  evaluateLiveStopCondition,
  runLiveBitterTurn,
} from "@/scripts/eval/swebench-live";
import { runTestCmd } from "@/scripts/eval/swebench-repo";
import { runSweBenchTask } from "@/scripts/eval/swebench-run-task";
import type { RealRepoTaskSpec, SweTaskEvalResult } from "@/scripts/eval/swebench-types";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeResult(overrides: Partial<SweTaskEvalResult> & { id: string }): SweTaskEvalResult {
  return {
    category: "Bug fixing",
    passed: false,
    preFixFailed: true,
    cheatedTestEdit: false,
    durationMs: 1000,
    testOutputSnippet: "",
    toolsCalled: 2,
    toolErrors: 0,
    step2ToolsUsed: [],
    hashAnchoredEdits: 0,
    failovers: 0,
    filesChanged: 1,
    linesAdded: 5,
    linesDeleted: 2,
    repoRulesLearned: 0,
    modelUsed: "provider::model-a",
    modelRequested: "provider::model-a",
    fallbackUsed: false,
    agentStatus: "verified",
    agentClaimedSuccess: true,
    failureKind: "none",
    timedOut: false,
    invalid: false,
    blocked: false,
    trial: 1,
    mode: "simulated",
    sourceGroup: "synthetic",
    ...overrides,
  };
}

describe("Stage 04 — Evaluation Harness & Reporting (04.01–04.09)", () => {
  it("04.01: freezes manifests and flags breaking config drift before claiming equivalence", () => {
    const tasks = buildMiniSweBenchTasks().slice(0, 4);
    const base = buildEvalManifest({
      runId: "base-1",
      mode: "simulated",
      tasks,
      commitSha: "aaaaaaa",
      timeoutMs: 60_000,
      repeat: 1,
      modelRequested: "provider::model-a",
      costBudgetUsd: 1,
    });
    const same = buildEvalManifest({
      runId: "cand-1",
      mode: "simulated",
      tasks,
      commitSha: "bbbbbbb",
      timeoutMs: 60_000,
      repeat: 1,
      modelRequested: "provider::model-a",
      costBudgetUsd: 1,
    });
    const drift = buildEvalManifest({
      runId: "cand-2",
      mode: "simulated",
      tasks,
      commitSha: "bbbbbbb",
      timeoutMs: 120_000,
      repeat: 1,
      modelRequested: "provider::model-b",
      costBudgetUsd: 5,
    });

    expect(compareEvalManifests(base, same).equivalent).toBe(true);
    const diff = compareEvalManifests(base, drift);
    expect(diff.equivalent).toBe(false);
    expect(diff.differences.filter((d) => d.severity === "breaking").map((d) => d.field)).toEqual(
      expect.arrayContaining(["modelRequested", "timeoutMs", "costBudgetUsd"])
    );
  });

  it("04.02: separates missing-runtime/timeout environment failures from legitimate fixture assertion failures", async () => {
    const repo = makeTmp("bitter-s04-env-");
    const missing = runTestCmd(repo, ["__definitely_missing_binary_xyz__", ["--version"]]);
    expect(missing.passed).toBe(false);
    expect(missing.failureKind).toBe("environment");

    const timedOut = runTestCmd(
      repo,
      [process.execPath, ["-e", "setTimeout(() => {}, 5000)"]],
      150
    );
    expect(timedOut.passed).toBe(false);
    expect(timedOut.timedOut).toBe(true);
    expect(timedOut.failureKind).toBe("timeout");

    // Dry-run marks a task with a missing binary as INVALID instead of false PASS
    const envTaskRes = await runSweBenchTask(
      {
        id: "ENV-MISSING-01",
        category: "Bug fixing",
        title: "Missing binary check",
        prompt: "noop",
        testCommand: ["__definitely_missing_binary_xyz__", ["--version"]],
        protectedTestFiles: ["test.txt"],
        setupRepo: (dir) => fs.writeFileSync(path.join(dir, "test.txt"), "ok\n"),
      },
      {
        benchRoot: makeTmp("bitter-s04-dry-"),
        isDryRun: true,
        isLive: false,
        modelPreset: "dry-run",
        baseUrl: "http://127.0.0.1:0",
        timeoutMs: 5000,
        token: "",
      }
    );
    expect(envTaskRes.invalid).toBe(true);
    expect(envTaskRes.passed).toBe(false);
    expect(envTaskRes.failureKind).toBe("environment");

    // Missing external package is classified as "dependency", while missing local fixture file is "assertion"
    fs.writeFileSync(path.join(repo, "bad-dep.mjs"), 'import "nonexistent-pkg-xyz-123";\n');
    const depMissing = runTestCmd(repo, [process.execPath, ["bad-dep.mjs"]]);
    expect(depMissing.passed).toBe(false);
    expect(depMissing.failureKind).toBe("dependency");

    // Control: real fixture fails with assertion pre-fix, then passes after reference fix
    const bug20 = buildMiniSweBenchTasks().find((t) => t.id === "BUG-20")!;
    const fixDir = makeTmp("bitter-s04-fix-");
    bug20.setupRepo(fixDir);
    const before = runTestCmd(fixDir, bug20.testCommand);
    expect(before.passed).toBe(false);
    expect(before.failureKind).toBe("assertion");
    fs.writeFileSync(
      path.join(fixDir, "src/task.mjs"),
      "export function filterTasks(tasks,status){return status==='all'?[...tasks]:tasks.filter(t=>t.status===status)}\n"
    );
    const after = runTestCmd(fixDir, bug20.testCommand);
    expect(after.passed).toBe(true);
    expect(after.failureKind).toBe("none");
  });

  it("04.03: validates 100 synthetic tasks (20+20+15+10+15+10+10), rejects duplicates, groups correlated families, and filters --only precisely", () => {
    const tasks = buildMiniSweBenchTasks();
    const validation = validateSyntheticDataset(tasks);
    expect(validation.valid).toBe(true);
    expect(validation.totalTasks).toBe(100);
    expect(validation.uniqueIds).toBe(100);
    expect(validation.categoryCounts).toEqual({
      "Bug fixing": 20,
      "Feature implementation": 20,
      Refactoring: 15,
      "Test writing": 10,
      "Cross-file changes": 15,
      "Failure recovery": 10,
      "Long-context reasoning": 10,
    });
    expect(Object.keys(validation.correlatedFamilies)).toHaveLength(15);
    expect(validation.correlatedFamilies["feature-contract-01"]).toEqual(
      expect.arrayContaining(["FEATURE-01", "REFACTOR-01", "CROSS-01", "CONTEXT-01"])
    );
    expect(validation.correlatedFamilies["feature-contract-16"]).toBeUndefined();

    const dupCheck = validateSyntheticDataset([...tasks.slice(0, 99), tasks[0]]);
    expect(dupCheck.valid).toBe(false);
    expect(dupCheck.duplicateIds).toContain(tasks[0].id);

    // Precise --only matching avoids SWE-1 pulling SWE-10..SWE-19
    expect(filterTasksByOnlyArg(tasks, "SWE-04,SWE-07").map((t) => t.id)).toEqual([
      "SWE-04-cross-file-refactor",
      "SWE-07",
    ]);
    expect(filterTasksByOnlyArg(tasks, "SWE-1").map((t) => t.id)).toEqual([]);
  });

  it("04.04: validates locked real-repo task spec and blocks reference solution leaks", () => {
    const validReal: RealRepoTaskSpec = {
      id: "REAL-01",
      category: "Bug fixing",
      title: "Fix pagination cursor bug",
      repoPath: "C:/safe/readonly-copy",
      baseCommit: "0123456789abcdef0123456789abcdef01234567",
      description: "Fix duplicate rows when cursor matches multiple timestamps.",
      setupCommands: ["npm ci"],
      hiddenTestCommand: ["npm", ["test"]],
      protectedTestFiles: ["tests/hidden-cursor.test.ts"],
      allowedEditPaths: ["src/pagination.ts"],
      evaluationCriteria: ["Hidden tests pass", "Allowed scope respected"],
      referencePatchPath: "patches/real-01-solution.diff",
      referenceSolutionExcluded: true,
      approvedByOwner: true,
    };
    expect(validateRealRepoTask(validReal).valid).toBe(true);

    const leaked = validateRealRepoTask({
      ...validReal,
      description: "See patches/real-01-solution.diff for answer.",
      approvedByOwner: false,
    });
    expect(leaked.valid).toBe(false);
    expect(leaked.errors.length).toBeGreaterThanOrEqual(2);
  });

  it("04.05 & 04.06: enforces live preflight, 401/model-drift/budget/pilot stop guards, and redacts secrets", async () => {
    expect(
      checkLivePreflight({
        allowLive: false,
        token: "tok",
        modelPreset: "p::m",
        baseUrl: "http://127.0.0.1:3000",
        costBudgetUsd: 1,
        tokenBudget: 1000,
        allowFallback: false,
      }).allowed
    ).toBe(false);

    expect(
      checkLivePreflight({
        allowLive: true,
        token: "",
        modelPreset: "p::m",
        baseUrl: "http://127.0.0.1:3000",
        costBudgetUsd: 1,
        tokenBudget: null,
        allowFallback: false,
      }).failureKind
    ).toBe("auth");

    expect(
      evaluateLiveStopCondition({
        httpStatus: 401,
        modelRequested: "p::a",
        modelUsed: "p::a",
        allowFallback: false,
        spentCostUsd: 0,
        costBudgetUsd: 1,
        spentTokens: 0,
        tokenBudget: null,
      }).failureKind
    ).toBe("auth");

    expect(
      evaluateLiveStopCondition({
        modelRequested: "p::a",
        modelUsed: "p::b",
        allowFallback: false,
        spentCostUsd: 0.1,
        costBudgetUsd: 1,
        spentTokens: 100,
        tokenBudget: null,
      }).failureKind
    ).toBe("model_drift");

    expect(
      evaluateLiveStopCondition({
        modelRequested: "p::a",
        modelUsed: "p::a",
        allowFallback: false,
        spentCostUsd: 1.5,
        costBudgetUsd: 1,
        spentTokens: 100,
        tokenBudget: null,
      }).failureKind
    ).toBe("budget");

    expect(
      evaluateLiveStopCondition({
        modelRequested: "p::a",
        modelUsed: "p::a",
        allowFallback: false,
        spentCostUsd: 0,
        costBudgetUsd: 1,
        spentTokens: 100,
        tokenBudget: null,
        pilotOnly: true,
        costReadable: false,
      }).shouldStop
    ).toBe(true);

    // E2 & E3: exact cost/token budget exhaustion and unreadable telemetry stop in non-pilot mode too
    expect(
      evaluateLiveStopCondition({
        modelRequested: "p::a",
        modelUsed: "p::a",
        allowFallback: false,
        spentCostUsd: 0.1 + 0.2 + 0.7,
        costBudgetUsd: 1,
        spentTokens: 0,
        tokenBudget: null,
        pilotOnly: false,
        costReadable: true,
      }).shouldStop
    ).toBe(true);

    expect(
      evaluateLiveStopCondition({
        modelRequested: "p::a",
        modelUsed: "p::a",
        allowFallback: false,
        spentCostUsd: 0,
        costBudgetUsd: null,
        spentTokens: 500,
        tokenBudget: 500,
        pilotOnly: false,
        tokensReadable: true,
      }).shouldStop
    ).toBe(true);

    expect(
      evaluateLiveStopCondition({
        modelRequested: "p::a",
        modelUsed: "p::a",
        allowFallback: false,
        spentCostUsd: 0,
        costBudgetUsd: 1,
        spentTokens: 0,
        tokenBudget: null,
        pilotOnly: false,
        costReadable: false,
      }).shouldStop
    ).toBe(true);

    expect(
      evaluateLiveStopCondition({
        modelRequested: "p::a",
        modelUsed: "p::a",
        allowFallback: false,
        spentCostUsd: 0,
        costBudgetUsd: null,
        spentTokens: 0,
        tokenBudget: 500,
        pilotOnly: false,
        tokensReadable: false,
      }).shouldStop
    ).toBe(true);

    // Mocked /api/chat SSE with turnOutcome=failed + secret in error string
    const secret = "sk-testsecret9988776655";
    const fetchStub = vi.fn(async () =>
      new Response(
        [
          `event: meta\ndata: {"conversationId":"c1","modelUsed":"p::a","usage":{"inputTokens":100,"outputTokens":50,"cachedTokens":40,"cacheIncludedInInput":true},"cost":{"amount":0.02,"currency":"USD","pricingDate":"2026-12-20"}}\n\n`,
          `event: error\ndata: {"message":"Failed using ${secret}"}\n\n`,
          `event: done\ndata: {"conversationId":"c1","modelUsed":"p::a","turnOutcome":{"status":"failed"}}\n\n`,
        ].join("")
      )
    );
    vi.stubGlobal("fetch", fetchStub);
    const liveRes = await runLiveBitterTurn({
      baseUrl: "http://127.0.0.1:3000",
      token: secret,
      cwd: makeTmp("bitter-s04-live-"),
      modelPreset: "p::a",
      prompt: "test",
      timeoutMs: 5000,
    });
    expect(liveRes.ok).toBe(false);
    expect(liveRes.agentStatus).toBe("failed");
    expect(liveRes.error).not.toContain(secret);
    expect(liveRes.tokens.cachedTokens).toBe(40);
    expect(computeEffectiveTotalTokens(liveRes.tokens)).toBe(150);

    const sanitized = sanitizeForReport({ note: `Bearer ${secret}`, apiKey: secret, ok: true });
    expect(JSON.stringify(sanitized)).not.toContain(secret);
  });

  it("04.07 & 04.08: keeps unknown telemetry null, avoids cache double-count, persists incrementally, and resumes without duplicates", () => {
    // Cache included vs excluded
    expect(
      computeEffectiveTotalTokens({
        inputTokens: 1000,
        outputTokens: 200,
        cachedTokens: 600,
        cacheIncludedInInput: true,
        totalTokens: null,
      })
    ).toBe(1200);
    expect(
      computeEffectiveTotalTokens({
        inputTokens: 400,
        outputTokens: 200,
        cachedTokens: 600,
        cacheIncludedInInput: false,
        totalTokens: null,
      })
    ).toBe(1200);
    expect(
      computeEffectiveTotalTokens({
        inputTokens: null,
        outputTokens: null,
        cachedTokens: null,
        cacheIncludedInInput: null,
        totalTokens: null,
      })
    ).toBeNull();

    // Incremental checkpoint + interrupted trailing line + duplicate result
    const outDir = makeTmp("bitter-s04-ckpt-");
    const outputPath = path.join(outDir, "run.json");
    const ckpt = checkpointPathForOutput(outputPath);
    const tasks = buildMiniSweBenchTasks().slice(0, 3);
    const manifest = buildEvalManifest({
      runId: "resume-run-1",
      mode: "simulated",
      tasks,
      commitSha: "1111111",
      timeoutMs: 5000,
      repeat: 1,
      modelRequested: "p::a",
    });

    writeManifestCheckpoint(ckpt, manifest);
    const r1 = makeResult({ id: tasks[0].id, passed: true, durationMs: 100 });
    const r2 = makeResult({ id: tasks[1].id, passed: false, durationMs: 200 });
    appendTaskCheckpoint(ckpt, manifest, r1);
    appendTaskCheckpoint(ckpt, manifest, r1); // duplicate
    appendTaskCheckpoint(ckpt, manifest, r2);
    fs.appendFileSync(ckpt, '{"type":"result","broken_trunc', "utf8"); // simulated crash

    const loaded = loadCheckpointedResults(ckpt);
    expect(loaded.manifest?.runId).toBe("resume-run-1");
    expect(loaded.results.map((r) => r.id)).toEqual([tasks[0].id, tasks[1].id]);
    expect(loaded.duplicateDropped).toBe(1);
    expect(loaded.corruptedLines).toBe(1);

    // Resume adds task 3 without duplicating 1 or 2
    const r3 = makeResult({ id: tasks[2].id, passed: true, durationMs: 300 });
    appendTaskCheckpoint(ckpt, manifest, r3);
    saveCheckpointSnapshot(outputPath, manifest, [...loaded.results, r3]);
    const finalLoaded = JSON.parse(fs.readFileSync(outputPath, "utf8")) as { results: SweTaskEvalResult[] };
    expect(finalLoaded.results).toHaveLength(3);
  });

  it("04.09: hand-verified metrics, 3/4 vs 2/4 regression comparison, zero denominators, timeouts, and mode isolation", () => {
    const tasks = buildMiniSweBenchTasks().slice(0, 4);
    const baseManifest = buildEvalManifest({
      runId: "base",
      mode: "simulated",
      tasks,
      commitSha: "aaa1111",
      timeoutMs: 5000,
      repeat: 1,
      modelRequested: "p::a",
    });
    const candManifest = buildEvalManifest({
      runId: "cand",
      mode: "simulated",
      tasks,
      commitSha: "bbb2222",
      timeoutMs: 5000,
      repeat: 1,
      modelRequested: "p::a",
    });

    // Baseline: 3/4 pass (T1 pass, T2 pass, T3 pass, T4 fail)
    const baseResults = [
      makeResult({ id: tasks[0].id, passed: true, durationMs: 100, tokens: { inputTokens: 100, outputTokens: 50, cachedTokens: 50, cacheIncludedInInput: true, totalTokens: null }, cost: { amount: 0.1, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
      makeResult({ id: tasks[1].id, passed: true, durationMs: 200, tokens: { inputTokens: 100, outputTokens: 50, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null }, cost: { amount: 0.1, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
      makeResult({ id: tasks[2].id, passed: true, durationMs: 300, tokens: { inputTokens: 100, outputTokens: 50, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null }, cost: { amount: 0.1, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
      makeResult({ id: tasks[3].id, passed: false, durationMs: 400, agentStatus: "failed", agentClaimedSuccess: false, tokens: { inputTokens: 100, outputTokens: 50, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null }, cost: { amount: 0.1, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
    ];
    // Candidate: 2/4 pass (T1 pass, T2 fail + false claim!, T3 fail (timeout!), T4 pass)
    const candResults = [
      makeResult({ id: tasks[0].id, passed: true, durationMs: 120, tokens: { inputTokens: 80, outputTokens: 40, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null }, cost: { amount: 0.08, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
      makeResult({ id: tasks[1].id, passed: false, durationMs: 250, agentStatus: "verified", agentClaimedSuccess: true, tokens: { inputTokens: 80, outputTokens: 40, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null }, cost: { amount: 0.08, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
      makeResult({ id: tasks[2].id, passed: false, timedOut: true, failureKind: "timeout", durationMs: 5000, agentStatus: "cancelled", agentClaimedSuccess: false, tokens: { inputTokens: 80, outputTokens: 40, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null }, cost: { amount: 0.08, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
      makeResult({ id: tasks[3].id, passed: true, durationMs: 400, tokens: { inputTokens: 80, outputTokens: 40, cachedTokens: null, cacheIncludedInInput: null, totalTokens: null }, cost: { amount: 0.08, currency: "USD", pricingDate: "2026-12-20", pricingVersion: "v1" } }),
    ];

    const baseReport = buildEvalVersionReport(baseManifest, baseResults);
    const candReport = buildEvalVersionReport(candManifest, candResults);

    expect(baseReport.metrics.taskSuccess.numerator).toBe(3);
    expect(baseReport.metrics.taskSuccess.denominator).toBe(4);
    expect(baseReport.metrics.totalTokensKnown).toBe(600);
    expect(baseReport.metrics.tokenEfficiency.value).toBe(200); // 600 / 3
    expect(baseReport.metrics.costPerSolution.value).toBeCloseTo(0.4 / 3, 5);

    expect(candReport.metrics.falseSuccessClaims.numerator).toBe(1);
    expect(candReport.metrics.falseSuccessClaims.denominator).toBe(3); // T1, T2, T4 claimed success
    expect(candReport.metrics.timeoutAttempts).toBe(1);
    expect(candReport.metrics.latency.timeoutCount).toBe(1);
    expect(candReport.metrics.latency.count).toBe(3); // timeout excluded from median/p95

    const comp = compareEvalVersions(baseReport, candReport);
    expect(comp.comparable).toBe(true);
    expect(comp.matchedPairs).toBe(4);
    expect(comp.baselinePassedInMatched).toBe(3);
    expect(comp.candidatePassedInMatched).toBe(2);
    expect(comp.improved).toEqual([`1:${tasks[3].id}`]);
    expect(comp.regressed).toEqual([`1:${tasks[1].id}`, `1:${tasks[2].id}`]);
    expect(comp.regressionRate.value).toBeCloseTo(2 / 3, 5);
    expect(comp.successDeltaPoints).toBe(-25);

    const md = renderEvalComparisonMarkdown(comp);
    expect(md).toContain("66.7% (2/3)");
    expect(md).toContain("-25 poin");

    // Zero denominator renders "tidak tersedia"
    const emptyMetrics = computeEvalMetrics([]);
    expect(emptyMetrics.taskSuccess.value).toBeNull();
    expect(emptyMetrics.taskSuccess.display).toBe(NOT_AVAILABLE_LABEL);
    expect(renderEvalReportMarkdown(buildEvalVersionReport(baseManifest, []))).toContain(NOT_AVAILABLE_LABEL);

    // Mixing dry-run and simulated must fail equivalence
    const dryManifest = { ...candManifest, mode: "dry-run" as const };
    const mismatch = compareEvalVersions(baseReport, buildEvalVersionReport(dryManifest, candResults));
    expect(mismatch.comparable).toBe(false);
    expect(mismatch.reasons.some((r) => r.includes("Cannot mix modes"))).toBe(true);
  });

  it("E1: rejected resume leaves JSON, JSONL, and Markdown untouched across task, repeat, budget, and runId mismatches", () => {
    const dir = makeTmp("bitter-s04-e1-");
    const output = path.join(dir, "run.json");
    const ckpt = checkpointPathForOutput(output);
    const md = path.join(dir, "run.md");
    const runCli = (extraArgs: string[]) =>
      spawnSync(
        process.execPath,
        [
          "--conditions=react-server",
          "--import",
          "tsx",
          "scripts/eval-swebench.ts",
          "--dry-run",
          `--output=${output}`,
          `--report-md=${md}`,
          ...extraArgs,
        ],
        {
          encoding: "utf8",
          windowsHide: true,
          env: { ...process.env, BITTER_DATA_DIR: path.join(dir, "data") },
          timeout: 60_000,
        }
      );

    const first = runCli(["--only=SWE-07", "--run-id=run-a"]);
    expect(first.status, first.stderr).toBe(0);
    const beforeJson = fs.readFileSync(output, "utf8");
    const beforeJsonl = fs.readFileSync(ckpt, "utf8");
    const beforeMd = fs.readFileSync(md, "utf8");

    for (const args of [
      ["--only=SWE-08", "--resume", "--run-id=run-a"],
      ["--only=SWE-07", "--resume", "--repeat=2", "--run-id=run-a"],
      ["--only=SWE-07", "--resume", "--max-cost-usd=5", "--run-id=run-a"],
      ["--only=SWE-07", "--resume", "--run-id=run-b"],
    ]) {
      const bad = runCli(args);
      expect(bad.status, `${args.join(" ")}: ${bad.stdout}`).toBe(1);
      expect(fs.readFileSync(output, "utf8")).toBe(beforeJson);
      expect(fs.readFileSync(ckpt, "utf8")).toBe(beforeJsonl);
      expect(fs.readFileSync(md, "utf8")).toBe(beforeMd);
    }

    // Valid resume remains idempotent
    const same = runCli(["--only=SWE-07", "--resume", "--run-id=run-a"]);
    expect(same.status, same.stderr).toBe(0);
    const parsed = JSON.parse(fs.readFileSync(output, "utf8")) as { results: SweTaskEvalResult[] };
    expect(parsed.results.map((r) => r.id)).toEqual(["SWE-07"]);
  }, 120_000);
});
