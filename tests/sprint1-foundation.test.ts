import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isGenericNonProjectDir,
  resolveCanonicalProjectRoot,
} from "@/lib/memory/workspace-identity";
import {
  buildRepoOperationalBrief,
  cleanupPollutedRepoRuleBuckets,
  normalizeRepoRuleScope,
  persistRepoOperationalRules,
  ruleReferencesExistingFiles,
} from "@/lib/repo-learning";
import { closeMemoryIndexDb, upsertEpisodicMemory } from "@/lib/memory-index";
import { buildSystemPrompt } from "@/lib/chat/system-prompt-builder";
import { getPrefixCacheStats, resetPrefixCacheStats } from "@/lib/metrics/prefix-cache";
import { ToolLoopBreaker } from "@/lib/guards/loop-breaker";
import { classifyLoopGuardMode } from "@/lib/guards/loop-breaker-rules";
import { compareEvalMetrics } from "@/scripts/eval-compare";

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-sprint1-"));
const dataDir = path.join(tmpBase, "data");
const fakeDownloads = path.join(tmpBase, "Users", "Demo", "Downloads");
const repoA = path.join(fakeDownloads, "repo-alpha");
const repoASub = path.join(repoA, "packages", "web");
const repoB = path.join(fakeDownloads, "repo-beta");

fs.mkdirSync(path.join(repoA, ".git"), { recursive: true });
fs.mkdirSync(repoASub, { recursive: true });
fs.writeFileSync(path.join(repoA, "alive.test.mjs"), "export {};\n", "utf8");
fs.mkdirSync(repoB, { recursive: true });
fs.writeFileSync(path.join(repoB, "package.json"), JSON.stringify({ name: "repo-beta" }), "utf8");

afterAll(() => {
  closeMemoryIndexDb(dataDir);
  fs.rmSync(tmpBase, { recursive: true, force: true });
});

function makeSuccessTrace(cwd: string, turnId: string) {
  return {
    turnId,
    conversationId: "conv_s1",
    workspaceScope: cwd,
    turnMode: "coding" as const,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: 120,
    userPrompt: "run test",
    modelPrimary: "mock",
    modelUsed: "mock",
    phaseReached: "done" as const,
    outcome: "success" as const,
    stepsCount: 1,
    assistantChars: 40,
    skillsActivated: [],
    memoriesRecalled: 0,
    guardsTriggered: [],
    failovers: [],
    tools: [
      {
        name: "run_command",
        ok: true,
        durationMs: 80,
        target: "node --test alive.test.mjs",
      },
    ],
    recoveredErrors: 0,
    unrecoveredErrors: 0,
  };
}

