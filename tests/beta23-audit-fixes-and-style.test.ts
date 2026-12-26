import { describe, expect, it } from "vitest";
import {
  DEFAULT_PERSONALIZATION,
  compilePersonalizationPrompt,
} from "@/lib/personalization";
import { resolveLazyMcpToolSchemas } from "@/lib/token-optimizer";
import { evaluateCanonicalTurnOutcome } from "@/lib/chat/turn-outcome/decision";

describe("beta.23 audit fixes & human-like communication style", () => {
  it("personalization defaults include direct, adaptive_stance, and refined table rule (>=3 data rows)", () => {
    expect(DEFAULT_PERSONALIZATION.traits).toContain("direct");
    expect(DEFAULT_PERSONALIZATION.traits).toContain("adaptive_stance");
    expect(DEFAULT_PERSONALIZATION.traits).toContain("no_tables");

    const prompt = compilePersonalizationPrompt(DEFAULT_PERSONALIZATION);
    expect(prompt).toContain("Ada, saya akan audit lebih lanjut.");
    expect(prompt).toContain("neutral and balanced on opinions");
    expect(prompt).toContain("at least 3 rows");
    expect(prompt).not.toContain("HARD RULE — NO MARKDOWN TABLES");
  });

  it("BUG-A: shellFileMutation avoids false no_changes error while keeping read-only edit tasks strict", () => {
    const withShellEdit = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 0,
      shellFileMutation: true,
    });
    expect(withShellEdit.status).toBe("completed_unverified");
    expect(withShellEdit.normal).toBe(true);
    expect(withShellEdit.summary).toContain("shell command");

    const withoutEdit = evaluateCanonicalTurnOutcome({
      taskKind: "edit",
      effectiveAppliedCount: 0,
      shellFileMutation: false,
    });
    expect(withoutEdit.status).toBe("no_changes");
    expect(withoutEdit.normal).toBe(false);
    expect(withoutEdit.summary).toContain("No patch was applied");
  });

  it("BUG-E: resolveLazyMcpToolSchemas supports multi-keyword OR ranking", () => {
    const bindings = [
      {
        functionName: "mcp__mc__get_metrics",
        server: { id: "mc", name: "Minecraft MCP" },
        tool: { name: "get_metrics", description: "Read FPS and frame metrics", inputSchema: {} },
      },
      {
        functionName: "mcp__mc__get_status",
        server: { id: "mc", name: "Minecraft MCP" },
        tool: { name: "get_status", description: "Check connection status and safety", inputSchema: {} },
      },
      {
        functionName: "mcp__mc__ping_block",
        server: { id: "mc", name: "Minecraft MCP" },
        tool: { name: "ping_block", description: "Inspect a block", inputSchema: {} },
      },
    ];

    const res = resolveLazyMcpToolSchemas(bindings, { query: "safety status metrics config" });
    expect(res.ok).toBe(true);
    expect(res.matchedCount).toBe(2);
    // `get_status` hits 2 keywords ("status", "safety") -> ranked first!
    expect(res.tools[0].name).toBe("mcp__mc__get_status");
    expect(res.tools[1].name).toBe("mcp__mc__get_metrics");
  });
});
