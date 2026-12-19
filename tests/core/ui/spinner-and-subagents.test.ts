import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { root } from "@/tests/core/helpers/source";

test("v0.4.9 global spinner motion exemption & auto-subagent quote/casual follow-up filter", async () => {
  // 1. CSS reduced-motion block must exempt & preserve global spinners and shimmer across all devices
  const cssSrc = fs.readFileSync(path.resolve(root, "app/globals.css"), "utf8");
  const reducedBlockIdx = cssSrc.indexOf("@media (prefers-reduced-motion: reduce)");
  assert.ok(reducedBlockIdx >= 0, "globals.css should keep prefers-reduced-motion block");
  const reducedBlock = cssSrc.slice(reducedBlockIdx, reducedBlockIdx + 2400);
  assert.ok(reducedBlock.includes(":not(.animate-spin)"), "animate-spin must be exempted from reduced-motion freeze");
  assert.ok(reducedBlock.includes(":not(.ui-spinner-spin)"), "ui-spinner-spin must be exempted from reduced-motion freeze");
  assert.ok(reducedBlock.includes(":not(.bitter-shimmer-motion)"), "bitter-shimmer-motion must be exempted");
  assert.ok(reducedBlock.includes("bitter-global-spin"), "animate-spin must explicitly run bitter-global-spin");

  // 2. Quoted Select-to-Ask follow-ups with filenames like debug_world_audit.py must NOT auto-spawn scouts
  const subMod = (await import(
    "@/lib/subagents"
  )) as typeof import("@/lib/subagents");

  const quotedFollowUp = subMod.planAutoSubagents({
    message: [
      '> $dir = "C:\\Users\\Administrator\\Downloads\\Minecraft MCP\\scripts"',
      '> python "$dir\\debug_world_audit.py" --entity-radius 256',
      '> python "$dir\\debug_perf_profiler.py" --samples 5 --interval 0.5',
      "",
      "saya tidak perlu menjalankan ulang secara manual, seharus nya kan MCP untuk Agentic AI, yang penting sekarang apakah sudah berjalan dan normal MCP nya? dan gimana performa nya? dan rating dari keseluruhan",
    ].join("\n"),
    enabled: true,
    canUseLocalFs: true,
    hasWorkspaceFiles: true,
    hasSourceCodeFiles: true,
    isDesktopControlTurn: false,
    autoDeepResearch: false,
    hasPriorConversationTurns: true,
  });
  assert.equal(quotedFollowUp, null, "Quoted Select-to-Ask status/rating follow-up must NOT auto-spawn sub-agents");

  const shortQuotedAsk = subMod.planAutoSubagents({
    message: "> Kesiapan Agentic AI (DX)\n\noke kalau yang ini gimana?",
    enabled: true,
    canUseLocalFs: true,
    hasWorkspaceFiles: true,
    hasSourceCodeFiles: true,
    isDesktopControlTurn: false,
    autoDeepResearch: false,
    hasPriorConversationTurns: true,
  });
  assert.equal(shortQuotedAsk, null, "Short quoted Ask follow-up must NOT auto-spawn sub-agents");

  // Genuine unquoted performance audit request must STILL trigger audit_investigate
  const realAudit = subMod.planAutoSubagents({
    message: "Tolong audit performa codebase ini secara mendalam dan cari root cause memory leak",
    enabled: true,
    canUseLocalFs: true,
    hasWorkspaceFiles: true,
    hasSourceCodeFiles: true,
    isDesktopControlTurn: false,
    autoDeepResearch: false,
  });
  assert.ok(realAudit && realAudit.reason === "audit_investigate" && realAudit.tasks.length === 2);

  // 3. SmoothStreamingMarkdown must initialize synchronously from handoff ref and never wipe to 0 on non-empty replace_text
  const ssmSrc = fs.readFileSync(path.resolve(root, "components/app/smooth-streaming-markdown.tsx"), "utf8");
  assert.ok(ssmSrc.includes("useState<number>(initialStart)"), "SmoothStreamingMarkdown must initialize synchronously from initialStart");
  assert.ok(ssmSrc.includes("if (!text.trim())"), "SmoothStreamingMarkdown must only reset to 0 when replaced with empty text");

  // 4. ChatPane must render the Ask AI quote with its extracted parser and capsule.
  const chatPaneSrc = fs.readFileSync(path.resolve(root, "components/app/chat-pane.tsx"), "utf8");
  const messageListSrc = fs.readFileSync(path.resolve(root, "components/app/chat/message-list.tsx"), "utf8");
  const messageItemSrc = fs.readFileSync(path.resolve(root, "components/app/chat/message-item.tsx"), "utf8");
  const askQuoteSrc = [
    "components/app/chat/chat-helpers.ts",
    "components/app/chat/user-ask-quote-capsule.tsx",
  ].map((rel) => fs.readFileSync(path.resolve(root, rel), "utf8")).join("\n");
  assert.ok(
    askQuoteSrc.includes("function UserAskQuoteCapsule") &&
    chatPaneSrc.includes("<MessageList") &&
    messageListSrc.includes("<MessageItem") &&
    messageItemSrc.includes("<UserAskQuoteCapsule"),
    "ChatPane must render UserAskQuoteCapsule"
  );
  assert.ok(
    askQuoteSrc.includes("function parseAskQuotedUserMessage") &&
    messageItemSrc.includes("parseAskQuotedUserMessage("),
    "ChatPane must use parseAskQuotedUserMessage to strip raw '>' into the capsule"
  );
});
