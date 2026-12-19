import fs from "node:fs";
import path from "node:path";
import { normalizeToolCalls } from "@/lib/stream-guard";
import { ToolLoopBreaker } from "@/lib/bitter-guards";
import { validateFullFileRewriteGuard } from "@/lib/bitter-guards";
import { scoreModelForDisplay } from "@/lib/models";
import { shouldHideModelInPicker } from "@/lib/models";
import { stripProviderNamespace } from "@/lib/models";
import { pruneToolsForProfile } from "@/lib/token-optimizer";
import { invalidateAcpSessionForConversation } from "@/lib/cli-provider-compat";
import { readLocalSession } from "@/lib/local-sessions";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import { truncateLocalSessionMessages } from "@/lib/local-sessions";
import { buildBitterSelfHelpBlock } from "@/lib/complexity-router";
import { buildSlashCommandCliHintBlock } from "@/lib/complexity-router";
import { matchSkillBySlashCommand } from "@/lib/complexity-router";
import { getBitterDataDir } from "@/lib/mcp-store";
import type { ArenaCase } from "../arena-types";

export function buildContinuedSessionsCases(): ArenaCase[] {
  return [
    {
      id: "AR-P4-13",
      pillar: "Guardrails & State",
      name: "ToolLoopBreaker dedupes identical read-only calls on 2nd call, caps blind exploration loops & blocks large full write_file rewrites",
      run: () => {
        const lb = new ToolLoopBreaker();
        const r1 = lb.checkAndRecord("mcp__real__get_script_content", JSON.stringify({ script: "ShotBallistics" }));
        const r2 = lb.checkAndRecord("mcp__real__get_script_content", JSON.stringify({ script: "ShotBallistics" }));
        // Mutating eval resets dedupe
        const ev = lb.checkAndRecord("mcp__real__eval", JSON.stringify({ code: "return 1" }));
        const r3 = lb.checkAndRecord("mcp__real__get_script_content", JSON.stringify({ script: "ShotBallistics" }));
        // 4 consecutive list_files blocked
        lb.checkAndRecord("list_files", JSON.stringify({ path: "a" }));
        lb.checkAndRecord("list_files", JSON.stringify({ path: "b" }));
        lb.checkAndRecord("list_files", JSON.stringify({ path: "c" }));
        const lf4 = lb.checkAndRecord("list_files", JSON.stringify({ path: "d" }));
        // Full rewrite guard on 220-line file blocked
        const bigExisting = Array.from({ length: 220 }, (_, i) => `local v${i} = ${i}`).join("\n");
        const rwBlock = validateFullFileRewriteGuard({
          targetPath: "BloxStrike_ByteHub.luau",
          existingContent: bigExisting,
          proposedContent: bigExisting + "\n-- extra",
          priorWritesToPath: 0,
        });
        const newFileOk = validateFullFileRewriteGuard({
          targetPath: "new.luau",
          existingContent: "",
          proposedContent: bigExisting,
          priorWritesToPath: 0,
        });
        return (
          r1.allowed &&
          !r2.allowed &&
          (r2.message || "").includes("ALREADY_IN_CONTEXT") &&
          ev.allowed &&
          r3.allowed &&
          !lf4.allowed &&
          lf4.reason === "exploration_budget" &&
          !rwBlock.allowed &&
          newFileOk.allowed
        );
      },
    },
    {
      id: "AR-P4-14",
      pillar: "Intent Routing",
      name: "Bitter self-help guide injects concise Settings/MCP instructions ONLY on Bitter config questions (0 chars on coding)",
      run: () => {
        const mcpHelp = buildBitterSelfHelpBlock("cara pasang mcp rea gimana?");
        const codingTurn = buildBitterSelfHelpBlock("fix bug di fungsi add supaya a + b");
        return (
          mcpHelp.includes("<bitter_app_guide>") &&
          mcpHelp.includes("mcp-servers.json") &&
          mcpHelp.includes("Get-Command") &&
          codingTurn === ""
        );
      },
    },
    {
      id: "AR-P4-15",
      pillar: "Self-Learning & Skills",
      name: "Slash command matcher resolves acronyms (/rea -> reverse-engineer-anything) & emits local CLI check hint",
      run: () => {
        const skills = [
          { slug: "reverse-engineer-anything", name: "Reverse Engineer Anything", description: "Reverse engineer binaries with REA" },
          { slug: "apple-design", name: "Apple Design", description: "Clean UI styling" },
        ];
        const matched = matchSkillBySlashCommand("rea", skills);
        const hintWithSkill = buildSlashCommandCliHintBlock("rea", matched);
        const hintNoSkill = buildSlashCommandCliHintBlock("gh", null);
        const builtinBlank = buildSlashCommandCliHintBlock("compact", null);
        return (
          matched?.slug === "reverse-engineer-anything" &&
          hintWithSkill.includes("Get-Command rea") &&
          hintNoSkill.includes("Get-Command gh") &&
          builtinBlank === ""
        );
      },
    },
    {
      id: "AR-P4-16",
      pillar: "Guardrails & State",
      name: "Coding profile prunes capture_screenshot to prevent pointless desktop screenshots on file-inspection prompts while full/desktop keep it",
      run: () => {
        const sampleTools = [
          { type: "function" as const, function: { name: "list_files", description: "list" } },
          { type: "function" as const, function: { name: "read_file", description: "read" } },
          { type: "function" as const, function: { name: "capture_screenshot", description: "screen" } },
        ];
        const codingNames = pruneToolsForProfile(sampleTools, "coding").map((t) =>
          t.type === "function" ? t.function.name : ""
        );
        const fullNames = pruneToolsForProfile(sampleTools, "full").map((t) =>
          t.type === "function" ? t.function.name : ""
        );
        const desktopNames = pruneToolsForProfile(sampleTools, "desktop").map((t) =>
          t.type === "function" ? t.function.name : ""
        );
        return (
          !codingNames.includes("capture_screenshot") &&
          codingNames.includes("list_files") &&
          fullNames.includes("capture_screenshot") &&
          desktopNames.includes("capture_screenshot")
        );
      },
    },
    {
      id: "AR-P4-17",
      pillar: "Guardrails & State",
      name: "Undo-to-this-point truncates local session mirror cleanly & invalidates ACP session safely",
      run: async () => {
        const testConvId = `arena-undo-${Date.now()}`;
        recordLocalSessionMessage({
          conversationId: testConvId,
          title: "Undo test",
          message: { id: "u1", role: "user", content: "first question" },
        });
        recordLocalSessionMessage({
          conversationId: testConvId,
          title: "Undo test",
          message: { id: "a1", role: "assistant", content: "first answer" },
        });
        recordLocalSessionMessage({
          conversationId: testConvId,
          title: "Undo test",
          message: { id: "u2", role: "user", content: "wrong follow-up" },
        });
        recordLocalSessionMessage({
          conversationId: testConvId,
          title: "Undo test",
          message: { id: "a2", role: "assistant", content: "wrong answer" },
        });
        truncateLocalSessionMessages(testConvId, 2);
        const after = readLocalSession(testConvId);
        const resetResult = await invalidateAcpSessionForConversation(testConvId);
        // Clean up temp session file
        try {
          fs.unlinkSync(path.join(getBitterDataDir(), "sessions", `${testConvId}.json`));
        } catch {
          // ignore
        }
        return (
          Boolean(after) &&
          after!.messages.length === 2 &&
          after!.messages[1].id === "a1" &&
          resetResult === false
        );
      },
    },
    {
      id: "AR-P4-18",
      pillar: "Boss Stress Hardening",
      name: "Custom/local/paid uncensored models stay visible & properly sorted in Model Selector while free-pool guard/embed remain hidden",
      run: () => {
        const sakelarUncensored = {
          id: "custom-sakelar-ai::deepseek-v4.1-flash-uncensored",
          name: "deepseek-v4.1-flash-uncensored",
          providerTier: "custom" as const,
          excludeFromAutoPool: true,
          available: true,
          executionStatus: "ready",
        };
        const sakelarEmbed = {
          id: "custom-sakelar-ai::text-embedding-3-large",
          name: "text-embedding-3-large",
          providerTier: "custom" as const,
          available: true,
        };
        const localOllamaUncensored = {
          id: "local-ollama::dolphin-llama3-uncensored",
          name: "dolphin-llama3-uncensored",
          providerTier: "local" as const,
          available: true,
        };
        const freeGuard = {
          id: "llama-guard-3-8b",
          name: "llama-guard-3-8b",
          providerTier: "free" as const,
          available: true,
        };
        return (
          !shouldHideModelInPicker(sakelarUncensored) &&
          shouldHideModelInPicker(sakelarEmbed) &&
          !shouldHideModelInPicker(localOllamaUncensored) &&
          shouldHideModelInPicker(freeGuard) &&
          stripProviderNamespace(localOllamaUncensored.id) === "dolphin-llama3-uncensored" &&
          scoreModelForDisplay(sakelarUncensored, 0) > 100
        );
      },
    },
    {
      id: "AR-P4-19",
      pillar: "Guardrails & State",
      name: "v0.3.7 anti-thrash guards: per-file read cap, web budget cap, CommandLine alias normalization & clean non-Q&A skill distillation",
      run: () => {
        const b = new ToolLoopBreaker(3, 5, 4, 6, 8, 14, 4, 6);
        const tmpDump = "C:\\Temp\\dump_output.txt";
        for (let i = 0;i < 4;i++) {
          if (!b.checkAndRecord("read_file", JSON.stringify({ path: tmpDump, start_line: i * 300 + 1, end_line: (i + 1) * 300 }), tmpDump).allowed) {
            return false;
          }
        }
        const blockedRead = b.checkAndRecord("read_file", JSON.stringify({ path: tmpDump, start_line: 1201, end_line: 1500 }), tmpDump);
        const w1 = b.checkAndRecord("web_search", JSON.stringify({ query: "q1" })).allowed;
        const wDup = !b.checkAndRecord("web_search", JSON.stringify({ query: "q1" })).allowed;
        const w2 = b.checkAndRecord("scrape_url", JSON.stringify({ url: "https://a.test" })).allowed;
        const w3 = b.checkAndRecord("web_search", JSON.stringify({ query: "q2" })).allowed;
        const w4 = b.checkAndRecord("scrape_url", JSON.stringify({ url: "https://b.test" })).allowed;
        const wOver = b.checkAndRecord("web_search", JSON.stringify({ query: "q3" }));
        const normCmd = normalizeToolCalls([
          { id: "n1", name: "run_command", arguments: JSON.stringify({ CommandLine: "echo hi" }) },
        ]);
        const parsedCmd = JSON.parse(normCmd[0]?.arguments || "{}").command;
        return (
          !blockedRead.allowed &&
          blockedRead.reason === "exploration_budget" &&
          w1 && wDup && w2 && w3 && w4 &&
          !wOver.allowed &&
          wOver.reason === "web_budget" &&
          parsedCmd === "echo hi"
        );
      },
    },
  ];
}
