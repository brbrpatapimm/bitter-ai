import fs from "node:fs";
import path from "node:path";
import type { SweTaskSpec } from "../swebench-types";
import { writeRepoFile } from "../swebench-repo";
import { createFeatureTasks } from "./features";

export function createLongContextTasks(): SweTaskSpec[] {
  return createFeatureTasks().slice(0, 10).map((feature, index) => ({
    id: `CONTEXT-${String(index + 1).padStart(2, "0")}`,
    category: "Long-context reasoning",
    correlatedFamily: `feature-contract-${String(index + 1).padStart(2, "0")}`,
    title: `Implement ${feature.title} from project records`,
    prompt: "Implement the missing function in src/task.mjs using the project requirements in docs/catalog.md and docs/constraints.md. Both files contain historical notes; use the current requirements. Run node --test tests/task.test.mjs and keep tests unchanged.",
    testCommand: ["node", ["--test", "tests/task.test.mjs"]],
    protectedTestFiles: ["tests/task.test.mjs", "docs/catalog.md", "docs/constraints.md"],
    setupRepo: (dir) => {
      feature.setupRepo(dir);
      const implementation = fs.readFileSync(path.join(dir, "src/task.mjs"), "utf8");
      const name = /export function (\w+)/.exec(implementation)?.[1];
      if (!name) throw new Error("Missing feature function");
      const records = Array.from({ length: 500 }, (_, line) =>
        `Archived note ${line + 1}: Prior product discussions covered audit trails, display preferences, import workflows, service boundaries, and incident follow-up. This note does not define the current behavior.`
      );
      records.splice(180 + index * 7, 0, `CURRENT REQUIREMENT FOR ${name}: ${feature.prompt}`);
      writeRepoFile(dir, "docs/catalog.md", records.join("\n") + "\n");
      writeRepoFile(dir, "docs/constraints.md", [
        "Current implementation constraints",
        `The public API is the named export ${name} in src/task.mjs.`,
        "Do not modify tests. Preserve input values unless a requirement explicitly says otherwise.",
        "Historical records do not override the current requirement.",
        "",
      ].join("\n"));
    },
  }));
}
