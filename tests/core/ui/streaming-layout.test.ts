import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("61. v0.11.3 Deep Logic Audit Fixes (chat/route, WorkspaceShell, ChatPane, SmoothScrollArea & StreamingMarkdown)", async () => {
  const routeSrc = readChatSource("tools/plan-tools.ts", "final-reply.ts", "persist-final-turn.ts", "model-candidate-router.ts");
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-open-file-link.ts"), "utf8");
  const chatSrc = fs.readFileSync(path.resolve(root, "components/app/chat/use-chat-scroll.ts"), "utf8").replaceAll("\r\n", "\n");
  const scrollSrc = fs.readFileSync(path.resolve(root, "components/ui/smooth-scroll-area.tsx"), "utf8");
  const streamMdSrc = fs.readFileSync(path.resolve(root, "components/app/smooth-streaming-markdown.tsx"), "utf8");

  // 1. present_plan parses stringified JSON array steps & prevents duplicate plan checklist / replace_text re-injection
  assert.ok(routeSrc.includes("const parsedSteps = parseLenientJson(cleanedStepsStr)"), "present_plan must parse JSON-array string steps");
  assert.ok(routeSrc.includes("turnEmittedInteractivePlan") && routeSrc.includes("if (!toolTurn.turnEmittedInteractivePlan)"), "chat/route.ts must guard post-loop replace_text when present_plan emitted");
  assert.ok(routeSrc.includes("if (hasPlanApprovalItem)") && routeSrc.includes("const effectivePlanShown ="), "chat/route.ts must suppress duplicate checklist and implicit ask_user/chips when plan card is shown");
  assert.ok(routeSrc.includes("toolProfile: classifiedToolProfile"), "earlyComplexity must consume calibrated classifiedToolProfile");

  // 2. WorkspaceShell prioritizes exact path match before longest suffix match
  assert.ok(shellSrc.includes("if (p.length > bestLen && targetLow.endsWith(`/${p}`))"), "handleOpenFileLink must prioritize exact path then longest suffix");

  // 3. ChatPane resets streamRevealedLenRef on conversation switch
  assert.ok(chatSrc.includes("streamRevealedLenRef.current = 0;\n  }, [activeConversation?.id])"), "ChatPane must isolate streamRevealedLenRef per conversation");

  // 4. SmoothScrollArea honors wheel-up grace cooldown during streaming
  assert.ok(scrollSrc.includes("lastUserWheelUpAtRef") && scrollSrc.includes("performance.now() - lastUserWheelUpAtRef.current < 750"), "SmoothScrollArea must not yank viewport down when user wheels up during streaming");

  // 5. SmoothStreamingMarkdown aligns noFadeChars in rendered-text coordinates
  assert.ok(streamMdSrc.includes("estimateRenderedTextLen"), "SmoothStreamingMarkdown must measure noFadeChars in rendered-text coordinates");
});
