import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("59. v0.11.1 First-Class present_plan Tool, Natural Plan Triggers & Zero-Flicker SmoothStreamingMarkdown", async () => {
  const planMod = (await import(
    "@/lib/plan-mode"
  )) as typeof import("@/lib/plan-mode");
  const toolDefs = (await import(
    "@/lib/chat/tool-definitions"
  )) as typeof import("@/lib/chat/tool-definitions");

  // 1. Real user phrasings from live trace must trigger Plan Mode cleanly
  assert.equal(
    planMod.shouldAutoTriggerPlanMode({
      message: "kita masuk ke mode planning :\nmenurut mu gimana kalau kita kembangkan\n1. Advanced Automated Testing",
    }),
    true,
    "Natural Indonesian 'mode planning' must trigger Plan Mode"
  );
  assert.equal(
    planMod.shouldAutoTriggerPlanMode({ message: "tampilkan /plan" }),
    true,
    "'tampilkan /plan' must trigger Plan Mode"
  );
  const inlineSlash = planMod.parseManualPlanSlash("tampilkan /plan");
  assert.equal(inlineSlash.isSlashPlan, true, "Inline '/plan' must parse as manual plan slash");
  assert.ok(inlineSlash.prompt.length > 0 && !inlineSlash.prompt.includes("/plan"));

  // 2. First-class `present_plan` tool must be registered in both Auto and Plan modes + ACP bridge + chat route
  const autoTools = toolDefs.buildAgentTools(true, root, false, [], "auto", true, false);
  const planTools = toolDefs.buildAgentTools(true, root, false, [], "plan", true, false);
  assert.ok(
    autoTools.some((t) => t.type === "function" && t.function.name === "present_plan"),
    "present_plan must be available in Auto mode for proactive planning"
  );
  assert.ok(
    planTools.some((t) => t.type === "function" && t.function.name === "present_plan"),
    "present_plan must be available in read-only Plan mode"
  );

  const routeSrc = readChatSource("tools/registry.ts", "tools/plan-tools.ts");
  assert.ok(
    routeSrc.includes('["present_plan", handlePresentPlan]') && routeSrc.includes("emittedInteractivePlan"),
    "chat/route.ts must execute present_plan and emit plan_approval SSE cleanly"
  );

  // 3. SmoothStreamingMarkdown must skip fade animation on already-revealed prefix (eliminates vanish/reappear flash)
  const streamMdSrc = fs.readFileSync(
    path.resolve(root, "components/app/smooth-streaming-markdown.tsx"),
    "utf8"
  );
  assert.ok(
    streamMdSrc.includes("createRehypeWordFade") &&
    streamMdSrc.includes("charCursor <= noFadeChars") &&
    streamMdSrc.includes("Math.max(initialRenderedStart"),
    "SmoothStreamingMarkdown must keep already-visible prefix static opacity 1 across handoff & re-parse"
  );
});
