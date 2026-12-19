import { test } from "vitest";
import assert from "node:assert/strict";

test("acp-session-continuity: survives Phase-B compression, cross-turn DB rebuild, ask_user toggle, & wrap-up without amnesia", async () => {
  const cliCompat = (await import(
    "@/lib/cli-provider-compat"
  )) as typeof import("@/lib/cli-provider-compat");

  const makeTool = (name: string) => ({
    type: "function" as const,
    function: { name, description: name, parameters: { type: "object", properties: {} } },
  });

  const casualTools = [makeTool("web_search"), makeTool("ask_user")];
  const codingWithAskAndMcp = [
    makeTool("write_file"),
    makeTool("run_command"),
    makeTool("ask_user"),
    makeTool("mcp__real__get_script_content"),
    makeTool("mcp__real__live_reload"),
  ];
  const codingNoAskAndMcp = [
    makeTool("write_file"),
    makeTool("run_command"),
    makeTool("mcp__real__get_script_content"),
    makeTool("mcp__real__live_reload"),
  ];
  const fullWithDesktopAndMcp = [
    ...codingNoAskAndMcp,
    makeTool("control_app"),
  ];

  const casualSig = cliCompat.computeStableMcpToolSig(casualTools);
  const codingAskSig = cliCompat.computeStableMcpToolSig(codingWithAskAndMcp);
  const codingNoAskSig = cliCompat.computeStableMcpToolSig(codingNoAskAndMcp);
  const fullSig = cliCompat.computeStableMcpToolSig(fullWithDesktopAndMcp);
  const wrapUpSig = cliCompat.computeStableMcpToolSig(undefined);

  assert.notEqual(casualSig, codingAskSig, "Upgrading from casual to coding+MCP must open fresh session");
  assert.equal(codingAskSig, codingNoAskSig, "Hiding ask_user after interview must NOT reset ACP session");
  assert.equal(codingAskSig, fullSig, "Toggling control_app must NOT reset ACP session");
  assert.equal(wrapUpSig, null, "Wrap-up step (omitToolsForRetry) must return null sig so warm session is reused");

  const now = Date.now();
  // Simulate Turn 12 after 20 tool calls, where Phase-B compression shrinks messages.length from 44 -> 10
  const compressedMsgs = [
    { role: "system", content: "System prompt" },
    { role: "system", content: "[Context Compressor Digest: compacted 15 earlier step groups]" },
    { role: "user", content: "1. ikuti posisi player 3x3" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_step19", type: "function", function: { name: "mcp__real__get_script_content", arguments: "{\"docId\":114}" } }],
    },
    { role: "tool", tool_call_id: "call_step19", content: "local G = ... -- 15,000 chars script" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_step20", type: "function", function: { name: "read_file", arguments: "{\"path\":\"growblox_auto_tile_ui.luau\"}" } }],
    },
    { role: "tool", tool_call_id: "call_step20", content: "line 1\n" + "x".repeat(18_000) + "\nEND_OF_FILE" },
  ];

  const prevInTurn = {
    sessionId: "sess_acp_1",
    modelId: "gemini-4-hydrogen-high",
    conversationKey: "conv:de711249",
    planMode: false,
    mcpToolSig: codingAskSig!,
    turnId: "turn_12",
    sentCount: 44, // Much larger than compressedMsgs.length (7)!
    lastSentMsgSig: cliCompat.computeMessageSignature(compressedMsgs[4]), // call_step19
    lastUserMsgSig: cliCompat.computeMessageSignature(compressedMsgs[2]),
    userTurnCount: 1,
    lastUsedAt: now - 5_000,
    busy: false,
  };

  // 1) Compression-proof in-turn reuse despite messages.length (7) < prev.sentCount (44)
  const inTurnReuse = cliCompat.resolveAcpSessionReuse(prevInTurn, {
    messages: compressedMsgs,
    modelId: "gemini-4-hydrogen-high",
    conversationKey: "conv:de711249",
    planMode: false,
    mcpToolSig: codingNoAskSig,
    turnId: "turn_12",
    now,
  });
  assert.equal(inTurnReuse.reuse, true, "Must reuse warm ACP session even when Phase-B compression shrinks messages.length");
  assert.equal(inTurnReuse.mode, "in-turn");
  assert.equal(inTurnReuse.deltaMessages.length, 2, "Delta must contain only step 20 assistant+tool");

  // 2) Tool delta preserves REAL tool name ("read_file") and full 18KB file content (not chopped at 8KB!)
  const nameMap = cliCompat.buildToolCallNameMap(compressedMsgs);
  const formattedDelta = cliCompat.formatDeltaMessagesForReuse(inTurnReuse.deltaMessages, nameMap);
  assert.ok(formattedDelta.text.includes("[Tool Result: read_file]"), "Delta must label tool by real name, not opaque call_id");
  assert.ok(formattedDelta.text.includes("END_OF_FILE"), "Delta must preserve full 18KB file without chopping at 8KB");

  // 3) Wrap-up step (`mcpToolSig: null`) reuses the SAME warm session & omits <tool_call> reminder
  const wrapUpMsgs = [
    ...compressedMsgs,
    { role: "system", content: "Tool step limit reached for this turn. Output your complete final answer." },
  ];
  const prevBeforeWrap = {
    ...prevInTurn,
    lastSentMsgSig: cliCompat.computeMessageSignature(compressedMsgs[6]),
  };
  const wrapUpReuse = cliCompat.resolveAcpSessionReuse(prevBeforeWrap, {
    messages: wrapUpMsgs,
    modelId: "gemini-4-hydrogen-high",
    conversationKey: "conv:de711249",
    planMode: false,
    mcpToolSig: null,
    turnId: "turn_12",
    now,
  });
  assert.equal(wrapUpReuse.reuse, true, "Wrap-up step must reuse warm ACP session");
  const wrapDelta = cliCompat.formatDeltaMessagesForReuse(wrapUpReuse.deltaMessages, nameMap, {
    omitToolReminder: true,
  });
  assert.ok(!wrapDelta.text.includes("[Reminder] Emit ONLY <tool_call>"), "Wrap-up delta must not inject <tool_call> reminder");

  // 4) Cross-turn continuation ("lanjutkan" after 44-step Turn 12) when DB rebuilds only 4 messages!
  const turn13DbMsgs = [
    { role: "system", content: "System prompt\n<resume_checkpoint>Resume immediately.</resume_checkpoint>" },
    { role: "user", content: "1. ikuti posisi player 3x3" },
    { role: "assistant", content: "Ringkasan Turn 12..." },
    { role: "user", content: "lanjutkan" },
  ];
  const crossTurnReuse = cliCompat.resolveAcpSessionReuse(prevBeforeWrap, {
    messages: turn13DbMsgs,
    modelId: "gemini-4-hydrogen-high",
    conversationKey: "conv:de711249",
    planMode: false,
    mcpToolSig: fullSig,
    turnId: "turn_13",
    now: now + 30_000,
  });
  assert.equal(crossTurnReuse.reuse, true, "Turn 13 ('lanjutkan') must reuse Turn 12's live ACP session despite DB rebuilding fewer messages");
  assert.equal(crossTurnReuse.mode, "cross-turn");
  const turn13Delta = cliCompat.formatDeltaMessagesForReuse(crossTurnReuse.deltaMessages);
  assert.ok(turn13Delta.text.includes("[User]\nlanjutkan"), "Cross-turn delta must send the new user message");
  assert.ok(turn13Delta.text.includes("<resume_checkpoint>"), "Cross-turn delta must forward new resume_checkpoint");

  // 5) Even sending identical "lanjutkan" a second time (Turn 14 with new turnId) still reuses!
  const prevTurn13 = {
    ...prevBeforeWrap,
    turnId: "turn_13",
    lastUserMsgSig: cliCompat.computeMessageSignature(turn13DbMsgs[3]),
    lastSentMsgSig: cliCompat.computeMessageSignature(turn13DbMsgs[3]),
    userTurnCount: 2,
  };
  const turn14Reuse = cliCompat.resolveAcpSessionReuse(prevTurn13, {
    messages: [...turn13DbMsgs, { role: "assistant", content: "..." }, { role: "user", content: "lanjutkan" }],
    modelId: "gemini-4-hydrogen-high",
    conversationKey: "conv:de711249",
    planMode: false,
    mcpToolSig: fullSig,
    turnId: "turn_14",
    now: now + 60_000,
  });
  assert.equal(turn14Reuse.reuse, true, "Repeated 'lanjutkan' on a new turnId must still reuse warm session");

  // 6) Switching conversation OR toggling Plan Mode OR upgrading casual -> coding+MCP MUST open fresh session
  assert.equal(
    cliCompat.resolveAcpSessionReuse(prevTurn13, {
      messages: turn13DbMsgs,
      modelId: "gemini-4-hydrogen-high",
      conversationKey: "conv:OTHER_CHAT",
      planMode: false,
      mcpToolSig: fullSig,
      turnId: "turn_other",
      now,
    }).reuse,
    false,
    "Different conversationId must open fresh session"
  );
  assert.equal(
    cliCompat.resolveAcpSessionReuse(prevTurn13, {
      messages: turn13DbMsgs,
      modelId: "gemini-4-hydrogen-high",
      conversationKey: "conv:de711249",
      planMode: true,
      mcpToolSig: fullSig,
      turnId: "turn_plan",
      now,
    }).reuse,
    false,
    "Toggling Plan Mode must open fresh session"
  );
});
