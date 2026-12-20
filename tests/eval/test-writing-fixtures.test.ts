import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";
import { createTestWritingTasks } from "@/scripts/eval/swebench/test-writing";
import { initGitRepo, inspectGitDiff, runTestCmd } from "@/scripts/eval/swebench-repo";

const cases: Record<string, string> = {
  "UT-01": "assert.deepEqual([-1,0,5,10,11].map(n=>f(n,0,10)),[0,0,5,10,10]);",
  "UT-02": "assert.equal(f(' A@Example.COM '),'a@example.com');",
  "UT-03": "assert.deepEqual([-1,0,5,10,11].map(n=>f(n,0,10)),[false,true,true,true,false]);",
  "UT-04": "assert.deepEqual([1,0,-1,1.5,'1'].map(f),[true,false,false,false,false]);",
  "UT-05": "assert.equal(f(' HELLO  World '),'hello-world');",
  "UT-06": "assert.equal(f(10,3,.2),24);",
  "UT-07": "const x=[{id:'b'},{id:'a'},{id:'b'},{id:'c'}];assert.deepEqual(f(x),['b','a','c']);assert.deepEqual(x.map(v=>v.id),['b','a','b','c']);",
  "UT-08": "const x=[0,1,2,3,4];assert.deepEqual(f(x,1,2),[2,3]);assert.notEqual(f(x,0,1),x);",
  "UT-09": "assert.equal(f(['admin'],'admin'),true);assert.equal(f(['admin'],'min'),false);assert.equal(f(['admin'],'ADMIN'),false);",
  "UT-10": "assert.equal(f({timeout:0}),0);assert.equal(f({timeout:30}),30);assert.equal(f({}),1000);",
};

const testWritingCases = createTestWritingTasks().map((task) => ({
  id: task.id,
  task,
}));

test.each(testWritingCases)(
  "test-writing fixture $id rejects empty suite and accepts tests catching each mutant",
  ({ task }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-ut-${task.id}-`));
    try {
      const repo = path.join(root, task.id);
      task.setupRepo(repo);
      expect(runTestCmd(repo, task.testCommand).passed, task.id).toBe(false);
      const source = fs.readFileSync(path.join(repo, "src/task.mjs"), "utf8");
      const name = /export const (\w+)/.exec(source)?.[1];
      if (!name) throw new Error(`Missing exported function in ${task.id}`);
      const testFile = path.join(repo, "tests/task.test.mjs");
      fs.mkdirSync(path.dirname(testFile), { recursive: true });
      fs.writeFileSync(
        testFile,
        [
          'import {test} from "node:test";',
          'import assert from "node:assert/strict";',
          `import { ${name} as f } from "../src/task.mjs";`,
          `test("contract",()=>{${cases[task.id]}});`,
        ].join("\n")
      );
      expect(runTestCmd(repo, task.testCommand).passed, task.id).toBe(true);
      expect(fs.readFileSync(path.join(repo, "src/task.mjs"), "utf8")).toBe(source);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  15_000
);

test("diff inspection detects staged and untracked benchmark files", ({ onTestFinished }) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-diff-check-"));
  onTestFinished(() => fs.rmSync(repo, { recursive: true, force: true }));
  fs.writeFileSync(path.join(repo, "protected.txt"), "before");
  initGitRepo(repo);
  fs.writeFileSync(path.join(repo, "protected.txt"), "after");
  execFileSync("git", ["add", "protected.txt"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "new.txt"), "new");
  expect(inspectGitDiff(repo).changedFiles.sort()).toEqual(["new.txt", "protected.txt"]);
});
