import { describe, expect, it, vi } from "vitest";
import { searchCrossSessionEvidence, type RecallEvidenceDocument } from "@/lib/memory/cross-session-search";
import { handleFailedChatTurn, isInternalRuntimeError } from "@/lib/chat/turn-failure";
import { resolveTurnModels } from "@/lib/chat/model-candidate-router";
import { shouldAllowWave2Recovery } from "@/lib/chat/step-completion";
import { handleCandidateFailure } from "@/lib/chat/model-candidate-failure";
import { createModelAttemptState } from "@/lib/chat/model-stream-types";
import { createToolTurnState } from "@/lib/chat/tools/context";
import { createTurnRunProgress, createTurnStepProgress } from "@/lib/chat/turn-progress";
import { TurnTraceRecorder } from "@/lib/chat/turn-state";
import { clearModelCooldown, isModelOnCooldown } from "@/lib/llm";
import { clearProviderRateLimit } from "@/lib/provider-queue";
import { DEFAULT_PERSONALIZATION } from "@/lib/personalization";
import type { AgentPreferences } from "@/lib/agent-context";
import type { AvailableModel } from "@/lib/models";

const DEFAULT_PREFS: AgentPreferences = {
  autoMemoryEnabled: false,
  autoSubagentsEnabled: true,
  defaultEffort: "high",
  outputStyle: "concise",
  customStylePrompt: "",
  personalization: {
    ...DEFAULT_PERSONALIZATION,
    traits: [...DEFAULT_PERSONALIZATION.traits],
  },
  localOnlyPrivacyMode: false,
  customLocalLlmUrl: "",
  subagentRouting: {
    mode: "inherit_parent",
    allowCrossProviderFallback: false,
    roleModels: {},
    allowedFallbackModels: [],
  },
};

const TEST_CATALOG: AvailableModel[] = [
  {
    id: "antigravity::gemini-helium-high",
    name: "Gemini Helium (High)",
    available: true,
    executionStatus: "ready",
    supportsTools: true,
    providerId: "antigravity",
  },
  {
    id: "nemotron-3.5-lightning",
    name: "Nemotron 3.5 Lightning",
    available: true,
    executionStatus: "ready",
    supportsTools: true,
    providerId: "freellmapi",
  },
  {
    id: "openrouter::deepseek/deepseek-r1",
    name: "DeepSeek R1",
    available: true,
    executionStatus: "ready",
    supportsTools: true,
    providerId: "openrouter",
  },
];

