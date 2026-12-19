import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readChatSource } from "@/tests/core/helpers/source";
import { root } from "@/tests/core/helpers/source";

test("v0.9.0 Long-Turn Efficiency: high-context ACP budget, underscore MCP micro-compact, FileReadDedupCache & Lazy MCP Catalog", async () => {
  const compactor = (await import(
    "@/lib/context-compactor"
  )) as typeof import("@/lib/context-compactor");
  const effMod = (await import(
    "@/lib/efficiency-engine"
  )) as typeof import("@/lib/efficiency-engine");
  const tokOpt = (await import(
    "@/lib/token-optimizer"
  )) as typeof import("@/lib/token-optimizer");
  const toolDefs = (await import(
    "@/lib/chat/tool-definitions"
  )) as typeof import("@/lib/chat/tool-definitions");

  // 1. Underscore MCP server IDs (e.g. minecraft_mcp, wingo_ui, supabase_mcp) must micro-compact read-only calls while sparing mutating calls
  assert.equal(compactor.isMicroCompactableReadTool("mcp__minecraft_mcp__list_mods"), true);
  assert.equal(compactor.isMicroCompactableReadTool("mcp__minecraft_mcp__inspect_class"), true);
  assert.equal(compactor.isMicroCompactableReadTool("mcp__wingo_ui__get_component"), true);
  assert.equal(compactor.isMicroCompactableReadTool("mcp__minecraft_mcp__execute"), false);
  assert.equal(compactor.isMicroCompactableReadTool("mcp__supabase_mcp__update_row"), false);

  // 2. Disk-verified FileReadDedupCache deduplicates unchanged active reads, misses on edits/micro-compaction
  const dedupCache = new effMod.FileReadDedupCache();
  const sampleJava = "public class AutoFarmScreen {\n".repeat(40);
  const msgsActive = [
    { role: "tool", tool_call_id: "tc_r1", content: sampleJava },
  ];
  const activeIds0 = effMod.collectUncompactedToolCallIds([]);
  const first = dedupCache.checkAndRecord({
    filePath: "C:\\Auto Farm\\AutoFarmScreen.java",
    startLine: 1,
    endLine: 200,
    content: sampleJava,
    step: 1,
    toolCallId: "tc_r1",
    activeFullToolCallIds: activeIds0,
  });
  assert.equal(first.hit, false, "Initial read must not be a cache hit");

  const activeIds1 = effMod.collectUncompactedToolCallIds(msgsActive);
  const dup = dedupCache.checkAndRecord({
    filePath: "C:/Auto Farm/AutoFarmScreen.java",
    startLine: 1,
    endLine: 200,
    content: sampleJava,
    step: 4,
    toolCallId: "tc_r2",
    activeFullToolCallIds: activeIds1,
  });
  assert.equal(dup.hit, true, "Identical unchanged file slice still in active context must hit cache");
  assert.ok(dup.stub?.includes("[read_file cache hit]") && dup.stub?.includes("step 1"));

  // Modified file on disk (even 1 byte) MUST miss cache immediately
  const changed = dedupCache.checkAndRecord({
    filePath: "C:/Auto Farm/AutoFarmScreen.java",
    startLine: 1,
    endLine: 200,
    content: sampleJava + "// edited\n",
    step: 5,
    toolCallId: "tc_r3",
    activeFullToolCallIds: activeIds1,
  });
  assert.equal(changed.hit, false, "Modified file content on disk must bypass dedup cache");

  // Micro-compacted prior read MUST miss cache so model never gets stuck on a pruned message
  const prunedIds = effMod.collectUncompactedToolCallIds([
    { role: "tool", tool_call_id: "tc_r3", content: "[micro-compacted read_file result: 40 lines]" },
  ]);
  const afterPrune = dedupCache.checkAndRecord({
    filePath: "C:/Auto Farm/AutoFarmScreen.java",
    startLine: 1,
    endLine: 200,
    content: sampleJava + "// edited\n",
    step: 6,
    toolCallId: "tc_r4",
    activeFullToolCallIds: prunedIds,
  });
  assert.equal(afterPrune.hit, false, "Pruned/micro-compacted read must miss dedup cache");

  // 3. Lazy MCP Catalog compresses >25 MCP tools dramatically & resolves requested server schemas on demand
  const fakeBindings = Array.from({ length: 40 }, (_, i) => ({
    functionName: i < 20 ? `mcp__real__tool_${i}` : `mcp__tabler__icon_${i}`,
    server: i < 20 ? { id: "real", name: "real" } : { id: "tabler", name: "Tabler Icons" },
    tool: {
      name: i < 20 ? `tool_${i}` : `icon_${i}`,
      description: `Detailed description for MCP tool #${i} with rich parameter documentation.`,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query string for the MCP tool" },
          limit: { type: "number", description: "Maximum results to return" },
        },
      },
    },
  }));
  const lazyDir = tokOpt.buildLazyMcpDirectoryPrompt(fakeBindings);
  const fullSchemasSize = JSON.stringify(fakeBindings.map((b) => b.tool)).length;
  assert.ok(lazyDir.includes('<mcp_servers mode="lazy"'), "Lazy directory must emit <mcp_servers mode='lazy'>");
  assert.ok(lazyDir.includes("mcp__tabler__icon_20"), "Lazy directory must list tool names cleanly");
  assert.ok(lazyDir.length < fullSchemasSize * 0.45, `Lazy directory (${lazyDir.length}) must be <45% of full schemas (${fullSchemasSize})`);

  const resolvedTabler = tokOpt.resolveLazyMcpToolSchemas(fakeBindings, { server: "tabler" });
  assert.equal(resolvedTabler.ok, true);
  assert.equal(resolvedTabler.tools.length, 20);
  assert.ok(resolvedTabler.tools.every((t) => t.server === "tabler"));

  const toolsWithLazy = toolDefs.buildAgentTools(true, "C:\\demo", true, [], "auto", true, true);
  assert.ok(
    toolsWithLazy.some((t) => t.type === "function" && t.function.name === "load_mcp_tools"),
    "buildAgentTools(..., hasLazyMcp=true) must expose load_mcp_tools"
  );

  // 4. Runtime route.ts uses 420K ACP budget, keepRecentMessages=14, and Lazy MCP Catalog
  const routeSrc = readChatSource("turn-orchestrator.ts", "step-compaction.ts", "step-completion.ts", "turn-prompt-blocks.ts");
  assert.ok(routeSrc.includes("? 420_000"), "High-context ACP budget must be raised to 420_000 chars");
  assert.ok(routeSrc.includes("keepRecentMessages: 14"), "Micro-compact must preserve last 14 messages to prevent amnesia");
  assert.ok(routeSrc.includes("buildLazyMcpDirectoryPrompt("), "chat/route.ts must wire Lazy MCP Directory for >25 MCP tools");

  // 5. v0.9.1 bugfix: conversation actions must accept optimistic `local_*` message IDs without 400 Invalid action payload
  const actionsSrc = fs.readFileSync(
    path.resolve(root, "app/api/conversations/[id]/actions/route.ts"),
    "utf8"
  );
  assert.ok(!actionsSrc.includes("messageId: z.string().uuid()"), "actions/route.ts must not reject optimistic local_* messageId with strict uuid()");
  assert.ok(!actionsSrc.includes("upToMessageId: z.string().uuid()"), "actions/route.ts must not reject optimistic local_* upToMessageId with strict uuid()");
  assert.ok(actionsSrc.includes("resolveMessageIndex("), "actions/route.ts must gracefully resolve optimistic message IDs");

  // 6. v0.9.2 fixes: lazy MCP underscore/hyphen matching, no-tool guard scoped to desktop, pinned reasoning timeout & anti-over-engineering prompt
  const hyphenBindings = [
    {
      functionName: "mcp__minecraft_mcp__list_mods",
      server: { id: "minecraft-mcp", name: "Minecraft Universal MCP" },
      tool: { name: "list_mods", description: "List loaded Fabric mods", inputSchema: { type: "object", properties: {} } },
    },
  ];
  const resolvedMc = tokOpt.resolveLazyMcpToolSchemas(hyphenBindings, { server: "minecraft_mcp" });
  assert.equal(resolvedMc.ok, true, "load_mcp_tools(server='minecraft_mcp') must match server.id 'minecraft-mcp'");
  assert.equal(resolvedMc.tools.length, 1);

  const turnStateMod = (await import(
    "@/lib/chat/turn-state"
  )) as typeof import("@/lib/chat/turn-state");
  const nonDesktopDiscussion = turnStateMod.evaluateNoToolHallucinationGuard({
    callsCount: 0,
    hadActionToolCall: false,
    alreadyTriggered: false,
    isPlanMode: false,
    isDesktopControlTurn: false,
    userMessage: "menurut mu, kok kita dari tadi banyak bug ya?",
    stepText: "PacketGuard memblokir 17.192 paket vs hanya 931 paket terkirim ke server.",
  });
  assert.equal(nonDesktopDiscussion.trigger, false, "Discussion mentioning 'terkirim' outside desktop mode must NOT false-trigger hallucination guard");

  const iqMod = (await import(
    "@/lib/harness-iq"
  )) as typeof import("@/lib/harness-iq");
  const corePrompt = iqMod.buildHighIqLocalSystemPrompt({
    localCwd: "C:\\demo",
    controlDeviceAuthorized: true,
    hasEnabledSkills: true,
    autoSubagentsEnabled: true,
  });
  assert.ok(
    corePrompt.includes("SCALED BOUNDED LOOP") &&
    corePrompt.includes("find_callers") &&
    corePrompt.includes("light scope plan") &&
    corePrompt.includes("zero NEW build/type/lint/test failures") &&
    corePrompt.includes("escalate to Full Loop") &&
    corePrompt.includes("Report verified vs unverified"),
    "Core prompt must encode the calibrated Scaled Bounded Loop with conditional find_callers, lazy baseline verify, light scope plan, fast-track escalation, and verified-vs-unverified reporting"
  );
  assert.ok(corePrompt.length < 2900, `Core prompt exceeded IQ-01 budget: ${corePrompt.length}`);
  assert.ok(routeSrc.includes("isCandidateReasoning ? 150_000"), "Pinned reasoning models must receive 150s first-token timeout");

  // 7. v0.9.3 deterministic VerifyRetryBudgetTracker: counts failed verify cycles (2/hypothesis, 6/task), resets on pass
  const sweDiag = (await import(
    "@/lib/swe-diagnostics"
  )) as typeof import("@/lib/swe-diagnostics");
  const retryTracker = new sweDiag.VerifyRetryBudgetTracker(2, 6);
  const r1 = retryTracker.recordFailure("AutoFarmScreen.java:42: error: cannot find symbol foo", "gradlew build");
  assert.equal(r1.attempt, 1);
  assert.equal(r1.status, "retry");
  assert.ok(r1.directive.includes('attempt="1/6"'));

  // Same normalized error signature at a different line number -> must trigger pivot_hypothesis at 2/2
  const r2 = retryTracker.recordFailure("AutoFarmScreen.java:89: error: cannot find symbol foo", "gradlew build");
  assert.equal(r2.attempt, 2);
  assert.equal(r2.hypothesisAttempts, 2);
  assert.equal(r2.status, "pivot_hypothesis");
  assert.ok(r2.directive.includes('attempt="2/6"') && r2.directive.includes('status="pivot"'));

  // Passing verify resets counter cleanly back to 0/6 (6 successful builds never hit retry cap)
  retryTracker.recordPass();
  assert.equal(retryTracker.getAttemptCount(), 0);

  // 6 distinct failures -> must trigger hard_stop at 6/6
  for (let i = 1;i <= 5;i++) {
    const rx = retryTracker.recordFailure(`File${i}.ts:${i}: error unique_${i}`, "npm test");
    assert.equal(rx.status, "retry");
  }
  const r6 = retryTracker.recordFailure("File6.ts:6: error unique_6", "npm test");
  assert.equal(r6.attempt, 6);
  assert.equal(r6.status, "hard_stop");
  assert.ok(r6.directive.includes('attempt="6/6"') && r6.directive.includes("STOP retrying immediately"));
  assert.ok(routeSrc.includes("new VerifyRetryBudgetTracker(2, 6)"), "chat/route.ts must enforce VerifyRetryBudgetTracker(2, 6)");
});
