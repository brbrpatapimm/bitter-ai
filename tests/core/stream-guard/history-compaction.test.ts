import { test } from "vitest";
import * as hermes from "@/lib/bitter-guards";
import assert from "node:assert/strict";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";

test("compressConversationHistory: Phase A prunes old tool output & Phase B leaves no orphaned tool messages", () => {
  const hugeOut = "x".repeat(2200);
  const sample: ChatCompressionMessage[] = [
    { role: "system", content: "System instructions." },
    { role: "user", content: "Start investigation" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tc1", type: "function", function: { name: "read_file", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "tc1", content: hugeOut },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tc2", type: "function", function: { name: "read_file", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "tc2", content: hugeOut },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tc3", type: "function", function: { name: "search_code", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "tc3", content: hugeOut },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tc4", type: "function", function: { name: "list_files", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "tc4", content: "ok-recent-1" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "tc5", type: "function", function: { name: "run_verification", arguments: "{}" } }],
    },
    { role: "tool", tool_call_id: "tc5", content: "ok-recent-2" },
  ];

  const phaseA = hermes.compressConversationHistory(sample, 4500);
  assert.ok(String(phaseA[3].content).includes("context compressor"));
  assert.ok(String(phaseA[3].content).length < 1000);

  const phaseB = hermes.compressConversationHistory(sample, 1600);
  assert.ok(phaseB.length < sample.length);
  assert.ok(phaseB.some((m) => String(m.content || "").includes("Context Compressor Digest")));
  assert.ok(
    phaseB.some((m) => m.role === "user" && String(m.content || "").includes("Start investigation")),
    "Phase B context compression MUST ALWAYS preserve the active user prompt verbatim"
  );
  for (let i = 0;i < phaseB.length;i++) {
    if (phaseB[i].role === "tool") {
      assert.ok(i > 0);
      const prev = phaseB[i - 1];
      assert.ok(
        (prev.role === "assistant" && Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0) ||
        prev.role === "tool"
      );
    }
  }
});
