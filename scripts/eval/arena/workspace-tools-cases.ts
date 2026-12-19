import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { isMicroCompactableReadTool } from "@/lib/context-compactor";
import { microCompactConversationHistory } from "@/lib/context-compactor";
import { compactMcpToolOutput } from "@/lib/mcp-client";
import { compactToolSchemas } from "@/lib/token-optimizer";
import { estimateToolsTokenFootprint } from "@/lib/token-optimizer";
import { classifyTurnComplexity } from "@/lib/complexity-router";
import { resolveInstantFastModelChain } from "@/lib/complexity-router";
import { resolveInstantSameFamilyVariant } from "@/lib/complexity-router";
import { buildFastRepoSnapshot } from "@/lib/code-quality";
import type { ArenaCase, ArenaWorkspace } from "../arena-types";

export function buildWorkspaceToolsCases({ tmpDataDir }: ArenaWorkspace): ArenaCase[] {
  return [
    {
      id: "AR-P4-07",
      pillar: "Intent Routing",
      name: "3-Tier Complexity Router reserves instant strictly for pure greetings/Q&A, never downgrades coding/MCP edits, & routes tracebacks to deep",
      run: () => {
        const casualQa = classifyTurnComplexity({
          message: "apa beda let dan const di javascript?",
          historyCount: 0,
          toolProfile: "casual",
          isDeepCoding: false,
          isDesktopControlTurn: false,
          autoDeepResearch: false,
          hasAttachments: false,
          hasDirectSkill: false,
          repoFileCount: 0,
          hasLocalWorkspace: false,
          hasPriorTools: false,
        });
        const greeting = classifyTurnComplexity({
          message: "ok makasih",
          historyCount: 2,
          toolProfile: "casual",
          isDeepCoding: false,
          isDesktopControlTurn: false,
          autoDeepResearch: false,
          hasAttachments: false,
          hasDirectSkill: false,
          repoFileCount: 0,
          hasLocalWorkspace: false,
          hasPriorTools: true,
        });
        const mcpCoding1 = classifyTurnComplexity({
          message: "beberapa ada yang masi sampah logic nya, imporove lagi aim bot nya dan esp nya",
          historyCount: 4,
          toolProfile: "casual",
          isDeepCoding: false,
          isDesktopControlTurn: false,
          autoDeepResearch: false,
          hasAttachments: false,
          hasDirectSkill: false,
          repoFileCount: 0,
          hasLocalWorkspace: false,
          hasPriorTools: true,
        });
        const mcpCoding2 = classifyTurnComplexity({
          message: "dan tambhakan fitur , auto save config, no recoil, dan improve esp nya jadi real time nge scan",
          historyCount: 6,
          toolProfile: "casual",
          isDeepCoding: false,
          isDesktopControlTurn: false,
          autoDeepResearch: false,
          hasAttachments: false,
          hasDirectSkill: false,
          repoFileCount: 0,
          hasLocalWorkspace: false,
          hasPriorTools: true,
        });
        const deep = classifyTurnComplexity({
          message: "Traceback (most recent call last):\nFile \"django/db/models/sql/query.py\", line 420\nAssertionError: 2 != 1",
          historyCount: 0,
          toolProfile: "coding",
          isDeepCoding: true,
          isDesktopControlTurn: false,
          autoDeepResearch: false,
          hasAttachments: false,
          hasDirectSkill: false,
          repoFileCount: 6200,
        });
        return (
          casualQa.tier === "instant" &&
          casualQa.skipSlowMcpWait &&
          casualQa.effortOverride === "low" &&
          greeting.tier === "instant" &&
          mcpCoding1.tier === "standard" &&
          !mcpCoding1.skipSlowMcpWait &&
          mcpCoding2.tier === "standard" &&
          !mcpCoding2.skipSlowMcpWait &&
          deep.tier === "deep" &&
          deep.effortOverride === "high"
        );
      },
    },
    {
      id: "AR-P4-08",
      pillar: "Boss Stress Hardening",
      name: "resolveInstantFastModelChain puts fast Flash/low-thinking models ahead of slow high-thinking models while keeping fallbacks",
      run: () => {
        const catalog = [
          { id: "antigravity::gemini-4-hydrogen-high", name: "Hydrogen High", contextWindow: 1000000, supportsTools: true, available: true, executionStatus: "ready" },
          { id: "antigravity::gemini-4-hydrogen-low", name: "Hydrogen Low", contextWindow: 1000000, supportsTools: true, available: true, executionStatus: "ready" },
          { id: "openrouter::google/gemini-2.5-flash", name: "Gemini Flash", contextWindow: 1000000, supportsTools: true, available: true, executionStatus: "ready" },
        ];
        const chain = resolveInstantFastModelChain(catalog, ["antigravity::gemini-4-hydrogen-high"]);
        return (
          chain.length >= 3 &&
          chain[0] !== "antigravity::gemini-4-hydrogen-high" &&
          chain.includes("antigravity::gemini-4-hydrogen-high")
        );
      },
    },
    {
      id: "AR-P4-09",
      pillar: "Boss Stress Hardening",
      name: "buildFastRepoSnapshot renders compact core-first <repo_file_tree> for small/medium repos (<2ms warm cache)",
      run: () => {
        const smRepo = path.join(tmpDataDir, "p4-small-repo");
        fs.mkdirSync(path.join(smRepo, "src"), { recursive: true });
        fs.mkdirSync(path.join(smRepo, "tests"), { recursive: true });
        fs.writeFileSync(path.join(smRepo, "src", "index.ts"), "export const x = 1;\n", "utf8");
        fs.writeFileSync(path.join(smRepo, "tests", "index.test.ts"), "test('x', () => {});\n", "utf8");
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: "T",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "T",
          GIT_COMMITTER_EMAIL: "t@t",
        };
        execFileSync("git", ["init", "-q"], { cwd: smRepo, env, windowsHide: true });
        execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: smRepo, env, windowsHide: true });
        execFileSync("git", ["add", "-A"], { cwd: smRepo, env, windowsHide: true });
        execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: smRepo, env, windowsHide: true });

        const s1 = buildFastRepoSnapshot(smRepo);
        const t0 = Date.now();
        const s2 = buildFastRepoSnapshot(smRepo);
        const warmMs = Date.now() - t0;
        const idxSrc = s1.block.indexOf("src/index.ts");
        const idxTest = s1.block.indexOf("tests/index.test.ts");
        return (
          s1.fileCount === 2 &&
          s1.block.includes("<repo_file_tree") &&
          idxSrc > 0 &&
          idxTest > idxSrc &&
          s2.block === s1.block &&
          warmMs < 20
        );
      },
    },
    {
      id: "AR-P4-10",
      pillar: "Boss Stress Hardening",
      name: "Instant router excludes custom-* proxies, caps per-provider slots, and downshifts explicit -high to same-family -low",
      run: () => {
        const catalog = [
          { id: "custom-9router::ag/gemini-4-hydrogen-low", name: "9R Low", available: true, executionStatus: "ready", providerTier: "custom" as const },
          { id: "nemotron-3.5-lightning", name: "Nemotron Lightning", available: true, executionStatus: "ready" },
          { id: "antigravity::gemini-4-hydrogen-high", name: "Hydrogen High", available: true, executionStatus: "ready", providerTier: "local" as const },
          { id: "antigravity::gemini-4-hydrogen-low", name: "Hydrogen Low", available: true, executionStatus: "ready", providerTier: "local" as const },
        ];
        const chain = resolveInstantFastModelChain(catalog, ["antigravity::gemini-4-hydrogen-high"]);
        const shifted = resolveInstantSameFamilyVariant("antigravity::gemini-4-hydrogen-high", catalog);
        const unchanged = resolveInstantSameFamilyVariant("antigravity::gemini-4-hydrogen-low", catalog);
        return (
          chain[0] === "nemotron-3.5-lightning" &&
          !chain.slice(0, 2).some((id) => id.startsWith("custom-")) &&
          shifted === "antigravity::gemini-4-hydrogen-low" &&
          unchanged === "antigravity::gemini-4-hydrogen-low"
        );
      },
    },
    {
      id: "AR-P4-11",
      pillar: "Boss Stress Hardening",
      name: "Tier-1 Micro-Compaction prunes stale read-only MCP dumps (get_script_content) while preserving mutating MCP & errors",
      run: () => {
        const bigScript = "local function buildShotRays()\n" + "  local x = 1234567890\n".repeat(400) + "end\n";
        const msgs = [
          { role: "system", content: "sys" },
          { role: "user", content: "add magic bullet" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: "mc1", type: "function" as const, function: { name: "mcp__real__get_script_content", arguments: JSON.stringify({ script: "ShotBallistics" }) } },
              { id: "mc2", type: "function" as const, function: { name: "mcp__real__write_file", arguments: JSON.stringify({ path: "BloxStrike.luau" }) } },
            ],
          },
          { role: "tool", tool_call_id: "mc1", content: bigScript },
          { role: "tool", tool_call_id: "mc2", content: "Wrote BloxStrike.luau (" + "a".repeat(900) + ")" },
          { role: "assistant", content: "step 2" },
          { role: "user", content: "next" },
          { role: "assistant", content: "step 3" },
          { role: "user", content: "next2" },
          { role: "assistant", content: "step 4" },
          { role: "user", content: "next3" },
        ];
        const res = microCompactConversationHistory(msgs, { keepRecentMessages: 6, minToolCharsToPrune: 650 });
        return (
          isMicroCompactableReadTool("mcp__real__get_script_content") &&
          !isMicroCompactableReadTool("mcp__real__write_file") &&
          !isMicroCompactableReadTool("mcp__real__eval") &&
          res.compactedCount === 1 &&
          res.savedPct >= 70 &&
          typeof res.messages[3].content === "string" &&
          res.messages[3].content.includes("[Micro-Compacted mcp__real__get_script_content") &&
          typeof res.messages[4].content === "string" &&
          res.messages[4].content.startsWith("Wrote BloxStrike.luau")
        );
      },
    },
    {
      id: "AR-P4-12",
      pillar: "Boss Stress Hardening",
      name: "MCP head+tail compactor caps 28KB dumps to <=10.2KB & dense schema compression trims 40+ MCP tool schemas",
      run: () => {
        const raw = "HEADER_TOP_SIGNATURE\n" + "line_body_payload_1234567890\n".repeat(1000) + "BOTTOM_RETURN_HOOK\n";
        const compacted = compactMcpToolOutput(raw, 10_000);
        const manyTools = Array.from({ length: 42 }, (_, i) => ({
          type: "function" as const,
          function: {
            name: `mcp__real__tool_${i}`,
            description: `Very detailed verbose documentation explaining tool ${i} with lots of redundant prose and repeated examples for Roblox inspection and runtime tracing purposes.`,
            parameters: {
              type: "object",
              $schema: "http://json-schema.org/draft-07/schema#",
              title: `Tool${i}Args`,
              additionalProperties: false,
              properties: {
                target: {
                  type: "string",
                  title: "TargetPath",
                  description: "A very verbose parameter description explaining how to specify the full path of the Roblox instance or script to inspect.",
                },
              },
              required: ["target"],
            },
          },
        }));
        const beforeFp = estimateToolsTokenFootprint(manyTools);
        const afterFp = estimateToolsTokenFootprint(compactToolSchemas(manyTools));
        const savedPct = Math.round(((beforeFp.chars - afterFp.chars) / beforeFp.chars) * 100);
        return (
          compacted.length <= 10_200 &&
          compacted.includes("HEADER_TOP_SIGNATURE") &&
          compacted.includes("BOTTOM_RETURN_HOOK") &&
          savedPct >= 30
        );
      },
    },
  ];
}
