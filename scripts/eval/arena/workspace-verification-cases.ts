import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { compressSubagentOutput } from "@/lib/subagents";
import { planAutoSubagents } from "@/lib/subagents";
import { resumeSubagentSession } from "@/lib/subagents";
import { runWorktreeIsolatedSubagent } from "@/lib/subagents";
import { saveSubagentSession } from "@/lib/subagents";
import { extractDeadEndLedger } from "@/lib/context-compactor";
import { microCompactConversationHistory } from "@/lib/context-compactor";
import { semanticCompactConversationHistory } from "@/lib/context-compactor";
import { stabilizeSystemPromptForPrefixCache } from "@/lib/context-compactor";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildWorkspaceVerificationCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-P3-01",
      pillar: "Guardrails & State",
      name: "Tier-1 Micro-Compaction prunes stale read-only outputs while preserving tool_call_id, recent reads & failing errors",
      run: () => {
        const bulkyRead = "[Lines 1-200 of 200 total]\n" + "line content padding ".repeat(120);
        const failErr = JSON.stringify({ ok: false, exitCode: 1, error: "AssertionError: 2 != 1" });
        const msgs: Array<{
          role: string;
          content?: string | null;
          tool_call_id?: string;
          tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
        }> = [
            { role: "system", content: "Core system prompt" },
            { role: "user", content: "Fix bug in query.py" },
            {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "tc_old_read", type: "function", function: { name: "read_file", arguments: '{"path":"query.py","start_line":1,"end_line":200}' } }],
            },
            { role: "tool", tool_call_id: "tc_old_read", content: bulkyRead },
            {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "tc_old_fail", type: "function", function: { name: "run_command", arguments: '{"command":"pytest"}' } }],
            },
            { role: "tool", tool_call_id: "tc_old_fail", content: failErr + " ".repeat(1000) },
            { role: "assistant", content: "Checking next..." },
            { role: "user", content: "Keep going" },
            { role: "assistant", content: "Reading recent slice" },
            {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "tc_recent_read", type: "function", function: { name: "read_file", arguments: '{"path":"query.py"}' } }],
            },
            { role: "tool", tool_call_id: "tc_recent_read", content: bulkyRead },
          ];
        const res = microCompactConversationHistory(msgs, { keepRecentMessages: 4, minToolCharsToPrune: 500 });
        const oldReadMsg = res.messages.find((m) => m.tool_call_id === "tc_old_read");
        const oldFailMsg = res.messages.find((m) => m.tool_call_id === "tc_old_fail");
        const recentReadMsg = res.messages.find((m) => m.tool_call_id === "tc_recent_read");
        return (
          res.compactedCount === 1 &&
          res.afterChars < res.beforeChars &&
          Boolean(oldReadMsg?.content?.startsWith("[Micro-Compacted read_file")) &&
          Boolean(oldFailMsg?.content?.includes("AssertionError: 2 != 1")) &&
          recentReadMsg?.content === bulkyRead
        );
      },
    },
    {
      id: "AR-P3-02",
      pillar: "Guardrails & State",
      name: "Tier-2 Semantic Compaction + Dead-End Ledger produces 6-section <context_summary> (deterministic & LLM modes)",
      run: async () => {
        const msgs: Array<{
          role: string;
          content?: string | null;
          tool_call_id?: string;
          tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
        }> = [
            { role: "system", content: "System" },
            { role: "user", content: "Fix Django window aggregation SQL bug" },
            {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "tc1", type: "function", function: { name: "edit_file", arguments: '{"path":"django/db/models/sql/query.py"}' } }],
            },
            { role: "tool", tool_call_id: "tc1", content: JSON.stringify({ ok: false, error: "Target mismatch at line 420" }) },
            {
              role: "assistant",
              content: null,
              tool_calls: [{ id: "tc2", type: "function", function: { name: "run_command", arguments: '{"command":"pytest tests/test_win.py"}' } }],
            },
            { role: "tool", tool_call_id: "tc2", content: JSON.stringify({ ok: false, exitCode: 1, output: "OperationalError: misuse of window function" }) },
            { role: "assistant", content: "Trying second approach" },
            { role: "user", content: "Check subquery wrapping" },
            { role: "assistant", content: "Inspecting subquery" },
          ];
        const ledger = extractDeadEndLedger(msgs);
        const detRes = await semanticCompactConversationHistory(msgs, { force: true, keepRecentGroups: 2 });
        const llmRes = await semanticCompactConversationHistory(msgs, {
          force: true,
          keepRecentGroups: 2,
          llmSummarize: async () =>
            "<context_summary tier=\"semantic-llm\"><goal>Fix SQL</goal><confirmed_findings>query.py:420</confirmed_findings><files_edited>query.py</files_edited><failed_hypotheses>Target mismatch</failed_hypotheses><active_errors>misuse of window</active_errors><next_action>Wrap subquery</next_action></context_summary>",
        });
        return (
          ledger.length >= 2 &&
          detRes.compacted &&
          !detRes.usedLlm &&
          detRes.summaryBlock.includes("<failed_hypotheses") &&
          detRes.summaryBlock.includes("misuse of window function") &&
          llmRes.compacted &&
          llmRes.usedLlm &&
          llmRes.summaryBlock.includes("semantic-llm")
        );
      },
    },
    {
      id: "AR-P3-03",
      pillar: "Guardrails & State",
      name: "Prefix Cache Hygiene moves volatile XML tags to suffix while keeping static prefix byte-identical",
      run: () => {
        const p1 = "CORE_STATIC_RULES\n<current_datetime>2026-12-07 10:00</current_datetime>\nMORE_STATIC\n<repo_operational_rules>rule A</repo_operational_rules>";
        const p2 = "CORE_STATIC_RULES\n<current_datetime>2026-12-07 11:30</current_datetime>\nMORE_STATIC\n<repo_operational_rules>rule B</repo_operational_rules>";
        const s1 = stabilizeSystemPromptForPrefixCache(p1);
        const s2 = stabilizeSystemPromptForPrefixCache(p2);
        return (
          s1.staticPrefixChars === s2.staticPrefixChars &&
          s1.prompt.slice(0, s1.staticPrefixChars) === s2.prompt.slice(0, s2.staticPrefixChars) &&
          s1.prompt.endsWith("<repo_operational_rules>rule A</repo_operational_rules>") &&
          s2.volatileSuffixChars > 0
        );
      },
    },
    {
      id: "AR-P3-04",
      pillar: "Boss Stress Hardening",
      name: "Giant-Repo Fast-Scout triggers on >=500 tracked files for bug/fix tasks and skips small repos",
      run: () => {
        const giant = planAutoSubagents({
          message: "There is a regression bug in django/db/models/sql/query.py causing OperationalError when aggregating over window expressions. Please fix it.",
          enabled: true,
          canUseLocalFs: true,
          hasWorkspaceFiles: true,
          hasSourceCodeFiles: true,
          isDesktopControlTurn: false,
          autoDeepResearch: false,
          repoFileCount: 6200,
        });
        const small = planAutoSubagents({
          message: "There is a small bug in utils.ts causing a NaN return value when input is empty. Please fix it.",
          enabled: true,
          canUseLocalFs: true,
          hasWorkspaceFiles: true,
          hasSourceCodeFiles: true,
          isDesktopControlTurn: false,
          autoDeepResearch: false,
          repoFileCount: 40,
        });
        return (
          giant?.reason === "giant_repo_fast_scout" &&
          giant.tasks.length === 2 &&
          giant.tasks.every((t) => t.allowWrite === false) &&
          small === null
        );
      },
    },
    {
      id: "AR-P3-05",
      pillar: "Boss Stress Hardening",
      name: "Stateful Resumable Subagent persists history across message_subagent follow-ups & enforces output firewall",
      run: async () => {
        const subId = `sub_test_${Date.now()}`;
        saveSubagentSession({
          id: subId,
          role: "Code Scout",
          preset: "researcher",
          allowWrite: false,
          canUseLocalFs: true,
          localCwd: tmpDataDir,
          allowMutations: false,
          modelChain: ["mock::fast"],
          messages: [
            { role: "system", content: "Scout" },
            { role: "user", content: "Find auth handler" },
            { role: "assistant", content: "Found at src/auth.ts:42" },
          ],
          lastUsedAt: Date.now(),
        });
        const resumed = await resumeSubagentSession({
          subagentId: subId,
          message: "Check token expiry line too",
          fileMap: new Map(),
          signal: new AbortController().signal,
          runnerOverride: async (sess, msg) =>
            `Prior messages=${sess.messages.length}; follow-up="${msg}" -> src/auth.ts:88`,
        });
        const compressed = compressSubagentOutput("A".repeat(5000), 1000);
        return (
          resumed.status === "done" &&
          resumed.id === subId &&
          resumed.summary.includes("Prior messages=3") &&
          resumed.summary.includes("src/auth.ts:88") &&
          compressed.length < 1200 &&
          compressed.includes("compressed")
        );
      },
    },
    {
      id: "AR-P3-06",
      pillar: "Boss Stress Hardening",
      name: "Live Worktree-Isolated Parallel Writer Subagents edit distinct files concurrently, merge cleanly & leak 0 worktrees",
      run: async () => {
        const wtRepo = path.join(tmpDataDir, "p3-parallel-wt-repo");
        fs.mkdirSync(wtRepo, { recursive: true });
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: "T",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@t",
        };
        execFileSync("git", ["init", "-q"], { cwd: wtRepo, env, windowsHide: true });
        execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: wtRepo, env, windowsHide: true });
        fs.writeFileSync(path.join(wtRepo, "a.ts"), "export const a = 1;\n", "utf8");
        fs.writeFileSync(path.join(wtRepo, "b.ts"), "export const b = 1;\n", "utf8");
        execFileSync("git", ["add", "-A"], { cwd: wtRepo, env, windowsHide: true });
        execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: wtRepo, env, windowsHide: true });

        const ac = new AbortController();
        const r1 = await runWorktreeIsolatedSubagent({
          spec: { role: "Coder A", prompt: "Update a.ts", allowWrite: true, workspace: "worktree" },
          modelChain: ["mock::smart"],
          canUseLocalFs: true,
          localCwd: wtRepo,
          allowMutations: true,
          fileMap: new Map(),
          signal: ac.signal,
          worktreeRunnerOverride: async (wtDir) => {
            fs.writeFileSync(path.join(wtDir, "a.ts"), "export const a = 42;\n", "utf8");
            return { status: "done", summary: "Updated a.ts to 42" };
          },
        });
        const r2 = await runWorktreeIsolatedSubagent({
          spec: { role: "Coder B", prompt: "Update b.ts", allowWrite: true, workspace: "worktree" },
          modelChain: ["mock::smart"],
          canUseLocalFs: true,
          localCwd: wtRepo,
          allowMutations: true,
          fileMap: new Map(),
          signal: ac.signal,
          worktreeRunnerOverride: async (wtDir) => {
            fs.writeFileSync(path.join(wtDir, "b.ts"), "export const b = 99;\n", "utf8");
            return { status: "done", summary: "Updated b.ts to 99" };
          },
        });
        const wtList = execFileSync("git", ["worktree", "list", "--porcelain"], {
          cwd: wtRepo,
          encoding: "utf8",
          windowsHide: true,
        });
        const wtCount = wtList.split(/\r?\n/).filter((l) => l.startsWith("worktree ")).length;
        const aContent = fs.readFileSync(path.join(wtRepo, "a.ts"), "utf8");
        const bContent = fs.readFileSync(path.join(wtRepo, "b.ts"), "utf8");
        return (
          r1.mergedBack === true &&
          r2.mergedBack === true &&
          aContent.includes("42") &&
          bContent.includes("99") &&
          wtCount === 1
        );
      },
    },
  ];
}
