import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  completePlanTask,
  createTaskPlanGraph,
  startPlanTask,
} from "@/lib/workflow/task-plan";
import {
  loadReplanBudgetFromDisk,
  SharedReplanBudget,
} from "@/lib/workflow/replan";
import { executeBoundedReplanGate } from "@/lib/workflow/replan-runtime";
import { runReviewFixVerifyLoop } from "@/lib/workflow/runners/mutating-pipeline";
import type { MutatingExecutionContext } from "@/lib/workflow/types";
import type { WorktreeDiffSnapshot } from "@/lib/workflow/types";
import type { ReviewStageOutcome } from "@/lib/workflow/stages/review";
import type { VerificationStageOutcome } from "@/lib/workflow/stages/verification";

let diffQueue: WorktreeDiffSnapshot[] = [];
let reviewQueue: ReviewStageOutcome[] = [];
let verifyQueue: VerificationStageOutcome[] = [];
let autoFixCalls = 0;
let autoFixHandler: () => Promise<boolean> = async () => true;

vi.mock("@/lib/engineering-store", () => ({
  updateWorkflowRun: () => undefined,
  upsertWorkflowStageRun: () => undefined,
}));

vi.mock("@/lib/workflow/git/diff", () => ({
  inspectWorktreeDiff: async () =>
    diffQueue.shift() ?? {
      changedFiles: ["src/parser.ts"],
      fullChangedFiles: ["src/parser.ts"],
      diffPreview: "- const a = 1;\n+ const a = 2;",
      insertions: 1,
      deletions: 1,
      patchFingerprint: "v2:default-fp",
      manifestComplete: true,
    },
}));

vi.mock("@/lib/workflow/stages/review", () => ({
  runIndependentReviewStage: async () =>
    reviewQueue.shift() ?? {
      aborted: false,
      reviewSucceeded: true,
      reviewIncomplete: false,
      patchFingerprint: "v2:clean-fp",
      sameModelWarning: false,
      summary: "Clean review",
      findings: [],
    },
}));

vi.mock("@/lib/workflow/stages/verification", () => ({
  runVerificationGateStage: async () =>
    verifyQueue.shift() ?? {
      aborted: false,
      verifyStatus: "passed",
      verifyCommand: "vitest",
      verifyOutput: "1 passed",
      exitCode: 0,
      patchFingerprint: "v2:clean-fp",
      verificationEvidence: [],
    },
}));

vi.mock("@/lib/workflow/stages/auto-fix", () => ({
  runAutoFixStage: async () => {
    autoFixCalls += 1;
    return autoFixHandler();
  },
}));

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeCtx(params: {
  runId: string;
  gitRoot: string;
  signal: AbortSignal;
  replanBudget?: SharedReplanBudget;
  allowedScopeFiles?: string[];
  replanBackoffDelayMs?: number;
  effectUnknown?: boolean;
}): MutatingExecutionContext {
  return {
    run: {
      id: params.runId,
      taskId: null,
      workspaceId: "ws-68",
      workspaceName: "Bitter N68",
      workspaceCwd: params.gitRoot,
      title: "Fix parser safely",
      prompt: "Fix parser CRLF handling without touching unrelated modules",
      preset: "build_review_verify",
      autonomy: "semi_auto",
      status: "running",
      currentStage: "review",
      model: "fixture::coder",
      worktreePath: params.gitRoot,
      worktreeBranch: "bitter/n68",
      targetBranch: "main",
      changedFiles: ["src/parser.ts"],
      diffPreview: "",
      reviewSummary: null,
      reviewFindings: [],
      autoFixRounds: 0,
      verifyStatus: "pending",
      verifyCommand: null,
      verifyOutput: null,
      error: null,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      finishedAt: null,
      stages: [
        { id: "s0", runId: params.runId, stageIndex: 0, stageKey: "implement", role: "Implement", status: "done", stepsCount: 1 },
        { id: "s1", runId: params.runId, stageIndex: 1, stageKey: "review", role: "Review", status: "pending", stepsCount: 0 },
        { id: "s2", runId: params.runId, stageIndex: 2, stageKey: "autofix", role: "Auto-Fix", status: "pending", stepsCount: 0 },
        { id: "s3", runId: params.runId, stageIndex: 3, stageKey: "verify", role: "Verify", status: "pending", stepsCount: 0 },
        { id: "s4", runId: params.runId, stageIndex: 4, stageKey: "merge_gate", role: "Merge", status: "pending", stepsCount: 0 },
      ],
    },
    runId: params.runId,
    gitRoot: params.gitRoot,
    workCwd: params.gitRoot,
    models: {
      isExplicitCustomModel: false,
      effectiveSmart: ["fixture::coder"],
      effectiveFast: ["fixture::fast"],
      reviewerChain: ["fixture::reviewer"],
      liveModels: [],
    },
    emptyFileMap: new Map(),
    signal: params.signal,
    stageIdxOf: (key) => ({ implement: 0, review: 1, autofix: 2, verify: 3, merge_gate: 4 }[key] ?? 0),
    replanBudget: params.replanBudget,
    allowedScopeFiles: params.allowedScopeFiles,
    replanBackoffDelayMs: params.replanBackoffDelayMs,
    effectUnknown: params.effectUnknown,
  };
}