describe("beta.10 stability and error label regressions (A1-A4)", () => {
  it("A1: searchCrossSessionEvidence handles Object.prototype tokens without crashing", () => {
    const docs: RecallEvidenceDocument[] = [
      {
        id: "doc_1",
        ownerId: "user_1",
        workspaceScope: "ws_1",
        sourceKind: "history_db",
        status: "active",
        confirmed: true,
        conversationId: "conv_1",
        title: "Sub-agent review",
        content:
          "Checked constructor, toString, valueOf, hasOwnProperty, __proto__, prototype for sub-agent sub_c933328d status done.",
        createdAt: "2026-12-25T10:00:00.000Z",
      },
    ];

    const res = searchCrossSessionEvidence(docs, {
      query: "constructor toString valueOf hasOwnProperty __proto__ prototype sub_c933328d",
      ownerId: "user_1",
      workspaceScope: "ws_1",
      limit: 5,
    });

    expect(res.matches.length).toBeGreaterThanOrEqual(1);
    expect(res.matches[0]?.id).toBe("doc_1");
  });

  it("A2: classifies non-network JS runtime errors separately from gateway errors and logs redacted stack", async () => {
    expect(isInternalRuntimeError(new TypeError("syns is not iterable"))).toBe(true);
    expect(isInternalRuntimeError(new ReferenceError("x is not defined"))).toBe(true);
    expect(isInternalRuntimeError(new SyntaxError("Unexpected token"))).toBe(true);
    expect(isInternalRuntimeError(new RangeError("Invalid array length"))).toBe(true);
    expect(isInternalRuntimeError(new TypeError("fetch failed"))).toBe(false);
    expect(isInternalRuntimeError(Object.assign(new TypeError("bad gateway"), { status: 502 }))).toBe(false);
    expect(isInternalRuntimeError(new Error("Connection error."))).toBe(false);

    const emitted: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const secret = "sk-test-secret-value-1234567890";
      const runtimeErr = new TypeError(`syns is not iterable near ${secret}`);
      const toolTurn = createToolTurnState("antigravity::gemini-helium-high", process.cwd());
      const traceRecorder = new TurnTraceRecorder({
        turnId: "turn_a2",
        conversationId: "conv_a2",
        workspaceScope: "ws_a2",
        turnMode: "general",
        userPrompt: "test",
        modelPrimary: "antigravity::gemini-helium-high",
      });

      await handleFailedChatTurn({
        request: new Request("http://127.0.0.1/api/chat"),
        persistPartialOnInterrupt: async () => null,
        turnProgress: createTurnRunProgress(null),
        toolTurn,
        traceRecorder,
        err: runtimeErr,
        knownSecrets: [secret],
        send: (event, payload) => {
          emitted.push({ event, payload: payload as Record<string, unknown> });
        },
        activeConversationId: "conv_a2",
        agentPrefs: DEFAULT_PREFS,
        message: "test",
        isLocalMode: false,
        localCwd: "",
      });

      const errEvent = emitted.find((e) => e.event === "error");
      expect(errEvent).toBeDefined();
      const msg = String(errEvent?.payload.message ?? "");
      expect(msg.startsWith("Internal runtime error:")).toBe(true);
      expect(msg).not.toContain("Gateway error:");
      expect(msg).not.toContain(secret);
      expect(errSpy).toHaveBeenCalledTimes(1);
      expect(String(errSpy.mock.calls[0]?.[0] ?? "")).not.toContain(secret);

      emitted.length = 0;
      await handleFailedChatTurn({
        request: new Request("http://127.0.0.1/api/chat"),
        persistPartialOnInterrupt: async () => null,
        turnProgress: createTurnRunProgress(null),
        toolTurn,
        traceRecorder,
        err: new Error("Connection error."),
        knownSecrets: [],
        send: (event, payload) => {
          emitted.push({ event, payload: payload as Record<string, unknown> });
        },
        activeConversationId: "conv_a2",
        agentPrefs: DEFAULT_PREFS,
        message: "test",
        isLocalMode: false,
        localCwd: "",
      });
      const gwEvent = emitted.find((e) => e.event === "error");
      expect(String(gwEvent?.payload.message ?? "")).toBe("Gateway error: Connection error.");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("A3: keeps explicit model selection on the requested provider unless cross-provider fallback is enabled", async () => {
    const baseInput = {
      effectivePreset: "antigravity::gemini-helium-high",
      liveCatalog: { models: TEST_CATALOG, live: true },
      hasImageAttachments: false,
      liveIds: TEST_CATALOG.map((m) => m.id),
      isDeepCoding: false,
      canUseLocalFs: false,
      localCwd: "",
      historyRows: [],
      message: "Hello",
      enabledSkills: [],
      recentContextText: "",
      isDesktopControlTurn: false,
      isActiveDesktopContext: false,
      isPlanMode: false,
      autoDeepResearch: false,
      attachments: [],
      mcpBindings: [],
      controlCmd: { invoked: false, action: null, rawArgs: "" } as unknown as Parameters<
        typeof resolveTurnModels
      >[0]["controlCmd"],
      intent: { previousTurnUsedDesktopTools: false } as unknown as Parameters<
        typeof resolveTurnModels
      >[0]["intent"],
      requestedEffort: undefined,
    };

    const strictRes = resolveTurnModels({
      ...baseInput,
      agentPrefs: DEFAULT_PREFS,
    });
    expect(strictRes instanceof Response).toBe(false);
    if (!(strictRes instanceof Response)) {
      expect(strictRes.isExplicitModelSelection).toBe(true);
      expect(strictRes.modelChain).toEqual(["antigravity::gemini-helium-high"]);
    }

    const optInRes = resolveTurnModels({
      ...baseInput,
      agentPrefs: {
        ...DEFAULT_PREFS,
        subagentRouting: {
          mode: "inherit_parent",
          allowCrossProviderFallback: true,
          roleModels: {},
          allowedFallbackModels: [],
        },
      } as AgentPreferences,
    });
    expect(optInRes instanceof Response).toBe(false);
    if (!(optInRes instanceof Response)) {
      expect(optInRes.modelChain[0]).toBe("antigravity::gemini-helium-high");
      expect(optInRes.modelChain.length).toBeGreaterThan(1);
    }

    const autoRes = resolveTurnModels({
      ...baseInput,
      effectivePreset: "balanced",
      agentPrefs: DEFAULT_PREFS,
    });
    expect(autoRes instanceof Response).toBe(false);
    if (!(autoRes instanceof Response)) {
      expect(autoRes.isExplicitModelSelection).toBe(false);
      expect(autoRes.modelChain.length).toBeGreaterThan(1);
    }

    // Verify Wave 2 recovery stays disabled for explicit model selection
    // when allowCrossProviderFallback is false (even on step > 0, hadFileEdits, or 429).
    expect(
      shouldAllowWave2Recovery({
        isExplicitModelSelection: true,
        allowCrossProviderFallback: false,
        step: 1,
        hadFileEdits: true,
        rateLimited: true,
      })
    ).toBe(false);
    expect(
      shouldAllowWave2Recovery({
        isExplicitModelSelection: true,
        allowCrossProviderFallback: true,
        step: 1,
        hadFileEdits: false,
        rateLimited: false,
      })
    ).toBe(true);
    expect(
      shouldAllowWave2Recovery({
        isExplicitModelSelection: false,
        allowCrossProviderFallback: false,
        step: 0,
        hadFileEdits: false,
        rateLimited: false,
      })
    ).toBe(true);
  });

  it("A4: applies a long cooldown for 404 model_not_found / stale upstream models", async () => {
    const staleModel = "aihorde/koboldcpp/Qwen/Qwen3.8-27B";
    clearModelCooldown(staleModel);
    clearProviderRateLimit("fixture-horde", "fixture-key-horde");

    const nowSpy = vi.spyOn(Date, "now");
    const t0 = 1_700_000_000_000;
    nowSpy.mockReturnValue(t0);
    try {
      await handleCandidateFailure({
        attempt: createModelAttemptState(staleModel),
        stepProgress: createTurnStepProgress(false),
        err: Object.assign(new Error("model_not_found: not found or removed upstream"), {
          status: 404,
        }),
        request: new Request("http://127.0.0.1/api/chat"),
        toolTurn: createToolTurnState(staleModel, process.cwd()),
        assistantTextBeforeAttempt: "",
        send: () => {},
        toolCallMap: new Map(),
        skippedAfterHedge: new Set(),
        nextCandidate: null,
        candidates: [staleModel],
        cursor: { index: 0 },
        liveCatalogById: new Map(),
        mcpBindings: [],
        hasImageAttachments: false,
        transientRetryCounts: new Map(),
        isExplicitModelSelection: true,
        earlyComplexity: { tier: "standard" } as Parameters<typeof handleCandidateFailure>[0]["earlyComplexity"],
        isPinnedPrimary: true,
        isFinalWrapUpStep: false,
        resolveClientMeta: () => ({
          providerId: "fixture-horde",
          providerName: "Fixture Horde",
          apiKey: "fixture-key-horde",
        }),
        knownSecrets: [],
      });

      // Still on cooldown well past the old 90s TTL (e.g. +10 minutes)
      nowSpy.mockReturnValue(t0 + 10 * 60_000);
      expect(isModelOnCooldown(staleModel)).toBe(true);

      // Expires after the 30-minute stale-model TTL
      nowSpy.mockReturnValue(t0 + 31 * 60_000);
      expect(isModelOnCooldown(staleModel)).toBe(false);
    } finally {
      nowSpy.mockRestore();
      clearModelCooldown(staleModel);
    }
  });
});
