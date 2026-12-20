import { test, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { runGitWorktreeTournament } from "@/lib/tournament/runner";

test("failed candidates cannot claim an existing user diff", async ({ onTestFinished }) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-winner-review-"));
  onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  const file = path.join(cwd, "note.txt");
  fs.writeFileSync(file, "original");
  fs.writeFileSync(path.join(cwd, "basic.test.js"), "require('node:assert').equal(2+2,4)");
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=Review", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
  fs.writeFileSync(file, "uncommitted user change");
  const result = await runGitWorktreeTournament({
    cwd, problem: "do nothing", verifyCommand: "node --test", applyWinner: false,
    liveModels: [], primaryModelChain: ["mock1", "mock2"], signal: new AbortController().signal,
    enableCrossSynthesis: false, candidateRunner: async () => ({ status: "failed", summary: "No edits" }),
  });
  expect(result.candidates).toHaveLength(2);
  expect(result.candidates.every(c => c.status === "failed" && c.verifyPassed)).toBe(true);
  expect(result.ok, result.winnerReason).toBe(false);
  expect(result.winnerIndex).toBeNull();
}, 90000);
