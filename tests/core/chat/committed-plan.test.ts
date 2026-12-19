import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("v0.11.7-antigravity-steps: committed plan normalization, zero bogus auto-steps & clean AgentPlanCard", async () => {
  const sg = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const routeSrc = readChatSource("turn-orchestrator.ts", "turn-presentation.ts", "tools/plan-tools.ts", "agent-step-loop.ts");
  const toolDefsSrc = fs.readFileSync(path.resolve(root, "lib/chat/definitions/planning.ts"), "utf8");
  const planCardSrc = fs.readFileSync(path.resolve(root, "components/app/agent-plan-card.tsx"), "utf8");

  // 1. normalizeCommittedPlanSteps strips robotic prefixes, supports skipped, and deduplicates consecutive repeats
  const normalized = sg.normalizeCommittedPlanSteps([
    { title: "Step 1: Optimize scroll & CSS", status: "done" },
    { title: "0.2. Optimize StreamingMarkdown rendering", status: "in_progress" },
    { title: "2. Optimize StreamingMarkdown rendering", status: "in_progress" },
    { title: "[P0] Clean up unused cache", status: "skipped" },
    { title: "3) Verify build & unit tests", status: "pending" },
    { title: "   ", status: "pending" },
  ]);
  assert.equal(normalized.length, 4);
  assert.deepEqual(normalized[0], { title: "Optimize scroll & CSS", status: "done" });
  assert.deepEqual(normalized[1], { title: "Optimize StreamingMarkdown rendering", status: "in_progress" });
  assert.deepEqual(normalized[2], { title: "Clean up unused cache", status: "skipped" });
  assert.deepEqual(normalized[3], { title: "Verify build & unit tests", status: "pending" });

  const planModeSteps = sg.normalizeCommittedPlanSteps(
    [{ title: "Phase 1: Draft API contract", status: "in_progress" }],
    true
  );
  assert.deepEqual(planModeSteps, [{ title: "Draft API contract", status: "pending" }]);

  // 2. Backend route never auto-appends reactive tool steps or bogus Drafting/Summarize/Waiting/Rate-limit steps
  assert.ok(!routeSrc.includes("trackAutoToolStart"));
  assert.ok(!routeSrc.includes('title: "Drafting response"'));
  assert.ok(!routeSrc.includes('title: "Summarize & respond"'));
  assert.ok(!routeSrc.includes('title: "Analyze request & inspect context"'));
  assert.ok(!routeSrc.includes('title: "Waiting for slot"'));
  assert.ok(routeSrc.includes("normalizeCommittedPlanSteps("));

  // 3. Tool contract enforces committed upfront 3-8 user-friendly steps & supports skipped
  assert.ok(toolDefsSrc.includes("FULL ordered list") && toolDefsSrc.includes('"skipped"'));

  // 4. AgentPlanCard uses clean Antigravity single-left-icon layout without StepKindIcon or layout="position"
  assert.ok(planCardSrc.includes("FourDotSpinner") && planCardSrc.includes("StepStatusIcon"));
  assert.ok(!planCardSrc.includes("StepKindIcon") && !planCardSrc.includes('layout="position"'));
});
