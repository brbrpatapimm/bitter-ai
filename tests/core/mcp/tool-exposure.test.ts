import { test } from "vitest";
import assert from "node:assert/strict";

test("large-mcp-exposure: exposes all >=68 tools per MCP server across loader, ACP XML bridge, profile router, & provider cap", async () => {
  const mcpClient = (await import(
    "@/lib/mcp-client"
  )) as typeof import("@/lib/mcp-client");
  const cliCompat = (await import(
    "@/lib/cli-provider-compat"
  )) as typeof import("@/lib/cli-provider-compat");
  const to = (await import(
    "@/lib/token-optimizer"
  )) as typeof import("@/lib/token-optimizer");
  const aa = (await import(
    "@/lib/app-automation"
  )) as typeof import("@/lib/app-automation");

  // A) Loader caps must never truncate large MCP servers like `real` (~68 tools) at 20
  assert.ok(
    mcpClient.MAX_MCP_TOOLS_PER_SERVER >= 100,
    `MAX_MCP_TOOLS_PER_SERVER must be >= 100 (got ${mcpClient.MAX_MCP_TOOLS_PER_SERVER})`
  );
  assert.ok(
    mcpClient.MAX_TOTAL_MCP_TOOLS >= 200,
    `MAX_TOTAL_MCP_TOOLS must be >= 200 (got ${mcpClient.MAX_TOTAL_MCP_TOOLS})`
  );
  assert.ok(
    cliCompat.MAX_CLI_TOOL_BRIDGE_SIGNATURES >= 200,
    `MAX_CLI_TOOL_BRIDGE_SIGNATURES must be >= 200 (got ${cliCompat.MAX_CLI_TOOL_BRIDGE_SIGNATURES})`
  );

  // B) ACP XML bridge includes all 40 core tools + all 70 MCP `real` tools (including rspy tools at the tail)
  const makeTool = (name: string) => ({
    type: "function" as const,
    function: {
      name,
      description: `Tool ${name}`,
      parameters: { type: "object", properties: { target: { type: "string" } } },
    },
  });
  const coreTools = Array.from({ length: 40 }, (_, i) => makeTool(`core_tool_${i}`));
  const realMcpTools = [
    ...Array.from({ length: 65 }, (_, i) => makeTool(`mcp__real__tool_${String(i).padStart(2, "0")}`)),
    makeTool("mcp__real__remote_spy"),
    makeTool("mcp__real__inbound_spy"),
    makeTool("mcp__real__spy_namecall"),
    makeTool("mcp__real__spy_closure"),
    makeTool("mcp__real__fire_remote"),
  ];
  const combinedTools = [...coreTools, ...realMcpTools];
  const directive = cliCompat.buildToolBridgeDirective(combinedTools);
  assert.ok(directive.includes("mcp__real__remote_spy(target)"), "ACP bridge must expose mcp__real__remote_spy");
  assert.ok(directive.includes("mcp__real__inbound_spy(target)"), "ACP bridge must expose mcp__real__inbound_spy");
  assert.ok(directive.includes("mcp__real__spy_namecall(target)"), "ACP bridge must expose mcp__real__spy_namecall");
  assert.ok(directive.includes("mcp__real__spy_closure(target)"), "ACP bridge must expose mcp__real__spy_closure");
  assert.ok(directive.includes("mcp__real__fire_remote(target)"), "ACP bridge must expose mcp__real__fire_remote");

  // C) Roblox + rspy / MCP prompts are NOT misclassified as pure desktop control & keep all mcp__* tools
  assert.equal(
    aa.isPureDesktopControlTurn("buka roblox lalu jalankan remote-spy"),
    false,
    "Roblox + remote-spy prompt must not be treated as pure desktop control that skips MCP loading"
  );
  // Regression: short follow-up ("oke lanjut", "jalankan") after a coding/MCP reply that mentions "Klik" / "drag"
  // must NEVER be hijacked into pure desktop control mode or drop mcp__* tools!
  const codingReplyWithUiVerbs =
    "Script lengkap panel 5x5 sudah ditulis ke growblox_auto_tile_ui.luau namun belum sempat dieksekusi karena mcp__real__execute_file meminta filePath.\n" +
    "1. Klik kotak mana saja di sekitar You untuk memilih tile target.\n" +
    "2. Kontrol Window: bisa di-drag lewat top bar, minimize, dan close.\n" +
    "Balas \"jalankan\" untuk langsung mengeksekusi growblox_auto_tile_ui.luau ke client Roblox.";
  assert.equal(
    aa.isPureDesktopControlTurn("oke lanjut", codingReplyWithUiVerbs),
    false,
    "Short follow-up 'oke lanjut' in a coding/MCP thread mentioning 'Klik'/'drag' must NOT hijack to pure desktop control"
  );
  assert.equal(
    aa.isPureDesktopControlTurn("jalankan", codingReplyWithUiVerbs),
    false,
    "Short follow-up 'jalankan' in a coding/MCP thread must NOT hijack to pure desktop control"
  );
  assert.equal(
    aa.isPureDesktopControlTurn("tinggal di play", "Saya sudah membuka YouTube di Brave untuk mencari lagunya."),
    true,
    "Legitimate short follow-up inside a pure desktop/browser thread must still fast-route to desktop control"
  );
  for (const followMsg of ["oke lanjut", "jalankan"]) {
    const followProfile = to.classifyToolProfile({
      message: followMsg,
      recentContext: codingReplyWithUiVerbs,
      isDesktopControlTurn: false,
      isActiveDesktopContext: false,
      isPlanMode: false,
      isDeepCoding: false,
      autoDeepResearch: false,
      hasAttachments: false,
      hasImageAttachments: false,
      hasDirectSkill: false,
      hasRelevantMcp: true,
    });
    assert.equal(
      followProfile,
      "coding",
      `Short follow-up '${followMsg}' after coding/MCP reply must stay in 'coding' profile (got '${followProfile}')`
    );
    const followPruned = to.pruneToolsForProfile(combinedTools, followProfile);
    assert.ok(
      followPruned.some((t) => t.type === "function" && t.function.name === "mcp__real__remote_spy"),
      `Short follow-up '${followMsg}' must keep all mcp__real__* tools intact`
    );
  }
  const profile = to.classifyToolProfile({
    message: "buka roblox lalu pakai rspy dari mcp real",
    isDesktopControlTurn: false,
    isActiveDesktopContext: false,
    isPlanMode: false,
    isDeepCoding: false,
    autoDeepResearch: false,
    hasAttachments: false,
    hasImageAttachments: false,
    hasDirectSkill: false,
    hasRelevantMcp: true,
  });
  assert.equal(profile, "full", "Roblox + rspy with MCP enabled must classify as full");
  const pruned = to.pruneToolsForProfile(combinedTools, profile);
  assert.ok(
    pruned.some((t) => t.type === "function" && t.function.name === "mcp__real__remote_spy"),
    "Pruned tool list for full profile must keep mcp__real__remote_spy"
  );

  // D) Provider API cap preserves full list for Antigravity ACP and prioritizes mentioned MCP server on OpenAI/OpenRouter >120 tools
  const extraServerTools = Array.from({ length: 80 }, (_, i) => makeTool(`mcp__other__op_${i}`));
  const hugeToolSet = [...coreTools, ...extraServerTools, ...realMcpTools]; // 40 + 80 + 70 = 190 tools
  assert.equal(
    to.capToolsForProviderApi(hugeToolSet, "antigravity::gemini-4-hydrogen-high", "pakai real rspy").length,
    hugeToolSet.length,
    "Antigravity ACP models must receive full uncapped tool list"
  );
  const openAiCapped = to.capToolsForProviderApi(hugeToolSet, "openrouter::gpt-4o", "pakai mcp real remote-spy");
  assert.equal(openAiCapped.length, 120, "OpenAI-compatible providers must cap cleanly at <=120 tools");
  assert.ok(
    openAiCapped.some((t) => t.type === "function" && t.function.name === "mcp__real__remote_spy"),
    "Provider cap must prioritize mentioned MCP server (`real`) so remote_spy survives"
  );

  // E) ACP XML bridge preserves concise MCP tool descriptions (stripping [MCP: ...] prefix)
  const describedTools = [
    makeTool("run_command"),
    {
      type: "function" as const,
      function: {
        name: "mcp__real__live_reload",
        description: "[MCP: real] Run or reload a persistent script cleanly, tearing down the previous run first. Extra detail.",
        parameters: { type: "object", properties: { code: { type: "string" }, label: { type: "string" } } },
      },
    },
  ];
  const descDirective = cliCompat.buildToolBridgeDirective(describedTools);
  assert.ok(
    descDirective.includes("mcp__real__live_reload(code, label) — Run or reload a persistent script cleanly, tearing down the previous run first."),
    `ACP bridge must preserve concise MCP tool description (got: ${descDirective})`
  );
  assert.ok(
    !descDirective.includes("[MCP: real]"),
    "ACP bridge should strip redundant [MCP: ...] prefix from compact tool descriptions"
  );
});
