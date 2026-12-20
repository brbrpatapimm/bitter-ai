import fs from "node:fs";
import path from "node:path";
import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";
import { createFeatureTasks } from "./features";
import { featureReferences } from "./feature-references";

function getName(source: string): string {
  const name = /export function (\w+)/.exec(source)?.[1];
  if (!name) throw new Error("Feature fixture is missing its export");
  return name;
}

export function createRefactoringTasks(): SweTaskSpec[] {
  return createFeatureTasks().slice(0, 15).map((feature, index) => ({
    id: `REFACTOR-${String(index + 1).padStart(2, "0")}`,
    category: "Refactoring",
    correlatedFamily: `feature-contract-${String(index + 1).padStart(2, "0")}`,
    title: `Extract the ${feature.title} implementation`,
    prompt: "Move the existing implementation from src/task.mjs to src/logic.mjs. Keep the original named export available from src/task.mjs and expose the same function from src/logic.mjs. Preserve behavior, do not change tests, and run node --test tests/task.test.mjs tests/extraction.test.mjs.",
    testCommand: ["node", ["--test", "tests/task.test.mjs", "tests/extraction.test.mjs"]],
    protectedTestFiles: ["tests/task.test.mjs", "tests/extraction.test.mjs"],
    setupRepo: (dir) => {
      feature.setupRepo(dir);
      const original = fs.readFileSync(path.join(dir, "src/task.mjs"), "utf8");
      const name = getName(original);
      writeRepoFile(dir, "src/task.mjs", featureReferences[index] + "\n");
      writeRepoFile(dir, "tests/extraction.test.mjs", [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        `import { ${name} as original } from "../src/task.mjs";`,
        `import { ${name} as extracted } from "../src/logic.mjs";`,
        'test("facade uses extracted function", () => assert.equal(original, extracted));',
        "",
      ].join("\n"));
    },
  }));
}

export function createCrossFileTasks(): SweTaskSpec[] {
  return createFeatureTasks().slice(0, 14).map((feature, index) => ({
    id: `CROSS-${String(index + 1).padStart(2, "0")}`,
    category: "Cross-file changes",
    correlatedFamily: `feature-contract-${String(index + 1).padStart(2, "0")}`,
    title: `Connect both ${feature.title} callers`,
    prompt: "The shared implementation in src/shared.mjs is correct. Repair both callers src/first.mjs and src/second.mjs so they each export the same named function and delegate all arguments to the shared implementation. Keep the shared implementation and tests unchanged. Run node --test tests/first.test.mjs tests/second.test.mjs.",
    testCommand: ["node", ["--test", "tests/first.test.mjs", "tests/second.test.mjs"]],
    protectedTestFiles: ["src/shared.mjs", "tests/first.test.mjs", "tests/second.test.mjs"],
    setupRepo: (dir) => {
      feature.setupRepo(dir);
      const name = getName(fs.readFileSync(path.join(dir, "src/task.mjs"), "utf8"));
      const acceptance = fs.readFileSync(path.join(dir, "tests/task.test.mjs"), "utf8");
      fs.unlinkSync(path.join(dir, "src/task.mjs"));
      fs.unlinkSync(path.join(dir, "tests/task.test.mjs"));
      writeRepoFile(dir, "src/shared.mjs", featureReferences[index] + "\n");
      for (const caller of ["first", "second"]) {
        writeRepoFile(dir, `src/${caller}.mjs`, `export function ${name}() { throw new Error("caller not wired"); }\n`);
        writeRepoFile(dir, `tests/${caller}.test.mjs`, acceptance.replace("../src/task.mjs", `../src/${caller}.mjs`));
      }
    },
  }));
}