describe("Sprint 1 foundation (P0-1, P0-2, P1-2, P0-5)", () => {
  it("P0-1: isolates multi-repo rules under Downloads, blocks generic dirs, filters missing files, and cleans polluted buckets", () => {
    expect(isGenericNonProjectDir("C:\\Users\\Demo\\Downloads")).toBe(true);
    expect(isGenericNonProjectDir("C:\\Users\\Demo\\Desktop")).toBe(true);
    expect(isGenericNonProjectDir("C:\\Users\\Demo\\Documents")).toBe(true);
    expect(isGenericNonProjectDir(os.homedir())).toBe(true);
    expect(isGenericNonProjectDir(os.tmpdir())).toBe(true);
    expect(resolveCanonicalProjectRoot("C:\\Users\\Demo\\Downloads")).toBeNull();

    const scopeA = normalizeRepoRuleScope(undefined, repoASub);
    const scopeARoot = normalizeRepoRuleScope(undefined, repoA);
    const scopeB = normalizeRepoRuleScope(undefined, repoB);
    expect(scopeA).toBe(scopeARoot);
    expect(scopeA).not.toBe(scopeB);
    expect(normalizeRepoRuleScope(undefined, "C:\\Users\\Demo\\Downloads")).toBeNull();

    // Generic Downloads dir must refuse both persist and brief injection
    const blockedSave = persistRepoOperationalRules(makeSuccessTrace("C:\\Users\\Demo\\Downloads", "t_dl"), {
      cwd: "C:\\Users\\Demo\\Downloads",
      baseDataDir: dataDir,
    });
    expect(blockedSave.savedCount).toBe(0);
    expect(buildRepoOperationalBrief("C:\\Users\\Demo\\Downloads", { cwd: "C:\\Users\\Demo\\Downloads", baseDataDir: dataDir }).block).toBe("");

    // Repo A rule stays in repo A and never leaks to repo B or Downloads
    const savedA = persistRepoOperationalRules(makeSuccessTrace(repoASub, "t_a1"), {
      cwd: repoASub,
      baseDataDir: dataDir,
    });
    expect(savedA.savedCount).toBeGreaterThanOrEqual(1);
    expect(buildRepoOperationalBrief(undefined, { cwd: repoA, baseDataDir: dataDir }).block).toContain("alive.test.mjs");
    expect(buildRepoOperationalBrief(undefined, { cwd: repoB, baseDataDir: dataDir }).block).toBe("");

    // File-existence filter drops rules pointing at deleted files
    expect(ruleReferencesExistingFiles("Re-read `alive.test.mjs` before editing", repoA)).toBe(true);
    expect(ruleReferencesExistingFiles("Re-read `deleted/missing.test.ts` before editing", repoA)).toBe(false);

    // Cleanup removes legacy polluted generic-folder buckets without touching valid repo rules
    const pollutedScope = "repo:c:/users/demo/downloads";
    upsertEpisodicMemory({
      scope: pollutedScope,
      category: "fact",
      topicKey: "repo-rule-test-cmd",
      title: "Polluted Downloads rule",
      content: "Test: `npm test`",
      baseDataDir: dataDir,
    });
    const cleaned = cleanupPollutedRepoRuleBuckets({ baseDataDir: dataDir });
    expect(cleaned.removedScopes).toContain(pollutedScope);
    expect(cleaned.removedRows).toBeGreaterThanOrEqual(1);
    expect(buildRepoOperationalBrief(undefined, { cwd: repoA, baseDataDir: dataDir }).block).toContain("alive.test.mjs");
  });

  it("P0-2: preserves identical Zone-A prefix hash across volatile turns, gates live UI blocks, and trims deterministically", () => {
    resetPrefixCacheStats();
    const base = {
      isLocalMode: false,
      localCwd: "",
      controlDeviceAuthorized: false,
      enabledSkills: [],
      agentPrefs: { autoSubagentsEnabled: false },
      workspaceFiles: [{ path: "src/app.ts", content: "" }],
      skillsPromptBlock: "\n<skills>static-catalog</skills>",
      mcpPromptBlock: "\n<mcp>static-tools</mcp>",
      workspaceStackBlock: "\n<stack>node</stack>",
      deepCodingContextBlock: "\n<deep>" + "d".repeat(5000) + "</deep>",
      liveScreenContextBlock: "\n<screen>active-window</screen>",
      liveBrowserContextBlock: "\n<browser>active-tab</browser>",
      desktopIntelligenceBlock: "\n<desktop>hint</desktop>",
      projectInstructions: { promptBlock: "\n<instructions>rules</instructions>" },
      tieredProjectDocs: { staticPrefixBlock: "\n<docs>static</docs>" },
      autoMemoryBlock: "\n<auto-mem>stable</auto-mem>",
      bitterMemoryBlock: "<bitter-mem>stable</bitter-mem>",
      episodicMemoryRecall: { block: "<episodic>turn</episodic>" },
      repoOperationalBrief: { block: "<repo>stable</repo>" },
      effortAndStyleBlock: "\n<style>concise</style>",
      bitterSelfHelpBlock: "\n<self-help>guide</self-help>",
      slashCommandCliHintBlock: "",
      planModeBlock: "",
      noSecondInterviewBlock: "",
      sessionKey: "s1-cache",
    };

    const t1 = buildSystemPrompt({
      ...base,
      promptMasterBlock: "\n<pm>turn-1</pm>",
      autoSkillsBlock: "\n<as>skill-1</as>",
      message: "explain dependency injection",
    });
    const t2 = buildSystemPrompt({
      ...base,
      promptMasterBlock: "\n<pm>turn-2-different</pm>",
      autoSkillsBlock: "\n<as>skill-2-different</as>",
      message: "what is a mutex?",
      maxContextTokens: 4_000,
    });
    const t3 = buildSystemPrompt({
      ...base,
      promptMasterBlock: "\n<pm>turn-3</pm>",
      autoSkillsBlock: "",
      message: "lihat layar chrome tab sekarang",
    });

    expect(t1.prefixHash).toBe(t2.prefixHash);
    expect(t2.prefixCacheHit).toBe(true);
    expect(t1.systemPrompt).not.toContain("<screen>active-window</screen>");
    expect(t3.systemPrompt).toContain("<screen>active-window</screen>");
    expect(t3.systemPrompt).toContain("<browser>active-tab</browser>");
    expect(getPrefixCacheStats().stabilityRatio).toBe(1);
    expect(t2.trimmedBlocks.length).toBeGreaterThan(0);
  });

  it("P1-2: adapts ToolLoopBreaker budgets and messages for audit_readonly/research vs edit modes", () => {
    expect(classifyLoopGuardMode("Audit codebase ini secara read-only, jangan edit")).toBe("audit_readonly");
    expect(classifyLoopGuardMode("Riset dokumentasi React terbaru")).toBe("research");
    expect(classifyLoopGuardMode("Fix bug di src/index.ts")).toBe("edit");

    const auditBreaker = new ToolLoopBreaker(3, 5, 4, 6, 8, 14, 12, 6);
    auditBreaker.setMode("audit_readonly");
    for (let i = 0; i < 8; i++) {
      const check = auditBreaker.checkAndRecord("list_files", JSON.stringify({ path: `src/dir${i}` }), `src/dir${i}`);
      expect(check.allowed).toBe(true);
    }
    for (let i = 0; i < 2; i++) {
      auditBreaker.checkAndRecord("list_files", JSON.stringify({ path: `src/extra${i}` }), `src/extra${i}`);
    }
    // 11th consecutive list_files hits read-only limit with synthesis guidance (no edit_file push)
    const blockedAudit = auditBreaker.checkAndRecord("list_files", JSON.stringify({ path: "src/extra3" }), "src/extra3");
    expect(blockedAudit.allowed).toBe(false);
    expect(blockedAudit.message).not.toContain("edit_file");
    expect(auditBreaker.getFalseLoopBreakCount()).toBe(1);

    const editBreaker = new ToolLoopBreaker(3, 5, 4, 6, 8, 14, 12, 6);
    editBreaker.setMode("edit");
    for (let i = 0; i < 3; i++) {
      expect(editBreaker.checkAndRecord("list_files", JSON.stringify({ path: `src/d${i}` }), `src/d${i}`).allowed).toBe(true);
    }
    const blockedEdit = editBreaker.checkAndRecord("list_files", JSON.stringify({ path: "src/d3" }), "src/d3");
    expect(blockedEdit.allowed).toBe(false);
    expect(blockedEdit.message).toContain("edit_file");
  });

  it("P0-5: compareEvalMetrics catches >2% pass_rate regression and >10% token bloat", () => {
    const base = {
      pass_rate: 1.0,
      avg_tokens_in: 1000,
      avg_tokens_out: 0,
      cache_hit_ratio: 1,
      avg_tool_calls: 0,
      avg_latency_ms: 100,
      false_loop_breaks: 0,
    };
    expect(compareEvalMetrics(base, { ...base, pass_rate: 0.99, avg_tokens_in: 1050 }).ok).toBe(true);
    expect(compareEvalMetrics(base, { ...base, pass_rate: 0.97 }).ok).toBe(false);
    expect(compareEvalMetrics(base, { ...base, avg_tokens_in: 1150 }).ok).toBe(false);
  });
});
