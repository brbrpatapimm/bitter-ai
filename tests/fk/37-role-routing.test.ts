import { describe, expect, it, vi } from "vitest";
import type { AvailableModel } from "@/lib/models";
import { createModelRequestBuilder } from "@/lib/chat/model-request-builder";
import { computeModelMessageBudget, estimateMessagesTokens } from "@/lib/chat/request-budget";
import {
  buildStuckPlannerHandoff,
  reserveParentTeamBudget,
  resolveWorkflowModelChains,
} from "@/lib/workflow/runners/model-routing";

vi.mock("@/lib/llm", () => ({
  getClientForModel: (id: string) => ({ upstreamModel: id }),
  isModelOnCooldown: () => false,
}));

const fixtureCatalog: AvailableModel[] = [
  {
    id: "antigravity::gemini-4-neon-high",
    name: "Gemini 4 Neon (High)",
    providerId: "antigravity",
    providerName: "Gemini",
    available: true,
    supportsTools: true,
    contextWindow: 200_000,
    executionStatus: "ready",
    providerTier: "free",
  },
  {
    id: "openrouter::cheap-scout:free",
    name: "Cheap Scout",
    providerId: "openrouter",
    providerName: "OpenRouter",
    available: true,
    supportsTools: true,
    contextWindow: 32_000,
    executionStatus: "ready",
    providerTier: "free",
  },
  {
    id: "openrouter::no-tools:free",
    name: "Chat Only",
    providerId: "openrouter",
    providerName: "OpenRouter",
    available: true,
    supportsTools: false,
    contextWindow: 128_000,
    executionStatus: "ready",
    providerTier: "free",
  },
  {
    id: "paidcorp::expensive-model",
    name: "Expensive Model",
    providerId: "paidcorp",
    providerName: "PaidCorp",
    available: true,
    supportsTools: true,
    contextWindow: 200_000,
    executionStatus: "ready",
    providerTier: "paid",
  },
];

describe("Card 37 — Adaptive role routing, pinned unavailability & budget-safe failover (FK37A–FK37C)", () => {
  it("FK37A: routes search to cost-effective non-CLI model and cross-file planner to tool-capable model without paid fallback", () => {
    const res = resolveWorkflowModelChains("smartest", fixtureCatalog, {
      requireToolsForSmart: true,
      allowPaidFallback: false,
    });
    expect(res.effectiveSmart).not.toContain("openrouter::no-tools:free");
    expect(res.effectiveSmart).not.toContain("paidcorp::expensive-model");
    expect(res.effectiveSmart[0]).toBe("antigravity::gemini-4-neon-high");
    expect(res.effectiveFast[0]).toBe("openrouter::cheap-scout:free");
    expect(res.routingDecision?.rejectedModels.some((r) => r.id === "openrouter::no-tools:free")).toBe(true);
    expect(res.routingDecision?.rejectedModels.some((r) => r.id === "paidcorp::expensive-model")).toBe(true);

    // Same-model reviewer explicitly labeled
    const sameModel = resolveWorkflowModelChains(
      "custom:antigravity::gemini-4-neon-high",
      fixtureCatalog
    );
    expect(sameModel.routingDecision?.sameModelReviewerSession).toBe(true);
  });

  it("FK37B: unavailable or undersized pinned model reports reason without silent provider switch", () => {
    const missing = resolveWorkflowModelChains("custom:ghost::missing-model", fixtureCatalog);
    expect(missing.effectiveSmart).toEqual([]);
    expect(missing.effectiveFast).toEqual([]);
    expect(missing.reviewerChain).toEqual([]);
    expect(missing.routingDecision?.pinnedUnavailable).toBe(true);
    expect(missing.routingDecision?.fallbackReason).toMatch(/silent provider fallback blocked/i);

    const tooSmall = resolveWorkflowModelChains(
      "custom:openrouter::cheap-scout:free",
      fixtureCatalog,
      { minContextTokens: 100_000 }
    );
    expect(tooSmall.effectiveSmart).toEqual([]);
    expect(tooSmall.routingDecision?.pinnedUnavailable).toBe(true);
    expect(tooSmall.routingDecision?.rejectedModels[0]?.reason).toMatch(/context_too_small/i);
  });

  it("FK37C: smaller-context failover preserves active restrictions + latest tool pair and clamps team budgets non-negative", () => {
    const { buildReqPayload } = createModelRequestBuilder({
      chatMessages: [
        { role: "system", content: "ACTIVE_RESTRICTION: Do not edit src/payment.ts." },
        { role: "user", content: "Older discussion" },
        { role: "assistant", content: "Old details. ".repeat(2500) },
        { role: "user", content: "Check parser output" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              type: "function",
              id: "call_37",
              function: { name: "read_file", arguments: '{"path":"src/parser.ts"}' },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "call_37",
          content: '{"ok":true,"content":"PARSER_TOKEN_37"}',
        },
      ],
      liveCatalogById: new Map([
        ["big", { id: "big", name: "Big", available: true, contextWindow: 200_000, supportsTools: true }],
        ["small", { id: "small", name: "Small", available: true, contextWindow: 4_096, supportsTools: true }],
      ]),
      stepProgress: {} as never,
      effectiveEffort: "medium",
      step: 2,
      turnProgress: { lastStepHadToolError: false } as never,
      toolTurn: { verification: { status: "none" } } as never,
      isActiveDesktopContext: false,
      loadedLazyMcpTools: new Map(),
      agentTools: [{ type: "function", function: { name: "read_file", parameters: { type: "object" } } }],
      message: "Check parser output",
      recentContextText: "",
      conversationId: "conv-37",
      currentTurnId: "turn-37",
      useFreshAcpSessionThisStep: false,
    });

    const smallPayload = buildReqPayload("small");
    const serialized = JSON.stringify(smallPayload.messages);
    expect(serialized).toContain("Do not edit src/payment.ts");
    expect(serialized).toContain("PARSER_TOKEN_37");
    expect(smallPayload.messages.slice(-2).map((m) => m.role)).toEqual(["assistant", "tool"]);

    const budget = computeModelMessageBudget({ contextWindow: 4_096, tools: smallPayload.tools });
    expect(estimateMessagesTokens(smallPayload.messages)).toBeLessThanOrEqual(budget.availableMessageTokens);

    // Reserve parent synthesis + verification first; negative remainder clamps cleanly to 0
    const exhausted = reserveParentTeamBudget({
      totalTokens: 1_000,
      synthesisReserveTokens: 700,
      verificationReserveTokens: 500,
      childCount: 2,
      totalCostUsd: 0.1,
      parentCostReserveUsd: 0.5,
    });
    expect(exhausted.childBudgetTotalTokens).toBe(0);
    expect(exhausted.perChildBudgetTokens).toBe(0);
    expect(exhausted.remainingCostUsd).toBe(0);
    expect(exhausted.canDispatchChildren).toBe(false);

    const handoff = buildStuckPlannerHandoff({
      goal: "Fix parseVersion",
      stateSummary: "Tests stalled on whitespace",
      evidenceRefs: ["tests/parser.test.ts:12", "tests/parser.test.ts:12"],
      remainingTokens: -50,
      remainingCostUsd: -1,
    });
    expect(handoff.remainingTokens).toBe(0);
    expect(handoff.remainingCostUsd).toBe(0);
    expect(handoff.evidenceRefs).toEqual(["tests/parser.test.ts:12"]);
  });
});
