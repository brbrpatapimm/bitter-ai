import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("v0.8.0 Live Update (01 · Pure Seamless Above Steps): stream extraction, SSE event, untouched Zenitsu Thinking & steps UI", async () => {
  const streamGuard = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const iqMod = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");

  // 1. Clean live-update extraction preserves user-facing confirmation and strips markup/noise
  const goodUpdate = streamGuard.extractCleanLiveUpdateText(
    "Ya, tentu saja bisa. Di Fabric 1.21.11 kita bisa render custom Screen dengan blur native & rounded rect.\n<tool_call><function=list_files></function></tool_call>"
  );
  assert.equal(
    goodUpdate,
    "Ya, tentu saja bisa. Di Fabric 1.21.11 kita bisa render custom Screen dengan blur native & rounded rect."
  );
  assert.equal(streamGuard.extractCleanLiveUpdateText('{"ok": true}'), null, "Raw JSON must not become a live update");
  assert.equal(streamGuard.extractCleanLiveUpdateText("Safety: Safe"), null, "Classifier output must not become a live update");
  assert.equal(streamGuard.extractCleanLiveUpdateText("```ts\nconst x = 1;\n```"), null, "Code fence blocks must not become a live update");

  // 2. Core prompt stays strictly under IQ-01 2900-char budget while encouraging live updates
  const corePrompt = iqMod.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\demo",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(corePrompt.includes("LIVE UPDATES"), "Core prompt must mention natural live updates");
  assert.ok(corePrompt.length < 2900, `Core prompt exceeded IQ-01 budget: ${corePrompt.length}`);

  // 3. Backend emits live_update SSE events and frontend renders Lead above untouched Zenitsu Thinking logo + steps
  const routeSrc = readChatSource("live-update-emitter.ts");
  assert.ok(routeSrc.includes('send("live_update", liveItem)'), "chat/route.ts must emit live_update SSE events");
  const liveMessageSrc = fs.readFileSync(path.resolve(root, "components/app/chat/live-assistant-message.tsx"), "utf8");
  const leadIdx = liveMessageSrc.indexOf('data-live-update="lead"');
  const zenitsuIdx = liveMessageSrc.indexOf('src="/splash/ronin-start.jpg"');
  const progressIdx = liveMessageSrc.indexOf('data-live-update="progress"');
  assert.ok(leadIdx > 0 && zenitsuIdx > 0 && progressIdx > 0, "ChatPane must render lead & progress live updates alongside untouched Zenitsu Thinking logo");
  assert.ok(liveMessageSrc.lastIndexOf('data-live-update="lead"') < zenitsuIdx, "Live update lead must render ABOVE Zenitsu Thinking + steps");
});
