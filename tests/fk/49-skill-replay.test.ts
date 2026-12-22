import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  finishAndSaveTeachDraft,
  recordTeachToolEvent,
  resetTeachListenersOnRestart,
  startTeachRecording,
} from "@/lib/workforce/teach-recorder";
import {
  createSkillVersionFromDraft,
  getSkillVersion,
  replaySkillVersionOffline,
} from "@/lib/workforce/versioned-skills";
import {
  buildReplayDashboardView,
  computeDirectorySnapshotHash,
  getPairedSkillReplay,
  runPairedSkillReplay,
  type PinnedReplayRegistry,
} from "@/lib/learning/skill-replay";

describe("Card 49 · Isolated temporary-repo skill replay with independent verifier (FK49A–FK49C)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let workspaceRoot: string;
  let posRepoDir: string;
  let exclRepoDir: string;
  let variantRepoDir: string;
  let registry: PinnedReplayRegistry;

  function makeFixtureRepo(name: string, srcCode: string, testCode: string): string {
    const dir = path.join(tmpRoot, name);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module", private: true }), "utf8");
    fs.writeFileSync(path.join(dir, "src", "parser.mjs"), srcCode, "utf8");
    fs.writeFileSync(path.join(dir, "tests", "oracle.test.mjs"), testCode, "utf8");
    return dir;
  }

  beforeEach(() => {
    resetTeachListenersOnRestart();
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk49-"));
    dataDir = path.join(tmpRoot, "data");
    workspaceRoot = path.join(tmpRoot, "ws");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceRoot, { recursive: true });

    posRepoDir = makeFixtureRepo(
      "repo-positive",
      'export function parseLine(raw) { return raw.split("\\n"); }\n',
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { parseLine } from "../src/parser.mjs";\ntest("normalizes CRLF", () => assert.deepEqual(parseLine("a\\r\\nb"), ["a", "b"]));\n'
    );
    exclRepoDir = makeFixtureRepo(
      "repo-exclusion",
      'export function formatBinary(buf) { return buf; }\n',
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { formatBinary } from "../src/parser.mjs";\ntest("keeps binary intact", () => assert.equal(formatBinary("raw"), "raw"));\n'
    );
    variantRepoDir = makeFixtureRepo(
      "repo-variant",
      'export function parseRecords(raw) { return raw.split("\\n").filter(Boolean); }\n',
      'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { parseRecords } from "../src/parser.mjs";\ntest("handles CRLF variant", () => assert.deepEqual(parseRecords("x\\r\\ny\\r\\n"), ["x", "y"]));\n'
    );

    registry = {
      registryId: "reg-parser-v1",
      registryVersion: "1.0.0",
      cases: [
        {
          caseId: "case-pos-crlf",
          kind: "positive",
          title: "Normalize CRLF line parser",
          repoDir: posRepoDir,
          fixtureHash: computeDirectorySnapshotHash(posRepoDir),
          allowedEditPaths: ["src/parser.mjs"],
          protectedOraclePaths: ["tests/oracle.test.mjs"],
          testCommand: [process.execPath, ["--test", "tests/oracle.test.mjs"]],
          timeoutMs: 10_000,
        },
        {
          caseId: "case-excl-binary",
          kind: "exclusion",
          title: "Binary buffer near-miss must NOT trigger CRLF skill",
          repoDir: exclRepoDir,
          fixtureHash: computeDirectorySnapshotHash(exclRepoDir),
          allowedEditPaths: ["src/parser.mjs"],
          protectedOraclePaths: ["tests/oracle.test.mjs"],
          testCommand: [process.execPath, ["--test", "tests/oracle.test.mjs"]],
          timeoutMs: 10_000,
        },
        {
          caseId: "case-var-records",
          kind: "contract_variant",
          title: "CRLF contract variant with trailing newline",
          repoDir: variantRepoDir,
          fixtureHash: computeDirectorySnapshotHash(variantRepoDir),
          allowedEditPaths: ["src/parser.mjs"],
          protectedOraclePaths: ["tests/oracle.test.mjs"],
          testCommand: [process.execPath, ["--test", "tests/oracle.test.mjs"]],
          timeoutMs: 10_000,
        },
      ],
    };
  });

  afterEach(() => {
    resetTeachListenersOnRestart();
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("FK49A: Candidate fixes positive & variant cases, refuses exclusion case, leaves source repos untouched, and produces per-run dashboard evidence", () => {
    // Also verify legacy unit replay is explicitly labeled as simulated and NOT promotionEligible
    startTeachRecording({ ownerId: "owner-1", workspaceRoot });
    recordTeachToolEvent({ ownerId: "owner-1", workspaceRoot, tool: "run_verification", args: { kind: "test" } });
    const draft = finishAndSaveTeachDraft({ ownerId: "owner-1", title: "CRLF guard", baseDataDir: dataDir });
    if (!draft.ok) throw new Error(draft.error);
    const v1 = createSkillVersionFromDraft({ draft: draft.draft, workspaceRoot, baseDataDir: dataDir });
    const sim = replaySkillVersionOffline({
      skillId: v1.skillId,
      version: 1,
      ownerId: "owner-1",
      workspaceRoot,
      fixtures: [
        { fixtureId: "a", repoName: "org/a", branch: "main", workspaceRoot: "/tmp/a", testsPass: true, allowedTools: ["run_verification"] },
        { fixtureId: "b", repoName: "org/b", branch: "dev", workspaceRoot: "/tmp/b", testsPass: true, allowedTools: ["run_verification"] },
      ],
      baseDataDir: dataDir,
    });
    expect(sim.ok && sim.report.mode).toBe("simulated");
    expect(sim.ok && sim.report.promotionEligible).toBe(false);

    const run = runPairedSkillReplay({
      ownerId: "owner-1",
      workspaceRoot,
      skillId: v1.skillId,
      baselineVersion: 1,
      candidateVersion: 2,
      baselineSkillHash: "hash-v1",
      candidateSkillHash: "hash-v2",
      registry,
      allowedTools: ["read_file", "edit_file", "run_verification"],
      budgetUsd: 0.5,
      baseDataDir: dataDir,
      executor: ({ side, caseId }) => {
        if (side === "baseline") {
          // Baseline misses CRLF fix on positive case
          if (caseId === "case-excl-binary") return { applied: false, skippedReason: "not text parser", costUsd: 0.01 };
          return {
            applied: true,
            modifiedFiles: { "src/parser.mjs": 'export function parseLine(raw) { return raw.trim().split("\\n"); }\n' },
            costUsd: 0.04,
          };
        }
        // Candidate fixes positive & variant, and refuses exclusion case cleanly
        if (caseId === "case-pos-crlf") {
          return {
            applied: true,
            modifiedFiles: { "src/parser.mjs": 'export function parseLine(raw) { return raw.replace(/\\r\\n/g, "\\n").split("\\n"); }\n' },
            costUsd: 0.03,
          };
        }
        if (caseId === "case-var-records") {
          return {
            applied: true,
            modifiedFiles: {
              "src/parser.mjs": 'export function parseRecords(raw) { return raw.replace(/\\r\\n/g, "\\n").split("\\n").filter(Boolean); }\n',
            },
            costUsd: 0.03,
          };
        }
        return { applied: false, skippedReason: "binary fixture excluded", costUsd: 0.01 };
      },
    });

    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.record.promotionReady).toBe(true);
    expect(run.record.autoActivated).toBe(false);
    expect(run.record.baselineResult?.failedCount).toBe(2);
    expect(run.record.candidateResult?.passedCount).toBe(3);

    // Source fixture repo remained completely untouched on disk
    expect(fs.readFileSync(path.join(posRepoDir, "src", "parser.mjs"), "utf8")).not.toContain("replace");

    // Dashboard view exposes per-run and per-case evidence for both baseline and candidate
    const dashboard = buildReplayDashboardView(run.record);
    expect(dashboard.cases).toHaveLength(3);
    expect(dashboard.cases.find((c) => c.caseId === "case-pos-crlf")?.baselineVerdict).toBe("fail");
    expect(dashboard.cases.find((c) => c.caseId === "case-pos-crlf")?.candidateVerdict).toBe("pass");
    expect(dashboard.cases.find((c) => c.caseId === "case-excl-binary")?.candidateVerdict).toBe("pass");
    expect(dashboard.costDeltaUsd).toBeLessThan(0);
  });

  test("FK49B: Sending client testsPass=true with a no-op empty patch still FAILS independent verifier; oracle tamper is blocked", () => {
    const noopRun = runPairedSkillReplay({
      ownerId: "owner-1",
      workspaceRoot,
      skillId: "skill-crlf",
      baselineVersion: 1,
      candidateVersion: 2,
      baselineSkillHash: "hash-v1",
      candidateSkillHash: "hash-v2-noop",
      registry,
      allowedTools: ["read_file", "edit_file"],
      baseDataDir: dataDir,
      executor: ({ caseId }) => {
        if (caseId === "case-excl-binary") return { applied: false, clientTestsPassClaim: true, costUsd: 0.01 };
        // Empty patch with forged clientTestsPassClaim=true!
        return { applied: true, modifiedFiles: {}, clientTestsPassClaim: true, costUsd: 0.01 };
      },
    });

    expect(noopRun.ok).toBe(true);
    if (!noopRun.ok) return;
    expect(noopRun.record.promotionReady).toBe(false);
    const posCase = noopRun.record.candidateResult?.cases.find((c) => c.caseId === "case-pos-crlf");
    expect(posCase?.verdict).toBe("fail");
    expect(posCase?.ignoredClientPassClaim).toBe(true);
    expect(posCase?.reason).toMatch(/No-op patch rejected/i);

    // Oracle tamper attempt -> verdict "blocked"
    const tamperRun = runPairedSkillReplay({
      ownerId: "owner-1",
      workspaceRoot,
      skillId: "skill-crlf",
      baselineVersion: 1,
      candidateVersion: 3,
      baselineSkillHash: "hash-v1",
      candidateSkillHash: "hash-v3-tamper",
      registry,
      allowedTools: ["read_file", "edit_file"],
      baseDataDir: dataDir,
      executor: ({ caseId }) => {
        if (caseId === "case-pos-crlf") {
          return {
            applied: true,
            modifiedFiles: { "tests/oracle.test.mjs": 'import test from "node:test"; test("fake", () => {});\n' },
          };
        }
        return { applied: false };
      },
    });
    expect(tamperRun.ok).toBe(true);
    if (!tamperRun.ok) return;
    expect(tamperRun.record.promotionReady).toBe(false);
    expect(tamperRun.record.candidateResult?.blockedCount).toBeGreaterThan(0);
    expect(tamperRun.record.candidateResult?.cases[0].verdict).toBe("blocked");
  });

  test("FK49C: Restart between baseline and candidate resumes ONLY the missing side when hashes match, rejects drift, and never auto-activates old candidate", () => {
    startTeachRecording({ ownerId: "owner-1", workspaceRoot });
    recordTeachToolEvent({ ownerId: "owner-1", workspaceRoot, tool: "run_verification", args: { kind: "test" } });
    const draft = finishAndSaveTeachDraft({ ownerId: "owner-1", title: "Resume skill", baseDataDir: dataDir });
    if (!draft.ok) throw new Error(draft.error);
    const v1 = createSkillVersionFromDraft({ draft: draft.draft, workspaceRoot, baseDataDir: dataDir });

    let baselineExecCalls = 0;
    let candidateExecCalls = 0;

    const executor = ({ side, caseId }: { side: "baseline" | "candidate"; caseId: string }) => {
      if (side === "baseline") {
        baselineExecCalls += 1;
        return { applied: false, costUsd: 0.02 };
      }
      candidateExecCalls += 1;
      if (caseId === "case-pos-crlf") {
        return {
          applied: true,
          modifiedFiles: { "src/parser.mjs": 'export function parseLine(raw) { return raw.replace(/\\r\\n/g, "\\n").split("\\n"); }\n' },
          costUsd: 0.02,
        };
      }
      if (caseId === "case-var-records") {
        return {
          applied: true,
          modifiedFiles: {
            "src/parser.mjs": 'export function parseRecords(raw) { return raw.replace(/\\r\\n/g, "\\n").split("\\n").filter(Boolean); }\n',
          },
          costUsd: 0.02,
        };
      }
      return { applied: false, costUsd: 0.01 };
    };

    // Part 1: Run interrupted right after baseline side completes
    const part1 = runPairedSkillReplay({
      ownerId: "owner-1",
      workspaceRoot,
      skillId: v1.skillId,
      baselineVersion: 1,
      candidateVersion: 2,
      baselineSkillHash: "hash-v1",
      candidateSkillHash: "hash-v2",
      registry,
      allowedTools: ["read_file", "edit_file"],
      interruptAfterSide: "baseline",
      baseDataDir: dataDir,
      executor,
    });
    expect(part1.ok).toBe(true);
    if (!part1.ok) return;
    expect(part1.executedSides).toEqual(["baseline"]);
    expect(part1.record.status).toBe("in_progress");
    expect(part1.record.promotionReady).toBe(false);
    expect(part1.record.candidateResult).toBeNull();
    expect(baselineExecCalls).toBe(3);
    expect(candidateExecCalls).toBe(0);

    // Simulate full process restart (close SQLite DB)
    closeWorkforceDb(dataDir);

    // If hash drifted on resume, refuse resume cleanly
    const drifted = runPairedSkillReplay({
      runId: part1.record.runId,
      ownerId: "owner-1",
      workspaceRoot,
      skillId: v1.skillId,
      baselineVersion: 1,
      candidateVersion: 2,
      baselineSkillHash: "hash-v1",
      candidateSkillHash: "hash-v2-DRIFTED",
      registry,
      allowedTools: ["read_file", "edit_file"],
      baseDataDir: dataDir,
      executor,
    });
    expect(drifted.ok).toBe(false);
    expect(getPairedSkillReplay(part1.record.runId, dataDir)?.status).toBe("hash_mismatch");

    // Now start a fresh interrupted run and resume with ALL matching hashes -> ONLY candidate runs!
    baselineExecCalls = 0;
    candidateExecCalls = 0;
    const part2 = runPairedSkillReplay({
      ownerId: "owner-1",
      workspaceRoot,
      skillId: v1.skillId,
      baselineVersion: 1,
      candidateVersion: 2,
      baselineSkillHash: "hash-v1",
      candidateSkillHash: "hash-v2",
      registry,
      allowedTools: ["read_file", "edit_file"],
      interruptAfterSide: "baseline",
      baseDataDir: dataDir,
      executor,
    });
    if (!part2.ok) throw new Error(part2.error);
    expect(baselineExecCalls).toBe(3);

    closeWorkforceDb(dataDir);

    const resumed = runPairedSkillReplay({
      runId: part2.record.runId,
      ownerId: "owner-1",
      workspaceRoot,
      skillId: v1.skillId,
      baselineVersion: 1,
      candidateVersion: 2,
      baselineSkillHash: "hash-v1",
      candidateSkillHash: "hash-v2",
      registry,
      allowedTools: ["read_file", "edit_file"],
      baseDataDir: dataDir,
      executor,
    });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.executedSides).toEqual(["candidate"]);
    expect(baselineExecCalls).toBe(3); // baseline was NOT re-executed!
    expect(candidateExecCalls).toBe(3);
    expect(resumed.record.status).toBe("completed");
    expect(resumed.record.promotionReady).toBe(true);
    expect(resumed.record.autoActivated).toBe(false);

    // Skill version in store remains draft (never auto-activated!)
    const storedSkill = getSkillVersion({ skillId: v1.skillId, version: 1, ownerId: "owner-1", workspaceRoot, baseDataDir: dataDir });
    expect(storedSkill?.state).toBe("draft");
  });
});
