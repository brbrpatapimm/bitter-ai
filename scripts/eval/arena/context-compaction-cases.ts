import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildAgentTools } from "@/lib/chat/tool-definitions";
import { getToolMetadata } from "@/lib/chat/tool-definitions";
import { collectSafeLeadingParallelCalls } from "@/lib/chat/parallel-tools";
import { closeCodeGraphDb } from "@/lib/code-graph";
import { resolveTieredSubagentModelChain } from "@/lib/subagents";
import { runGitWorktreeTournament } from "@/lib/tournament-solver";
import { scoreTournamentCandidate } from "@/lib/tournament-solver";
import { selectDiverseTournamentModels } from "@/lib/tournament-solver";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildContextCompactionCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-S3-01",
      pillar: "Boss Stress Hardening",
      name: "Tiered sub-agent router puts read-only scouts on fast non-CLI models and coder tasks on smartest frontier models",
      run: () => {
        const catalog = [
          { id: "antigravity::gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen", contextWindow: 1000000, supportsTools: true, supportsReasoning: true, available: true },
          { id: "antigravity::claude-sonnet-4-6", name: "Claude Sonnet", contextWindow: 200000, supportsTools: true, supportsReasoning: true, available: true },
          { id: "groq::llama-3.3-70b-versatile", name: "Llama 3.3 70B", contextWindow: 128000, supportsTools: true, available: true },
          { id: "openrouter::deepseek/deepseek-r1:free", name: "DeepSeek R1", contextWindow: 128000, supportsTools: true, available: true },
        ];
        const primary = ["antigravity::gemini-4-hydrogen-high", "antigravity::claude-sonnet-4-6"];
        const scout = resolveTieredSubagentModelChain({
          preset: "researcher",
          allowWrite: false,
          liveModels: catalog,
          fallbackChain: primary,
        });
        const coder = resolveTieredSubagentModelChain({
          preset: "coder",
          allowWrite: true,
          liveModels: catalog,
          fallbackChain: primary,
        });
        return (
          scout.tier === "fast" &&
          !scout.modelChain[0]?.startsWith("antigravity::") &&
          coder.tier === "smart" &&
          coder.modelChain[0] === "antigravity::gemini-4-hydrogen-high"
        );
      },
    },
    {
      id: "AR-S3-02",
      pillar: "Boss Stress Hardening",
      name: "Tournament selects distinct model families (Gemini + Claude) and objectively ranks clean passing surgical diffs highest",
      run: () => {
        const catalog = [
          { id: "antigravity::gemini-4-hydrogen-high", name: "Gemini 4 High", contextWindow: 1000000, supportsTools: true, available: true },
          { id: "antigravity::gemini-4-hydrogen-low", name: "Gemini 4 Low", contextWindow: 1000000, supportsTools: true, available: true },
          { id: "antigravity::claude-sonnet-4-6", name: "Claude Sonnet", contextWindow: 200000, supportsTools: true, available: true },
          { id: "openrouter::deepseek/deepseek-v3", name: "DeepSeek V3", contextWindow: 128000, supportsTools: true, available: true },
        ];
        const picks = selectDiverseTournamentModels(
          catalog,
          ["antigravity::gemini-4-hydrogen-high", "antigravity::gemini-4-hydrogen-low"],
          2
        );
        const sCleanPass = scoreTournamentCandidate({
          verifyPassed: true,
          changedFilesCount: 1,
          diffLines: 4,
          diagnosticErrors: 0,
          qualityWarnings: 0,
          durationMs: 12_000,
        });
        const sBloatedPass = scoreTournamentCandidate({
          verifyPassed: true,
          changedFilesCount: 5,
          diffLines: 220,
          diagnosticErrors: 0,
          qualityWarnings: 2,
          durationMs: 25_000,
        });
        const sFail = scoreTournamentCandidate({
          verifyPassed: false,
          changedFilesCount: 1,
          diffLines: 2,
          diagnosticErrors: 0,
          qualityWarnings: 0,
          durationMs: 3_000,
        });
        return (
          picks.length === 2 &&
          picks[0].family === "gemini" &&
          picks[1].family !== "gemini" &&
          sCleanPass > sBloatedPass &&
          sBloatedPass > sFail
        );
      },
    },
    {
      id: "AR-S3-03",
      pillar: "Boss Stress Hardening",
      name: "Live Git-Worktree Tournament races 2 isolated worktrees, picks verified cleaner diff, applies to repo & leaves 0 leaked worktrees",
      run: async () => {
        const repoDir = path.join(tmpDataDir, "s3-live-tournament");
        fs.mkdirSync(repoDir, { recursive: true });
        execFileSync("git", ["init"], { cwd: repoDir, windowsHide: true });
        execFileSync("git", ["config", "user.email", "arena@bitter.local"], { cwd: repoDir, windowsHide: true });
        execFileSync("git", ["config", "user.name", "Bitter Arena"], { cwd: repoDir, windowsHide: true });
        fs.writeFileSync(
          path.join(repoDir, "math.mjs"),
          "export function safeDivide(a, b) {\n  return a / b;\n}\n",
          "utf8"
        );
        fs.writeFileSync(
          path.join(repoDir, "math.test.mjs"),
          [
            'import test from "node:test";',
            'import assert from "node:assert/strict";',
            'import { safeDivide } from "./math.mjs";',
            'test("throws on zero divisor", () => {',
            '  assert.equal(safeDivide(10, 2), 5);',
            '  assert.throws(() => safeDivide(10, 0), /zero/i);',
            "});",
          ].join("\n"),
          "utf8"
        );
        execFileSync("git", ["add", "."], { cwd: repoDir, windowsHide: true });
        execFileSync("git", ["commit", "-m", "init buggy math"], { cwd: repoDir, windowsHide: true });

        const catalog = [
          { id: "antigravity::gemini-4-hydrogen-high", name: "Gemini", contextWindow: 1000000, supportsTools: true, available: true },
          { id: "antigravity::claude-sonnet-4-6", name: "Claude", contextWindow: 200000, supportsTools: true, available: true },
        ];
        const ac = new AbortController();
        const res = await runGitWorktreeTournament({
          cwd: repoDir,
          problem: "Fix safeDivide(a, 0) to throw RangeError mentioning zero.",
          verifyCommand: "node --test math.test.mjs",
          candidatesCount: 2,
          applyWinner: true,
          liveModels: catalog,
          primaryModelChain: ["antigravity::gemini-4-hydrogen-high"],
          signal: ac.signal,
          candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
            const target = path.join(worktreeCwd, "math.mjs");
            if (candidateIndex === 0) {
              // Candidate 0: bloated passing patch with extra dead comments & 40+ lines
              const filler = Array.from({ length: 40 }, (_, i) => `// padding line ${i}`).join("\n");
              fs.writeFileSync(
                target,
                `${filler}\nexport function safeDivide(a, b) {\n  if (b === 0) throw new RangeError("Division by zero");\n  return a / b;\n}\n`,
                "utf8"
              );
              return { status: "done", summary: "Bloated patch" };
            }
            // Candidate 1: clean minimal 1-line surgical fix
            fs.writeFileSync(
              target,
              'export function safeDivide(a, b) {\n  if (b === 0) throw new RangeError("Division by zero");\n  return a / b;\n}\n',
              "utf8"
            );
            return { status: "done", summary: "Clean surgical fix" };
          },
        });

        // Verify main repo tests now pass & zero leaked git worktrees remain
        let mainRepoTestPass = false;
        try {
          execFileSync("node", ["--test", "math.test.mjs"], { cwd: repoDir, windowsHide: true });
          mainRepoTestPass = true;
        } catch {
          mainRepoTestPass = false;
        }
        const wtList = execFileSync("git", ["worktree", "list", "--porcelain"], {
          cwd: repoDir,
          encoding: "utf8",
          windowsHide: true,
        });
        const worktreeCount = (wtList.match(/^worktree /gm) || []).length;
        closeCodeGraphDb(repoDir);

        return (
          res.ok &&
          res.appliedWinner &&
          res.winnerIndex === 1 &&
          res.appliedFiles.includes("math.mjs") &&
          mainRepoTestPass &&
          worktreeCount === 1
        );
      },
    },
    {
      id: "AR-S3-04",
      pillar: "Guardrails & State",
      name: "solve_with_tournament is blocked in Plan Mode, classified as mutating, and acts as a parallel barrier",
      run: () => {
        const planTools = buildAgentTools(true, tmpDataDir, false, [], "plan", true).map((t) =>
          t.type === "function" ? t.function.name : ""
        );
        const meta = getToolMetadata("solve_with_tournament");
        const safe = collectSafeLeadingParallelCalls([
          { id: "a", name: "read_file", arguments: '{"path":"x.ts"}' },
          { id: "b", name: "find_callers", arguments: '{"symbol":"foo"}' },
          { id: "c", name: "solve_with_tournament", arguments: '{"problem":"fix"}' },
          { id: "d", name: "read_file", arguments: '{"path":"x.ts"}' },
        ]);
        return (
          !planTools.includes("solve_with_tournament") &&
          meta.mutatesFiles &&
          !meta.readOnly &&
          safe.map((s) => s.id).join(",") === "a,b"
        );
      },
    },
  ];
}
