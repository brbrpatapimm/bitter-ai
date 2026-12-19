import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createCrossFileTasks, createRefactoringTasks } from "@/scripts/eval/swebench/structural";
import { runTestCmd } from "@/scripts/eval/swebench-repo";

test("structural tasks start failing and pass after a reference extraction or wiring", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-structural-"));
  try {
    for (const task of [...createRefactoringTasks(), ...createCrossFileTasks()]) {
      const repo = path.join(root, task.id);
      task.setupRepo(repo);
      expect(runTestCmd(repo, task.testCommand).passed, task.id).toBe(false);
      if (task.id.startsWith("REFACTOR")) {
        const source = fs.readFileSync(path.join(repo, "src/task.mjs"), "utf8");
        const name = /export const (\w+)/.exec(source)?.[1];
        if (!name) throw new Error(`Missing export in ${task.id}`);
        fs.writeFileSync(path.join(repo, "src/logic.mjs"), source);
        fs.writeFileSync(path.join(repo, "src/task.mjs"), `export { ${name} } from "./logic.mjs";\n`);
      } else {
        const source = fs.readFileSync(path.join(repo, "src/shared.mjs"), "utf8");
        const name = /export const (\w+)/.exec(source)?.[1];
        if (!name) throw new Error(`Missing export in ${task.id}`);
        for (const target of ["first", "second"]) {
          fs.writeFileSync(path.join(repo, `src/${target}.mjs`), `export { ${name} } from "./shared.mjs";\n`);
        }
      }
      const result = runTestCmd(repo, task.testCommand);
      expect(result.passed, task.id + ": " + result.output).toBe(true);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30000);
