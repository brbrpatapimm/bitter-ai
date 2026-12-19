import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runGitWorktreeTournament } from "@/lib/tournament-solver";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildProjectAnalysisCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-P3-07",
      pillar: "Boss Stress Hardening",
      name: "Live Cross-Family Patch Synthesis Tournament fuses 2 partial failing candidates into 100% PASS winner & leaks 0 worktrees",
      run: async () => {
        const synRepo = path.join(tmpDataDir, "p3-cross-synthesis-repo");
        fs.mkdirSync(synRepo, { recursive: true });
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: "T",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@t",
        };
        execFileSync("git", ["init", "-q"], { cwd: synRepo, env, windowsHide: true });
        execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: synRepo, env, windowsHide: true });
        fs.writeFileSync(
          path.join(synRepo, "calc.mjs"),
          "export const add = (a, b) => a - b;\nexport const mul = (a, b) => a + b;\n",
          "utf8"
        );
        fs.writeFileSync(
          path.join(synRepo, "calc.test.mjs"),
          [
            'import test from "node:test";',
            'import assert from "node:assert/strict";',
            'import { add, mul } from "./calc.mjs";',
            'test("add works", () => assert.equal(add(3, 4), 7));',
            'test("mul works", () => assert.equal(mul(3, 4), 12));',
          ].join("\n"),
          "utf8"
        );
        execFileSync("git", ["add", "-A"], { cwd: synRepo, env, windowsHide: true });
        execFileSync("git", ["commit", "-q", "-m", "init broken calc"], { cwd: synRepo, env, windowsHide: true });

        const catalog = [
          { id: "antigravity::gemini-4-hydrogen-high", name: "Gemini", contextWindow: 1000000, supportsTools: true, available: true },
          { id: "antigravity::claude-sonnet-4-6", name: "Claude", contextWindow: 200000, supportsTools: true, available: true },
        ];
        let synthesisSawBothDiffs = false;
        const res = await runGitWorktreeTournament({
          cwd: synRepo,
          problem: "Fix both add(a,b) and mul(a,b) in calc.mjs.",
          verifyCommand: "node --test calc.test.mjs",
          candidatesCount: 2,
          applyWinner: true,
          enableCrossSynthesis: true,
          liveModels: catalog,
          primaryModelChain: ["antigravity::gemini-4-hydrogen-high"],
          signal: new AbortController().signal,
          candidateRunner: async ({ candidateIndex, worktreeCwd }) => {
            const target = path.join(worktreeCwd, "calc.mjs");
            if (candidateIndex === 0) {
              // Fixes add only; mul still broken
              fs.writeFileSync(target, "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a + b;\n", "utf8");
              return { status: "done", summary: "Fixed add" };
            }
            // Fixes mul only; add still broken
            fs.writeFileSync(target, "export const add = (a, b) => a - b;\nexport const mul = (a, b) => a * b;\n", "utf8");
            return { status: "done", summary: "Fixed mul" };
          },
          synthesisRunner: async ({ worktreeCwd, taskPrompt }) => {
            synthesisSawBothDiffs =
              taskPrompt.includes("CANDIDATE #1") &&
              taskPrompt.includes("CANDIDATE #2") &&
              taskPrompt.includes("a + b") &&
              taskPrompt.includes("a * b");
            fs.writeFileSync(
              path.join(worktreeCwd, "calc.mjs"),
              "export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\n",
              "utf8"
            );
            return { status: "done", summary: "Fused add + mul fixes" };
          },
        });
        const wtList = execFileSync("git", ["worktree", "list", "--porcelain"], {
          cwd: synRepo,
          encoding: "utf8",
          windowsHide: true,
        });
        const wtCount = wtList.split(/\r?\n/).filter((l) => l.startsWith("worktree ")).length;
        const finalCalc = fs.readFileSync(path.join(synRepo, "calc.mjs"), "utf8");
        return (
          res.ok &&
          res.appliedWinner &&
          res.synthesizedWinner === true &&
          synthesisSawBothDiffs &&
          res.candidates.length === 3 &&
          finalCalc.includes("a + b") &&
          finalCalc.includes("a * b") &&
          wtCount === 1
        );
      },
    },
  ];
}