beforeEach(() => {
  diffQueue = [];
  reviewQueue = [];
  verifyQueue = [];
  autoFixCalls = 0;
  autoFixHandler = async () => true;
});

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Card 68 · Bounded replan wired into active workflow loop (N68A–N68C / Q06, Q08)", () => {
  it("N68A: first verification failure triggers 1 evidence-backed replan revising only the affected DAG node, preserves independent done node, and passes on round 2", async () => {
    const root = makeTempDir("bitter-n68a-");
    const persistPath = path.join(root, "replan.json");
    const budget = new SharedReplanBudget({ ownerId: "run-n68a", maxStrategyRevisions: 2, maxInfraRetries: 1, persistPath });

    // Build DAG with one independent completed node + one failing parser node
    const built = createTaskPlanGraph({
      planId: "plan-n68a",
      mode: "complex_plan",
      items: [
        { id: "independent-ui", goal: "Keep UI badge verified", dependsOn: [], allowedTargets: ["src/ui.ts"], role: "verifier" },
        { id: "parser-fix", goal: "Split lines", dependsOn: [], allowedTargets: ["src/parser.ts"], role: "implementer" },
      ],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    startPlanTask(built.plan, "independent-ui", 1);
    completePlanTask({
      plan: built.plan,
      taskId: "independent-ui",
      expectedRevision: 1,
      childReportedDone: true,
      evidence: { verified: true, summary: "UI green" },
    });

    // Subgraph revision via executeBoundedReplanGate keeps independent-ui intact
    const ac = new AbortController();
    const revGate = await executeBoundedReplanGate({
      budget: new SharedReplanBudget({ ownerId: "sub-check", maxStrategyRevisions: 2, maxInfraRetries: 1 }),
      goal: "Fix CRLF parser",
      patchFingerprint: "v2:fp-crlf",
      diffPreview: "- s.split('\\n')\r\n+ s.split(/\\r?\\n/)",
      verifyOutput: "Expected ['a','b'] got ['a\\r','b']",
      hasNewEvidence: true,
      allowedScopeFiles: ["src/parser.ts"],
      proposedScopeFiles: ["src/parser.ts"],
      signal: ac.signal,
      plan: built.plan,
      nextPlanItems: [
        { id: "independent-ui", goal: "Keep UI badge verified", dependsOn: [], allowedTargets: ["src/ui.ts"], role: "verifier" },
        { id: "parser-fix", goal: "Split lines with /\\r?\\n/ preserving LF", dependsOn: [], allowedTargets: ["src/parser.ts"], role: "implementer" },
      ],
    });
    expect(revGate.allowed).toBe(true);
    expect(revGate.preservedDoneIds).toEqual(["independent-ui"]);

    // Now exercise the live workflow loop: round 1 fails verify -> 1 auto-fix dispatch -> round 2 passes!
    diffQueue = [
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- return s.split('\\n');\n+ return s.trim().split('\\n');", insertions: 1, deletions: 1, patchFingerprint: "v2:fp-1" },
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- return s.split('\\n');\n+ return s.split(/\\r?\\n/);", insertions: 1, deletions: 1, patchFingerprint: "v2:fp-2" },
    ];
    reviewQueue = [
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:fp-1", sameModelWarning: false, summary: "No review blockers", findings: [] },
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:fp-2", sameModelWarning: false, summary: "Clean", findings: [] },
    ];
    verifyQueue = [
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "CRLF assertion failed on line 1", exitCode: 1, patchFingerprint: "v2:fp-1", verificationEvidence: [] },
      { aborted: false, verifyStatus: "passed", verifyCommand: "vitest", verifyOutput: "2 passed", exitCode: 0, patchFingerprint: "v2:fp-2", verificationEvidence: [] },
    ];

    const out = await runReviewFixVerifyLoop(
      makeCtx({ runId: "run-n68a", gitRoot: root, signal: ac.signal, replanBudget: budget, allowedScopeFiles: ["src/parser.ts"] }),
      0
    );
    expect(out.verifyStatus).toBe("passed");
    expect(autoFixCalls).toBe(1);
    expect(out.replanSnapshot.strategyRevisionsUsed).toBe(1);
  });

  it("N68B: A->B->A oscillation, cosmetic-only edit, unauthorized scope expansion, and unknown effect each halt next dispatch with visible reason and handoff", async () => {
    const root = makeTempDir("bitter-n68b-");
    const ac = new AbortController();

    // 1. A -> B -> A oscillation through live runReviewFixVerifyLoop stops BEFORE 3rd auto-fix dispatch
    const oscBudget = new SharedReplanBudget({ ownerId: "osc", maxStrategyRevisions: 4, maxInfraRetries: 1 });
    diffQueue = [
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- x = 1\n+ x = 2", insertions: 1, deletions: 1, patchFingerprint: "v2:fp-A" },
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- x = 1\n+ x = 3", insertions: 1, deletions: 1, patchFingerprint: "v2:fp-B" },
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- x = 1\n+ x = 2", insertions: 1, deletions: 1, patchFingerprint: "v2:fp-A" },
    ];
    reviewQueue = [
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:fp-A", sameModelWarning: false, summary: "r1", findings: [] },
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:fp-B", sameModelWarning: false, summary: "r2", findings: [] },
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:fp-A", sameModelWarning: false, summary: "r3", findings: [] },
    ];
    verifyQueue = [
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "fail A", exitCode: 1, patchFingerprint: "v2:fp-A", verificationEvidence: [] },
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "fail B", exitCode: 1, patchFingerprint: "v2:fp-B", verificationEvidence: [] },
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "fail A again", exitCode: 1, patchFingerprint: "v2:fp-A", verificationEvidence: [] },
    ];
    const oscOut = await runReviewFixVerifyLoop(
      makeCtx({ runId: "osc", gitRoot: root, signal: ac.signal, replanBudget: oscBudget, allowedScopeFiles: ["src/parser.ts"] }),
      0
    );
    expect(oscOut.loopStopReason).toBe("oscillation_ab_loop");
    expect(autoFixCalls).toBe(2); // Halted on 3rd round without dispatching a 3rd auto-fix!
    expect(oscOut.stuckHandoff?.stateSummary).toContain("oscillation_ab_loop");

    // 2. Cosmetic-only diff halts dispatch on round 2 (autoFixCalls increments by only 1)
    autoFixCalls = 0;
    const cosBudget = new SharedReplanBudget({ ownerId: "cos", maxStrategyRevisions: 3, maxInfraRetries: 1 });
    diffQueue = [
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- x = 1\n+ x = 2", insertions: 1, deletions: 1, patchFingerprint: "v2:cos-1" },
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- x = 1\n+ // whitespace note\n+ x =   2", insertions: 2, deletions: 1, patchFingerprint: "v2:cos-2" },
    ];
    reviewQueue = [
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:cos-1", sameModelWarning: false, summary: "c1", findings: [] },
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:cos-2", sameModelWarning: false, summary: "c2", findings: [] },
    ];
    verifyQueue = [
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "fail 1", exitCode: 1, patchFingerprint: "v2:cos-1", verificationEvidence: [] },
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "fail 2", exitCode: 1, patchFingerprint: "v2:cos-2", verificationEvidence: [] },
    ];
    const cosOut = await runReviewFixVerifyLoop(
      makeCtx({ runId: "cos", gitRoot: root, signal: ac.signal, replanBudget: cosBudget, allowedScopeFiles: ["src/parser.ts"] }),
      0
    );
    expect(cosOut.loopStopReason).toBe("cosmetic_patch");
    expect(autoFixCalls).toBe(1);
    expect(cosOut.stuckHandoff?.stateSummary).toContain("cosmetic_patch");

    // 3. Unauthorized scope expansion halts BEFORE even 1 auto-fix call (0 dispatches)
    autoFixCalls = 0;
    const scopeBudget = new SharedReplanBudget({ ownerId: "scope", maxStrategyRevisions: 2, maxInfraRetries: 1 });
    diffQueue = [
      { changedFiles: ["src/parser.ts", "src/secrets.ts"], fullChangedFiles: ["src/parser.ts", "src/secrets.ts"], diffPreview: "+ leak", insertions: 1, deletions: 0, patchFingerprint: "v2:scope-1" },
    ];
    reviewQueue = [
      {
        aborted: false,
        reviewSucceeded: true,
        reviewIncomplete: false,
        patchFingerprint: "v2:scope-1",
        sameModelWarning: false,
        summary: "out of scope",
        findings: [{ severity: "high", file: "src/secrets.ts", line: 1, issue: "touched forbidden file", fix: "revert" }],
      },
    ];
    const scopeOut = await runReviewFixVerifyLoop(
      makeCtx({ runId: "scope", gitRoot: root, signal: ac.signal, replanBudget: scopeBudget, allowedScopeFiles: ["src/parser.ts"] }),
      0
    );
    expect(scopeOut.loopStopReason).toBe("scope_expansion_denied");
    expect(autoFixCalls).toBe(0);
    expect(scopeOut.stuckHandoff?.stateSummary).toContain("src/secrets.ts");

    // 4. Unknown prior side effect refuses blind retry (0 dispatches)
    autoFixCalls = 0;
    const unkBudget = new SharedReplanBudget({ ownerId: "unk", maxStrategyRevisions: 2, maxInfraRetries: 1 });
    diffQueue = [
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "+ x", insertions: 1, deletions: 0, patchFingerprint: "v2:unk-1" },
    ];
    reviewQueue = [
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:unk-1", sameModelWarning: false, summary: "ok", findings: [] },
    ];
    verifyQueue = [
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "ETIMEDOUT", exitCode: 1, patchFingerprint: "v2:unk-1", verificationEvidence: [] },
    ];
    const unkOut = await runReviewFixVerifyLoop(
      makeCtx({ runId: "unk", gitRoot: root, signal: ac.signal, replanBudget: unkBudget, effectUnknown: true }),
      0
    );
    expect(unkOut.loopStopReason).toBe("unknown_side_effect");
    expect(autoFixCalls).toBe(0);
  });

  it("N68C: Stop during backoff + restart from disk ensures old timer never executes and valid resume preserves prior retry counts without double-write", async () => {
    const root = makeTempDir("bitter-n68c-");
    const persistPath = path.join(root, ".bitter", "replan", "run-n68c.json");
    const budget = new SharedReplanBudget({
      ownerId: "run-n68c",
      maxStrategyRevisions: 2,
      maxInfraRetries: 1,
      persistPath,
    });

    // Consume 1 strategy revision before Stop so persisted count = 1/2
    const firstGate = await executeBoundedReplanGate({
      budget,
      goal: "Fix parser",
      patchFingerprint: "v2:pre-stop-1",
      diffPreview: "- a = 1\n+ a = 2",
      verifyOutput: "assertion failed",
      hasNewEvidence: true,
      signal: new AbortController().signal,
    });
    expect(firstGate.allowed).toBe(true);
    expect(budget.snapshot().strategyRevisionsUsed).toBe(1);

    // Start a workflow round that enters a 5s generation-fenced backoff, then Stop after 25ms!
    const ac1 = new AbortController();
    diffQueue = [
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- a = 1\n+ a = 3", insertions: 1, deletions: 1, patchFingerprint: "v2:during-backoff" },
    ];
    reviewQueue = [
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:during-backoff", sameModelWarning: false, summary: "ok", findings: [] },
    ];
    verifyQueue = [
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "second failure", exitCode: 1, patchFingerprint: "v2:during-backoff", verificationEvidence: [] },
    ];

    setTimeout(() => {
      budget.stop();
      ac1.abort(new Error("User pressed Stop"));
    }, 30);

    const t0 = Date.now();
    const stoppedOut = await runReviewFixVerifyLoop(
      makeCtx({ runId: "run-n68c", gitRoot: root, signal: ac1.signal, replanBudget: budget, replanBackoffDelayMs: 5_000 }),
      0
    );
    expect(Date.now() - t0).toBeLessThan(1_500);
    expect(autoFixCalls).toBe(0); // Old backoff timer NEVER triggered an auto-fix write!
    expect(stoppedOut.loopStopReason).toMatch(/aborted|stale_generation|stopped/i);

    // Simulate restart: reload SharedReplanBudget from disk
    const reloaded = loadReplanBudgetFromDisk(persistPath);
    expect(reloaded).not.toBeNull();
    if (!reloaded) return;
    expect(reloaded.isStopped()).toBe(true);
    expect(reloaded.snapshot().strategyRevisionsUsed).toBe(2); // Persisted cap NOT reset by restart!

    // Valid resume bumps generation while preserving consumed budget (2/2 already spent -> 3rd attempt blocked, 0 writes!)
    const resumed = reloaded.resume("run-n68c-resumed");
    expect(resumed.generation).toBeGreaterThan(budget.snapshot().generation);
    expect(reloaded.snapshot().strategyRevisionsUsed).toBe(2);

    const ac2 = new AbortController();
    diffQueue = [
      { changedFiles: ["src/parser.ts"], fullChangedFiles: ["src/parser.ts"], diffPreview: "- a = 1\n+ a = 4", insertions: 1, deletions: 1, patchFingerprint: "v2:after-resume" },
    ];
    reviewQueue = [
      { aborted: false, reviewSucceeded: true, reviewIncomplete: false, patchFingerprint: "v2:after-resume", sameModelWarning: false, summary: "ok", findings: [] },
    ];
    verifyQueue = [
      { aborted: false, verifyStatus: "failed", verifyCommand: "vitest", verifyOutput: "still failing", exitCode: 1, patchFingerprint: "v2:after-resume", verificationEvidence: [] },
    ];
    const resumedOut = await runReviewFixVerifyLoop(
      makeCtx({ runId: "run-n68c", gitRoot: root, signal: ac2.signal, replanBudget: reloaded }),
      0,
      "resume"
    );
    expect(resumedOut.loopStopReason).toBe("strategy_cap_reached");
    expect(autoFixCalls).toBe(0); // No double-write or cap reset after restart!
  });
});
