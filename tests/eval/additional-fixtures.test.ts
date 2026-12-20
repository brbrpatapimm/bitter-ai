import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createAdditionalBugTasks, additionalBugReferences } from "@/scripts/eval/swebench/additional-bugs";
import { createLongContextTasks } from "@/scripts/eval/swebench/long-context";
import { createRecoveryTasks, recoveryFixtures } from "@/scripts/eval/swebench/recovery";
import { featureReferences } from "@/scripts/eval/swebench/feature-references";
import { runTestCmd } from "@/scripts/eval/swebench-repo";

const additionalCases = [
  ...createAdditionalBugTasks().map((task, i) => ({
    id: task.id,
    task,
    source: additionalBugReferences[i],
  })),
  ...createRecoveryTasks().map((task, i) => ({
    id: task.id,
    task,
    source: recoveryFixtures[i].reference,
  })),
  ...createLongContextTasks().map((task, i) => ({
    id: task.id,
    task,
    source: featureReferences[i],
  })),
];

test.each(additionalCases)(
  "additional fixture $id fails cleanly before fix and passes with reference fix",
  ({ task, source }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `bitter-extra-${task.id}-`));
    try {
      const repo = path.join(root, task.id);
      task.setupRepo(repo);
      const before = runTestCmd(repo, task.testCommand);
      expect(before.passed, task.id).toBe(false);
      expect(before.output, task.id).not.toMatch(/ERR_MODULE_NOT_FOUND|Invalid or unexpected token/);
      fs.writeFileSync(path.join(repo, "src/task.mjs"), source + "\n");
      const after = runTestCmd(repo, task.testCommand);
      expect(after.passed, `${task.id}: ${after.output}`).toBe(true);
      if (task.category === "Long-context reasoning") {
        const text = fs.readFileSync(path.join(repo, "docs/catalog.md"), "utf8");
        expect(text.length).toBeGreaterThan(60000);
        expect(text.match(/CURRENT REQUIREMENT FOR/g)).toHaveLength(1);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  15_000
);
