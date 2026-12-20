// Run from the project root: npm run test:unit -- tests/verification-review.test.ts
import { expect, test } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { parseVerificationOutput } from "@/lib/chat/turn-outcome/verifier";
import { runVerificationCommand } from "@/lib/tournament/worktree";
import { evaluateCanonicalTurnOutcome } from "@/lib/chat/turn-outcome/decision";

function fixture(cleanup: (f: () => void) => void, source?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "bitter-verify-"));
  cleanup(() => rmSync(cwd, { recursive: true, force: true }));
  if (source) writeFileSync(join(cwd, "check.test.cjs"), source);
  return cwd;
}

for (const [id, source, expected] of [
  ["control", "require('node:test').test('active', () => {});", "passed"],
  ["empty", "", "skipped"],
  ["skipped only", "require('node:test').test.skip('inactive', () => {});", "skipped"],
] as const) {
  test("Stage 03: native Node spec output - " + id, ({onTestFinished}) => {
    const cwd = fixture(onTestFinished, source);
    const p = spawnSync(process.execPath, ["--test", "--test-reporter=spec"], {cwd, encoding:"utf8", windowsHide:true});
    expect(p.status, p.stderr).toBe(0);
    const verdict = parseVerificationOutput("node --test --test-reporter=spec", p.stdout, 0);
    expect(verdict.effectiveStatus, p.stdout).toBe(expected);
  });
}

test("Stage 02: a TAP runner with no tests must not pass tournament verification", async ({onTestFinished}) => {
  const cwd = fixture(onTestFinished);
  const v = await runVerificationCommand({cwd, verifyCommand:"node --test --test-reporter=tap", signal:new AbortController().signal});
  expect(v.exitCode).toBe(0);
  expect(v.outputTail).toMatch(/#\s*tests\s+0/);
  expect(v.passed, v.outputTail).toBe(false);
}, 60000);

test("Stage 03: no verify evidence must not become a positive verification verdict", () => {
  const v = evaluateCanonicalTurnOutcome({ taskKind:"verify", effectiveAppliedCount:0, verification:null });
  expect(v.status, v.summary).not.toBe("verified");
});
