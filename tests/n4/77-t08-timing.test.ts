import os from "node:os";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearModelCooldown, isModelOnCooldown } from "@/lib/llm";
import { clearProviderRateLimit, getProviderRateLimitState } from "@/lib/provider-queue";
import { handleCandidateFailure, type CandidateClientMeta } from "@/lib/chat/model-candidate-failure";
import { createModelAttemptState } from "@/lib/chat/model-stream-types";
import { createTurnStepProgress } from "@/lib/chat/turn-progress";
import { createToolTurnState } from "@/lib/chat/tools/context";

function make429(retryAfterSec: number) {
  return Object.assign(new Error(`429 Rate limit exceeded (Retry-After: ${retryAfterSec}s)`), {
    status: 429,
    headers: { "retry-after": String(retryAfterSec) },
  });
}

describe("Card 77 · Isolate provider lookup from Retry-After timing & Stop preemption (N77A–N77C / Q07)", () => {
  const touchedModels: Array<{ model: string; providerId: string; apiKey: string }> = [];

  function makeScopedMeta(caseKey: string): (modelId: string) => CandidateClientMeta {
    return (modelId: string) => {
      const meta = {
        providerId: `n77-${caseKey}-${modelId}`,
        providerName: `Fixture(${caseKey})`,
        apiKey: `n77-key-${caseKey}-${modelId}`,
      };
      touchedModels.push({ model: modelId, providerId: meta.providerId, apiKey: meta.apiKey });
      return meta;
    };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (touchedModels.length > 0) {
      const m = touchedModels.pop()!;
      clearModelCooldown(m.model);
      clearProviderRateLimit(m.providerId, m.apiKey);
    }
  });

  it("N77A: 10 consecutive T08 Retry-After + Stop runs execute with monotonic stage timings and zero host profile lookup latency", async () => {
    const machine = {
      nodeVersion: process.version,
      cpus: os.cpus().length,
      totalRamMb: Math.round(os.totalmem() / (1024 * 1024)),
    };
    expect(machine.cpus).toBeGreaterThan(0);

    const timings: Array<{ iter: number; lookupMs: number; stopWakeMs: number; totalMs: number }> = [];

    for (let iter = 1; iter <= 10; iter += 1) {
      const caseKey = `iter-${iter}`;
      const modelId = `n77-pinned-${iter}`;
      const transientRetryCounts = new Map<string, number>();
      const statuses: string[] = [];
      let lookupMs = 0;
      const baseMeta = makeScopedMeta(caseKey);
      const timedMeta = (id: string) => {
        const t0 = performance.now();
        const res = baseMeta(id);
        lookupMs += performance.now() - t0;
        return res;
      };

      const ac = new AbortController();
      let sleepStart = 0;
      let abortTimer: ReturnType<typeof setTimeout> | null = null;
      const tStart = performance.now();
      try {
        const outcome = await handleCandidateFailure({
          attempt: createModelAttemptState(modelId),
          stepProgress: createTurnStepProgress(false),
          err: make429(10),
          request: new Request("http://127.0.0.1/api/chat", { signal: ac.signal }),
          toolTurn: createToolTurnState(modelId, process.cwd()),
          assistantTextBeforeAttempt: "",
          send: ((ev: string, data: { message?: string }) => {
            if (ev === "status" && data.message) {
              statuses.push(data.message);
              sleepStart = performance.now();
              abortTimer = setTimeout(() => ac.abort(), 15);
            }
            return true;
          }) as never,
          toolCallMap: new Map(),
          skippedAfterHedge: new Set(),
          nextCandidate: null,
          candidates: [modelId],
          cursor: { index: 0 },
          liveCatalogById: new Map(),
          mcpBindings: [],
          hasImageAttachments: false,
          transientRetryCounts,
          isExplicitModelSelection: true,
          earlyComplexity: { tier: "standard", reason: "test", skipSlowMcpWait: true, skipHeavyRepoMap: true },
          isPinnedPrimary: true,
          isFinalWrapUpStep: false,
          resolveClientMeta: timedMeta,
          knownSecrets: [],
        });
        const stopWakeMs = performance.now() - sleepStart;
        const totalMs = performance.now() - tStart;

        expect(outcome).toBe("return");
        expect(statuses.some((s) => s.includes("10s"))).toBe(true);
        expect(lookupMs).toBeLessThan(20);
        expect(stopWakeMs).toBeLessThan(400);
        expect(totalMs).toBeLessThan(500);
        timings.push({ iter, lookupMs, stopWakeMs, totalMs });
      } finally {
        if (abortTimer) clearTimeout(abortTimer);
        clearModelCooldown(modelId);
        clearProviderRateLimit(`n77-${caseKey}-${modelId}`, `n77-key-${caseKey}-${modelId}`);
      }
    }

    expect(timings).toHaveLength(10);
  });

  it("N77B: Repeated 429s with large Retry-After respect retry & backoff caps (fake timers), and pre-backoff Stop prevents any retry", async () => {
    const modelId = "n77b-capped-model";
    const meta = makeScopedMeta("n77b");

    // 1. Pre-aborted Stop BEFORE backoff must never schedule retry or emit retry status
    const preAborted = new AbortController();
    preAborted.abort("user_stop_before_backoff");
    const preStatuses: string[] = [];
    const cursorPre = { index: 0 };
    const preRes = await handleCandidateFailure({
      attempt: createModelAttemptState(modelId),
      stepProgress: createTurnStepProgress(false),
      err: make429(5),
      request: new Request("http://127.0.0.1/api/chat", { signal: preAborted.signal }),
      toolTurn: createToolTurnState(modelId, process.cwd()),
      assistantTextBeforeAttempt: "",
      send: ((ev: string, data: { message?: string }) => {
        if (ev === "status" && data.message) preStatuses.push(data.message);
        return true;
      }) as never,
      toolCallMap: new Map(),
      skippedAfterHedge: new Set(),
      nextCandidate: null,
      candidates: [modelId],
      cursor: cursorPre,
      liveCatalogById: new Map(),
      mcpBindings: [],
      hasImageAttachments: false,
      transientRetryCounts: new Map(),
      isExplicitModelSelection: true,
      earlyComplexity: { tier: "standard", reason: "test", skipSlowMcpWait: true, skipHeavyRepoMap: true },
      isPinnedPrimary: true,
      isFinalWrapUpStep: false,
      resolveClientMeta: meta,
      knownSecrets: [],
    });
    expect(preRes).toBe("return");
    expect(preStatuses).toHaveLength(0);
    expect(cursorPre.index).toBe(0);

    // 2. Repeated consecutive 429s under fake clock clamp Retry-After at 20s and stop after maxAutoRetries=2
    vi.useFakeTimers();
    const retryCounts = new Map<string, number>();
    const waitLabels: string[] = [];

    for (let attemptNum = 1; attemptNum <= 3; attemptNum += 1) {
      const cursor = { index: 0 };
      const p = handleCandidateFailure({
        attempt: createModelAttemptState(modelId),
        stepProgress: createTurnStepProgress(false),
        // 25s Retry-After is within canAutoWaitRateLimit (<=25s) and clamped to 20s cap
        err: make429(25),
        request: new Request("http://127.0.0.1/api/chat"),
        toolTurn: createToolTurnState(modelId, process.cwd()),
        assistantTextBeforeAttempt: "",
        send: ((ev: string, data: { message?: string }) => {
          if (ev === "status" && data.message) waitLabels.push(data.message);
          return true;
        }) as never,
        toolCallMap: new Map(),
        skippedAfterHedge: new Set(),
        nextCandidate: null,
        candidates: [modelId],
        cursor,
        liveCatalogById: new Map(),
        mcpBindings: [],
        hasImageAttachments: false,
        transientRetryCounts: retryCounts,
        isExplicitModelSelection: true,
        earlyComplexity: { tier: "standard", reason: "test", skipSlowMcpWait: true, skipHeavyRepoMap: true },
        isPinnedPrimary: true,
        isFinalWrapUpStep: false,
        resolveClientMeta: meta,
        knownSecrets: [],
      });
      await vi.advanceTimersByTimeAsync(20_000);
      const res = await p;
      if (attemptNum <= 2) {
        expect(res).toBe("continue");
        expect(cursor.index).toBe(-1);
      } else {
        // 3rd consecutive 429 exceeds maxAutoRetries=2 -> returns immediately without infinite retry
        expect(res).toBe("return");
      }
    }
    expect(waitLabels).toHaveLength(2);
    expect(waitLabels.every((w) => w.includes("20s"))).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("N77C: Aborting mid-timer and cleaning up leaves zero leaked cooldown, zero pending timers, and clean state for the next case in the same worker", async () => {
    const model1 = "n77c-first-model";
    const meta1 = makeScopedMeta("n77c-1");

    vi.useFakeTimers();
    const ac = new AbortController();
    const pending = handleCandidateFailure({
      attempt: createModelAttemptState(model1),
      stepProgress: createTurnStepProgress(false),
      err: make429(12),
      request: new Request("http://127.0.0.1/api/chat", { signal: ac.signal }),
      toolTurn: createToolTurnState(model1, process.cwd()),
      assistantTextBeforeAttempt: "",
      send: (() => true) as never,
      toolCallMap: new Map(),
      skippedAfterHedge: new Set(),
      nextCandidate: null,
      candidates: [model1],
      cursor: { index: 0 },
      liveCatalogById: new Map(),
      mcpBindings: [],
      hasImageAttachments: false,
      transientRetryCounts: new Map(),
      isExplicitModelSelection: true,
      earlyComplexity: { tier: "standard", reason: "test", skipSlowMcpWait: true, skipHeavyRepoMap: true },
      isPinnedPrimary: true,
      isFinalWrapUpStep: false,
      resolveClientMeta: meta1,
      knownSecrets: [],
    });

    await vi.advanceTimersByTimeAsync(100);
    ac.abort("cancel_mid_backoff");
    const res1 = await pending;
    expect(res1).toBe("return");
    expect(vi.getTimerCount()).toBe(0);

    // Clear scoped state (simulating per-case finally teardown)
    clearModelCooldown(model1);
    clearProviderRateLimit(`n77-n77c-1-${model1}`, `n77-key-n77c-1-${model1}`);

    // Next case in the SAME worker sees completely clean cooldown & rate-limit state
    expect(isModelOnCooldown(model1)).toBe(false);
    expect(getProviderRateLimitState(`n77-n77c-1-${model1}`, `n77-key-n77c-1-${model1}`).limited).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
