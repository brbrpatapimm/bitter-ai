import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { upsertEpisodicMemory } from "@/lib/memory-index";
import { reflectAndLearnFromTurn } from "@/lib/self-learning";
import { buildRepoOperationalBrief } from "@/lib/repo-learning";
import { DEFAULT_REPO_BRIEF_MAX_CHARS } from "@/lib/repo-learning";
import { extractRepoOperationalRules } from "@/lib/repo-learning";
import { normalizeRepoRuleScope } from "@/lib/repo-learning";
import { persistRepoOperationalRules } from "@/lib/repo-learning";
import { buildMiniSweBenchTasks } from "../swebench-cases";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildRepoLearningCases({ tmpDataDir, tmpSkillsDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-S4-01",
      pillar: "Self-Learning & Skills",
      name: "Repo operational self-learning extracts verified test/verify cmds + recovered pitfalls, supersedes stale cmds, and isolates per repo",
      run: () => {
        const repoA = path.join(tmpDataDir, "Repo-Alpha");
        const repoB = path.join(tmpDataDir, "Repo-Beta");
        fs.mkdirSync(path.join(repoA, ".git"), { recursive: true });
        fs.mkdirSync(path.join(repoA, "tests"), { recursive: true });
        fs.writeFileSync(path.join(repoA, "tests", "cache.test.mjs"), "export {};\n", "utf8");
        fs.mkdirSync(path.join(repoB, ".git"), { recursive: true });

        const rec1 = new TurnTraceRecorder({
          turnId: "turn-s4-1",
          conversationId: "conv-s4",
          workspaceScope: repoA,
          turnMode: "coding",
          userPrompt: "Fix python parser tests",
          modelPrimary: "antigravity::gemini-4-hydrogen-high",
        });
        rec1.recordTool({
          name: "run_command",
          ok: false,
          durationMs: 120,
          target: "pytest",
          error: "'pytest' is not recognized as an internal or external command",
        });
        rec1.recordTool({
          name: "run_command",
          ok: true,
          durationMs: 240,
          target: "python -m unittest discover -s tests -v",
        });
        rec1.recordTool({
          name: "run_command",
          ok: true,
          durationMs: 910,
          target: "npx tsc --noEmit",
        });
        const trace1 = rec1.finalize({ outcome: "success", assistantChars: 220 });

        const extracted = extractRepoOperationalRules(trace1);
        const refl = reflectAndLearnFromTurn(trace1, {
          userMessage: "Fix python parser tests",
          assistantReply: "Fixed parser and verified with python -m unittest.",
          cwd: repoA,
          baseDataDir: tmpDataDir,
          skillsDir: tmpSkillsDir,
        });

        // Case-insensitive + slash-normalized lookup on Windows
        const briefA = buildRepoOperationalBrief(repoA.toUpperCase().replace(/\\/g, "/"), {
          baseDataDir: tmpDataDir,
        });
        const briefB = buildRepoOperationalBrief(repoB, { baseDataDir: tmpDataDir });
        const briefGlobal = buildRepoOperationalBrief("global", { baseDataDir: tmpDataDir });

        // Supersede test command with an even faster verified runner inside a real semicolon chain
        const rec2 = new TurnTraceRecorder({
          turnId: "turn-s4-2",
          conversationId: "conv-s4",
          workspaceScope: repoA,
          turnMode: "coding",
          userPrompt: "Run fast test",
          modelPrimary: "antigravity::gemini-4-hydrogen-high",
        });
        rec2.recordTool({
          name: "run_command",
          ok: true,
          durationMs: 95,
          target: 'cd "C:\\Users\\ADMINI~1\\AppData\\Local\\Temp\\bitter-swebench\\SWE-02"; node --test tests/cache.test.mjs; git status -s',
        });
        const trace2 = rec2.finalize({ outcome: "success", assistantChars: 120 });
        persistRepoOperationalRules(trace2, { cwd: repoA, baseDataDir: tmpDataDir });
        const briefUpdated = buildRepoOperationalBrief(repoA, { baseDataDir: tmpDataDir });

        return (
          extracted.length >= 3 &&
          refl.repoRulesSaved >= 3 &&
          briefA.block.includes("python -m unittest") &&
          briefA.block.includes("npx tsc --noEmit") &&
          briefA.block.includes("pytest") &&
          briefB.block === "" &&
          briefGlobal.block === "" &&
          normalizeRepoRuleScope("global") === null &&
          briefUpdated.block.includes("node --test tests/cache.test.mjs") &&
          !briefUpdated.block.includes("git status") &&
          !briefUpdated.block.includes("Test: `python -m unittest")
        );
      },
    },
    {
      id: "AR-S4-02",
      pillar: "Self-Learning & Skills",
      name: "buildRepoOperationalBrief stays strictly <= 750 chars (<200 tokens) even with 25 persisted repo rules",
      run: () => {
        const crowdedRepo = path.join(tmpDataDir, "crowded-monorepo");
        fs.mkdirSync(path.join(crowdedRepo, ".git"), { recursive: true });
        const repoScope = normalizeRepoRuleScope(crowdedRepo, crowdedRepo)!;
        upsertEpisodicMemory({
          scope: repoScope,
          category: "fact",
          topicKey: "repo-rule-test-cmd",
          title: "Verified test command",
          content: "Test: `npm run test:unit` (~1.2s)",
          confidence: 0.95,
          baseDataDir: tmpDataDir,
        });
        for (let i = 0;i < 25;i++) {
          upsertEpisodicMemory({
            scope: repoScope,
            category: "pitfall",
            topicKey: `repo-rule-pitfall-item-${i}`,
            title: `Pitfall ${i}`,
            content: `Avoid broken legacy script #${i} in this monorepo because module resolution fails on Windows paths without explicit extension.`,
            confidence: 0.85,
            baseDataDir: tmpDataDir,
          });
        }
        const brief = buildRepoOperationalBrief(crowdedRepo, {
          cwd: crowdedRepo,
          baseDataDir: tmpDataDir,
        });
        return (
          brief.count >= 3 &&
          brief.block.startsWith("<repo_operational_rules>") &&
          brief.block.endsWith("</repo_operational_rules>") &&
          brief.block.includes("npm run test:unit") &&
          brief.chars <= DEFAULT_REPO_BRIEF_MAX_CHARS &&
          brief.block.length <= 750
        );
      },
    },
    {
      id: "AR-S4-03",
      pillar: "Boss Stress Hardening",
      name: "Mini SWE-bench harness defines 100 real-repo tasks including a 250+ file monorepo that fails pre-fix",
      run: () => {
        const tasks = buildMiniSweBenchTasks();
        const mono = tasks.find((t) => t.id === "SWE-01-giant-monorepo-bug");
        if (!mono || tasks.length !== 100) return false;
        const monoDir = path.join(tmpDataDir, "swe01-check");
        fs.mkdirSync(monoDir, { recursive: true });
        mono.setupRepo(monoDir);
        let fileCount = 0;
        const stack = [monoDir];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
            const p = path.join(cur, ent.name);
            if (ent.isDirectory()) stack.push(p);
            else fileCount++;
          }
        }
        let preFixFailed = false;
        try {
          execFileSync(mono.testCommand[0], mono.testCommand[1], {
            cwd: monoDir,
            windowsHide: true,
            stdio: "ignore",
          });
        } catch {
          preFixFailed = true;
        }
        return fileCount >= 250 && preFixFailed;
      },
    },
  ];
}
