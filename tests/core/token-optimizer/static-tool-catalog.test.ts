import { test } from "vitest";
import assert from "node:assert/strict";
import { readChatSource } from "@/tests/core/helpers/source";

test("v0.7.0 Unified Tool Catalog & Language-Agnostic Architecture: static prefix cache, zero regex tool-hiding, ACP nested schema & XML HTML JSON", async () => {
  const intentRouter = (await import(
    "@/lib/chat/intent-router"
  )) as typeof import("@/lib/chat/intent-router");
  const cliCompat = (await import(
    "@/lib/cli-provider-compat"
  )) as typeof import("@/lib/cli-provider-compat");
  const streamGuard = (await import(
    "@/lib/stream-guard"
  )) as typeof import("@/lib/stream-guard");
  const toolDefs = (await import(
    "@/lib/chat/tool-definitions"
  )) as typeof import("@/lib/chat/tool-definitions");
  const tokOpt = (await import(
    "@/lib/token-optimizer"
  )) as typeof import("@/lib/token-optimizer");

  // 1. Unified Static Tool Catalog must keep ALL core + MCP tools deterministically sorted (byte-identical prefix cache)
  const fullTools = toolDefs.buildAgentTools(true, "C:\\demo", true, [], "auto", true);
  const reversedTools = [...fullTools].reverse();
  const unifiedA = tokOpt.buildUnifiedStaticToolCatalog(fullTools);
  const unifiedB = tokOpt.buildUnifiedStaticToolCatalog(reversedTools);
  assert.equal(
    JSON.stringify(unifiedA),
    JSON.stringify(unifiedB),
    "Unified Static Tool Catalog must be deterministically ordered byte-for-byte for prefix KV-cache hits"
  );
  const unifiedNames = new Set(
    unifiedA.map((t) => (t.type === "function" ? t.function.name : ""))
  );
  for (const essential of ["present_ui_references", "read_file", "edit_file", "write_file", "run_command", "web_search", "control_app", "ask_user"]) {
    assert.ok(unifiedNames.has(essential), `Unified catalog must always expose '${essential}' without regex hiding`);
  }

  // 2. Runtime chat route must use Unified Static Tool Catalog & Single Brain (never regex-prune tools or swap out core prompt)
  const routeSrc = readChatSource("turn-tool-catalog.ts", "system-prompt-builder.ts", "turn-lookup.ts");
  assert.ok(routeSrc.includes("buildUnifiedStaticToolCatalog("), "chat/route.ts must build tools via buildUnifiedStaticToolCatalog");
  assert.ok(!routeSrc.includes("pruneToolsForProfile("), "chat/route.ts must NOT hide tools via regex pruneToolsForProfile");
  assert.ok(!routeSrc.includes("filterRelevantMcpBindings("), "chat/route.ts must NOT hide enabled MCP servers via language regexes");
  assert.ok(
    !routeSrc.includes("You are Bitter AI running in Windows Desktop & Computer Use mode"),
    "chat/route.ts must NOT replace buildHighIqLocalSystemPrompt with a blind desktop-only prompt"
  );

  // 3. Exact Minecraft Auto Farm planning thread (with 'klik' + 'Micro-Pause') must NEVER hijack UI reference turns to desktop mode
  const mcPlanMsg =
    "1. Setelah klik Skyblock 3.0 di menu Compass, karaktermu langsung kembali ke ladang Nether Wart\n" +
    "2. Otomatis pilih Hoe + nyalakan ulang Meteor Auto Farm + lanjut farming\n" +
    "3. Default pacing gerak anti-kick (tetap bisa diubah kapan saja lewat GUI Config)? -> Sprint + Micro-Pause";
  const guiRefTurn = intentRouter.classifyChatTurnIntent({
    message: "berikan saya beberapa referensi GUI minecaft untuk mod saya ini.",
    historyRows: [
      { role: "user", content: "berikan saya beberapa referensi GUI minecaft untuk mod saya ini." },
      { role: "assistant", content: "Baik, rencananya jelas." },
      { role: "user", content: mcPlanMsg },
    ],
    canUseLocalFs: true,
    isPlanMode: false,
    hasImageAttachments: false,
    hasAnyAttachments: false,
  });
  assert.equal(guiRefTurn.isDesktopControlTurn, false, "GUI reference prompt after mod planning must NOT hijack to desktop mode");
  assert.notEqual(guiRefTurn.turnMode, "desktop");

  const followUpRefTurn = intentRouter.classifyChatTurnIntent({
    message: "oke kasi saya 5 referensi",
    historyRows: [
      { role: "user", content: "oke kasi saya 5 referensi" },
      { role: "assistant", content: "Berikut 4 referensi gaya GUI Minecraft..." },
      { role: "user", content: "berikan saya beberapa referensi GUI minecaft untuk mod saya ini." },
      { role: "assistant", content: "Baik." },
      { role: "user", content: mcPlanMsg },
    ],
    canUseLocalFs: true,
    isPlanMode: false,
    hasImageAttachments: false,
    hasAnyAttachments: false,
  });
  assert.equal(followUpRefTurn.isDesktopControlTurn, false, "Short 'oke kasi saya 5 referensi' follow-up must NOT hijack to desktop mode");
  assert.notEqual(followUpRefTurn.turnMode, "desktop");

  // 4. ACP tool bridge must serialize nested item keys of `present_ui_references` so CLI models know options=[{title, subtitle, badge, html}]
  const bridge = cliCompat.buildToolBridgeDirective(unifiedA);
  assert.ok(
    bridge.includes("present_ui_references(title, summary, options: [{title, subtitle, badge, html}])"),
    `ACP tool bridge must include nested options schema for present_ui_references, got: ${bridge.slice(0, 600)}`
  );

  // 5. ACP session reuse signature must distinguish desktop-only from coding+UI
  const desktopOnlySig = cliCompat.computeStableMcpToolSig([
    { type: "function", function: { name: "control_app", description: "", parameters: {} } },
    { type: "function", function: { name: "run_command", description: "", parameters: {} } },
  ]);
  const codingWithUiSig = cliCompat.computeStableMcpToolSig([
    { type: "function", function: { name: "write_file", description: "", parameters: {} } },
    { type: "function", function: { name: "run_command", description: "", parameters: {} } },
    { type: "function", function: { name: "present_ui_references", description: "", parameters: {} } },
  ]);
  assert.notEqual(desktopOnlySig, codingWithUiSig, "Switching from desktop-only tools to coding+UI tools must open a fresh ACP session");

  // 6. XML fallback parser must preserve HTML entities (&quot;, &amp;) and raw newlines inside `<parameter=options>` JSON
  const rawXml = `<tool_call><function=present_ui_references><parameter=title>Minecraft Auto Farm GUI</parameter><parameter=options>[
{"title":"Dark ClickGUI","subtitle":"Meteor style","html":"<div class=\\"card\\">A &amp; B &quot;Live&quot;
<span>OK</span></div>"}
]</parameter></function></tool_call>`;
  const parsedCalls = streamGuard.extractFallbackToolCalls(rawXml);
  assert.equal(parsedCalls.length, 1);
  assert.equal(parsedCalls[0].name, "present_ui_references");
  const parsedArgs = JSON.parse(parsedCalls[0].arguments) as { title?: string; options?: unknown };
  assert.equal(parsedArgs.title, "Minecraft Auto Farm GUI");
  assert.ok(Array.isArray(parsedArgs.options), "options must parse into a valid array even with HTML entities and raw newlines");
  const firstOpt = (parsedArgs.options as Array<{ title?: string; html?: string }>)[0];
  assert.equal(firstOpt.title, "Dark ClickGUI");
  assert.ok(firstOpt.html?.includes("&quot;Live&quot;"), "HTML entities inside options JSON must stay intact");
});
