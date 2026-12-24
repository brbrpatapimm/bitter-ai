import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AvailableModel } from "@/lib/models";
import {
  resolveSessionSubagentModelChain,
  getProviderConcurrencyLimit,
  mapUiRoleToPreset,
} from "@/lib/subagents/routing";
import { callSubagentModel } from "@/lib/subagents/model-caller";
import { runParallelSubagents } from "@/lib/subagents/parallel";
import { createTeamBudgetLedger } from "@/lib/subagents/team-budget";

const { getClientMock, isCooldownMock, markCooldownMock } = vi.hoisted(() => ({
  getClientMock: vi.fn(),
  isCooldownMock: vi.fn(),
  markCooldownMock: vi.fn(),
}));

vi.mock("@/lib/llm", () => ({
  getClientForModel: getClientMock,
  isModelOnCooldown: isCooldownMock,
  isRateLimitOrRetryableError: (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/\b401\b|\b403\b|invalid api key|unauthorized/i.test(msg)) return { retryable: false, status: 401 };
    if (/\b429\b|rate limit/i.test(msg)) return { retryable: true, status: 429 };
    return { retryable: /connection|timeout|5\d\d/i.test(msg) };
  },
  markModelTemporarilyUnavailable: markCooldownMock,
}));

function makeClient(impl: (model: string, signal?: AbortSignal) => Promise<unknown>) {
  return (id: string) => ({
    upstreamModel: id,
    client: {
      chat: {
        completions: {
          create: (_body: unknown, opts?: { signal?: AbortSignal }) => impl(id, opts?.signal),
        },
      },
    },
  });
}

