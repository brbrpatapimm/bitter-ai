import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import assert from "node:assert/strict";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("ToolLoopBreaker: exact_repeat after 3 identical calls, read_file dedupe on 2nd call & file_churn after 5 edits", () => {
  const breaker = new hermes.ToolLoopBreaker(3, 5);
  for (let i = 0;i < 3;i++) {
    const res = breaker.checkAndRecord("run_command", '{"command":"npm test"}');
    assert.equal(res.allowed, true);
  }
  const blockedRepeat = breaker.checkAndRecord("run_command", '{"command":"npm test"}');
  assert.equal(blockedRepeat.allowed, false);
  assert.equal(blockedRepeat.reason, "exact_repeat");

  const rf1 = breaker.checkAndRecord("read_file", '{"path":"package.json"}');
  assert.equal(rf1.allowed, true);
  const rf2 = breaker.checkAndRecord("read_file", '{"path":"package.json"}');
  assert.equal(rf2.allowed, false);
  assert.equal(rf2.reason, "exact_repeat");

  for (let i = 0;i < 5;i++) {
    const editOk = breaker.checkAndRecord(
      "edit_file",
      JSON.stringify({ path: "src/app.ts", idx: i }),
      path.resolve(root, "src/app.ts")
    );
    assert.equal(editOk.allowed, true);
  }
  const blockedChurn = breaker.checkAndRecord(
    "edit_file",
    JSON.stringify({ path: "src/app.ts", idx: 5 }),
    path.resolve(root, "src/app.ts")
  );
  assert.equal(blockedChurn.allowed, false);
  assert.equal(blockedChurn.reason, "file_churn");
});
