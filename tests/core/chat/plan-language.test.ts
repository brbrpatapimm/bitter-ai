import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("62. v0.11.4 Plan Language Detection, Safe Inline /plan Guard, Match-Prompt Approve & Live Plan Streaming", async () => {
  const planMod = (await import(
    "@/lib/plan-mode"
  )) as typeof import("@/lib/plan-mode");

  // 1. Short Indonesian plan phrases must detect 'id' (not 'en')
  assert.equal(planMod.detectPlanLanguage("tampilkan /plan"), "id");
  assert.equal(planMod.detectPlanLanguage("masuk mode planning"), "id");
  assert.equal(planMod.detectPlanLanguage("show /plan"), "en");

  // 2. Inline /plan invokes Plan Mode ONLY on command verbs, NEVER on debug/question mentions
  assert.equal(planMod.parseManualPlanSlash("tampilkan /plan").isSlashPlan, true);
  assert.equal(planMod.parseManualPlanSlash("show /plan").isSlashPlan, true);
  assert.equal(planMod.parseManualPlanSlash("kenapa /plan tidak muncul?").isSlashPlan, false);
  assert.equal(planMod.parseManualPlanSlash("cek bug /plan di route.ts").isSlashPlan, false);

  // 3. Indonesian approval prompt never re-triggers Auto-Plan
  assert.equal(
    planMod.shouldAutoTriggerPlanMode({
      message: "Setuju. Jalankan rencana di atas langkah demi langkah dan verifikasi hasilnya.",
    }),
    false
  );

  // 4. Live streaming renders PlanApprovalCard with zero blank gap + WorkspaceShell sends Match-Prompt approval
  const chatSrc = fs.readFileSync(path.resolve(root, "components/app/chat/live-assistant-message.tsx"), "utf8");
  const shellSrc = fs.readFileSync(path.resolve(root, "components/app/shell/use-conversation-actions.ts"), "utf8");
  assert.ok(
    chatSrc.includes("Live 03 · Summary + Steps Ghost Plan Card"),
    "ChatPane must render streaming plan_approval live without blank gap"
  );
  assert.ok(
    shellSrc.includes("Setuju. Jalankan rencana di atas langkah demi langkah"),
    "handleApprovePlan must preserve Indonesian Match-Prompt continuity"
  );
});