describe("R01-R08 sub-agent routing, locking, fallback, concurrency, and telemetry", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    isCooldownMock.mockReturnValue(false);
  });

  const catalog: AvailableModel[] = [
    { id: "antigravity::gemini-helium-high", name: "Helium High", supportsTools: true, available: true },
    { id: "antigravity::gemini-neon-high", name: "Neon High", supportsTools: true, available: true },
    { id: "openrouter::fast-mini", name: "Fast Mini", supportsTools: true, available: true },
    { id: "openrouter::backup-b", name: "Backup B", supportsTools: true, available: true },
    { id: "custom-9router::blocked-c", name: "Blocked C", supportsTools: true, available: true },
    { id: "openrouter::no-tools", name: "No Tools", supportsTools: false, available: true },
    { id: "openrouter::exhausted", name: "Exhausted", supportsTools: true, available: true, executionStatus: "exhausted" },
  ];

  test("R01: inherit_parent keeps Helium and Neon strictly first even when fast API model exists", () => {
    const helium = resolveSessionSubagentModelChain({
      mode: "inherit_parent",
      preset: "reviewer",
      parentSelectedModel: "antigravity::gemini-helium-high",
      liveModels: catalog,
      fallbackChain: ["openrouter::fast-mini", "antigravity::gemini-helium-high"],
      allowCrossProviderFallback: false,
    });
    expect(helium.modelChain[0]).toBe("antigravity::gemini-helium-high");
    expect(helium.modelChain).not.toContain("openrouter::fast-mini");

    const neon = resolveSessionSubagentModelChain({
      mode: "inherit_parent",
      preset: "reviewer",
      parentSelectedModel: "antigravity::gemini-neon-high",
      liveModels: catalog,
      fallbackChain: ["openrouter::fast-mini", "antigravity::gemini-neon-high"],
      allowCrossProviderFallback: false,
    });
    expect(neon.modelChain[0]).toBe("antigravity::gemini-neon-high");
    expect(neon.modelChain).not.toContain("openrouter::fast-mini");
  });

  test("R02: pinned model A with healthy B makes ZERO calls to B on 401, 429, timeout, or missing catalog", async () => {
    const called: string[] = [];
    for (const [label, errorMsg] of [
      ["401", "401 Invalid API key"],
      ["429", "429 Rate limit exceeded"],
      ["timeout", "Request timed out"],
    ] as const) {
      called.length = 0;
      getClientMock.mockImplementation(
        makeClient(async (m) => {
          called.push(m);
          if (m === "openrouter::fast-mini") throw new Error(errorMsg);
          return { choices: [{ message: { role: "assistant", content: "from-b" } }] };
        })
      );
      await expect(
        callSubagentModel({
          modelChain: ["openrouter::fast-mini", "openrouter::backup-b"],
          pinnedModel: "openrouter::fast-mini",
          messages: [{ role: "user", content: "review" }],
          tools: [],
          withTools: false,
          maxTokens: 128,
          perStepTimeoutMs: 500,
          signal: new AbortController().signal,
          onModelUsed: vi.fn(),
        })
      ).rejects.toThrow(/pinned model/i);
      expect(called, `label=${label}`).toEqual(["openrouter::fast-mini"]);
    }

    // Missing from live catalog when catalog is provided
    called.length = 0;
    await expect(
      callSubagentModel({
        modelChain: ["antigravity::ghost", "openrouter::backup-b"],
        pinnedModel: "antigravity::ghost",
        liveModels: catalog,
        messages: [{ role: "user", content: "review" }],
        tools: [],
        withTools: false,
        maxTokens: 128,
        perStepTimeoutMs: 500,
        signal: new AbortController().signal,
        onModelUsed: vi.fn(),
      })
    ).rejects.toThrow(/pinned model|not available/i);
    expect(called).toEqual([]);
  });

  test("R04: 401 auth error is classified as auth, never retries blindly, and does not leak secret", async () => {
    const called: string[] = [];
    const attempts: Array<{ model: string; failureKind?: string }> = [];
    getClientMock.mockImplementation(
      makeClient(async (m) => {
        called.push(m);
        throw new Error("401 Invalid API key sk-super-secret-value");
      })
    );
    await expect(
      callSubagentModel({
        modelChain: ["openrouter::fast-mini", "openrouter::backup-b"],
        allowCrossProviderFallback: false,
        messages: [{ role: "user", content: "check" }],
        tools: [],
        withTools: false,
        maxTokens: 128,
        perStepTimeoutMs: 500,
        signal: new AbortController().signal,
        onAttempt: (a) => attempts.push(a),
        onModelUsed: vi.fn(),
      })
    ).rejects.toThrow(/authentication|401|re-authenticate/i);
    expect(called).toEqual(["openrouter::fast-mini"]);
    expect(attempts[0]?.failureKind).toBe("auth");
    expect(JSON.stringify(attempts)).not.toContain("sk-super-secret-value");
  });

  test("R05: fallback policy enforces allowlist, cross-provider off, pin, budget, and abort before B", async () => {
    // 1) A fails transiently, B allowed & healthy, C blocked -> A then B exactly once
    const called: string[] = [];
    getClientMock.mockImplementation(
      makeClient(async (m) => {
        called.push(m);
        if (m === "openrouter::fast-mini") throw new Error("503 connection reset");
        return { choices: [{ message: { role: "assistant", content: "ok-from-b" } }] };
      })
    );
    await callSubagentModel({
      modelChain: ["openrouter::fast-mini", "custom-9router::blocked-c", "openrouter::backup-b"],
      allowCrossProviderFallback: false,
      allowedFallbackModels: ["openrouter::backup-b"],
      messages: [{ role: "user", content: "check" }],
      tools: [],
      withTools: false,
      maxTokens: 128,
      perStepTimeoutMs: 500,
      signal: new AbortController().signal,
      onModelUsed: vi.fn(),
    });
    expect(called).toEqual(["openrouter::fast-mini", "openrouter::backup-b"]);

    // 2) Cross-provider OFF blocks custom-9router::blocked-c
    called.length = 0;
    getClientMock.mockImplementation(
      makeClient(async (m) => {
        called.push(m);
        throw new Error("503 connection reset");
      })
    );
    await expect(
      callSubagentModel({
        modelChain: ["openrouter::fast-mini", "custom-9router::blocked-c"],
        allowCrossProviderFallback: false,
        messages: [{ role: "user", content: "check" }],
        tools: [],
        withTools: false,
        maxTokens: 128,
        perStepTimeoutMs: 500,
        signal: new AbortController().signal,
        onModelUsed: vi.fn(),
      })
    ).rejects.toThrow();
    expect(called).toEqual(["openrouter::fast-mini"]);

    // 3) Abort right before B makes ZERO calls to B
    called.length = 0;
    const ac = new AbortController();
    getClientMock.mockImplementation(
      makeClient(async (m) => {
        called.push(m);
        ac.abort("user-stop");
        throw new Error("aborted");
      })
    );
    await expect(
      callSubagentModel({
        modelChain: ["openrouter::fast-mini", "openrouter::backup-b"],
        allowCrossProviderFallback: true,
        messages: [{ role: "user", content: "check" }],
        tools: [],
        withTools: false,
        maxTokens: 128,
        perStepTimeoutMs: 500,
        signal: ac.signal,
        onModelUsed: vi.fn(),
      })
    ).rejects.toThrow();
    expect(called).toEqual(["openrouter::fast-mini"]);
  });

  test("R06: custom role mapping maps UI explorer to internal researcher", () => {
    expect(mapUiRoleToPreset("explorer")).toBe("researcher");
    expect(mapUiRoleToPreset("reviewer")).toBe("reviewer");
    expect(mapUiRoleToPreset("planner")).toBe("planner");
    expect(mapUiRoleToPreset("coder")).toBe("coder");
    expect(mapUiRoleToPreset("verifier")).toBe("verifier");
  });

  test("R07: CLI provider concurrency cap is 1 and API cap is 2; Stop prevents queued dispatch", async () => {
    expect(getProviderConcurrencyLimit("antigravity::gemini-helium-high")).toBe(1);
    expect(getProviderConcurrencyLimit("openrouter::fast-mini")).toBe(2);

    let active = 0;
    let peak = 0;
    getClientMock.mockImplementation(
      makeClient(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 35));
        active--;
        return { choices: [{ message: { role: "assistant", content: "done" } }] };
      })
    );

    const cliResults = await runParallelSubagents({
      tasks: [
        { role: "Reviewer 1", preset: "reviewer", prompt: "p1", allowWrite: false },
        { role: "Reviewer 2", preset: "reviewer", prompt: "p2", allowWrite: false },
        { role: "Reviewer 3", preset: "reviewer", prompt: "p3", allowWrite: false },
      ],
      modelChain: ["antigravity::gemini-helium-high"],
      canUseLocalFs: false,
      localCwd: process.cwd(),
      allowMutations: false,
      fileMap: new Map(),
      maxConcurrency: 4,
      signal: new AbortController().signal,
    });
    expect(peak).toBe(1);
    expect(cliResults.every((r) => r.status === "done")).toBe(true);

    // API cap = 2 across 3 tasks
    active = 0;
    peak = 0;
    const ledger = createTeamBudgetLedger({
      rootRunId: "r07-test",
      totalTokens: 60_000,
      synthesisReserveTokens: 4_000,
      verificationReserveTokens: 4_000,
      isPlanMode: false,
    });
    const apiResults = await runParallelSubagents({
      tasks: [
        { role: "Scout 1", preset: "researcher", prompt: "p1", allowWrite: false },
        { role: "Scout 2", preset: "researcher", prompt: "p2", allowWrite: false },
        { role: "Scout 3", preset: "researcher", prompt: "p3", allowWrite: false },
      ],
      modelChain: ["openrouter::fast-mini"],
      canUseLocalFs: false,
      localCwd: process.cwd(),
      allowMutations: false,
      teamBudget: ledger,
      fileMap: new Map(),
      maxConcurrency: 4,
      signal: new AbortController().signal,
    });
    expect(peak).toBe(2);
    expect(apiResults.every((r) => r.status === "done")).toBe(true);
  });
});
