import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { closeWorkforceDb } from "@/lib/workforce/agent-profiles";
import {
  DEFAULT_FIXTURE_PRICING_TABLE,
  reconcileUsageLedger,
  type ProviderUsageEvent,
} from "@/lib/metrics/usage-ledger";
import {
  getWorkspaceUsageSummary,
  upsertUsageLedgerEvent,
} from "@/lib/metrics/usage-ledger-store";

describe("Card 55 · Usage ledger, per-currency cost, context & fallback telemetry (FK55A–FK55C)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let ws: string;
  const now = 1_798_500_000_000;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-fk55-"));
    dataDir = path.join(tmpRoot, "data");
    ws = path.join(tmpRoot, "ws");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
  });

  afterEach(() => {
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("FK55A: Two children, one cache hit, and one fallback match exact integer provider fixture ledger with zero double-counting", () => {
    // Child A (executor-v1, cache hit): 1M input (500k cached @ 250_000 + 500k uncached @ 1_000_000 = 625_000), 250k output @ 4_000_000 (= 1_000_000) -> total 1_625_000 micro-USD ($1.625)
    // Child B (planner-v1 -> executor-v1 fallback): 500k uncached @ 1_000_000 (= 500_000), 500k output @ 4_000_000 (= 2_000_000) -> total 2_500_000 micro-USD ($2.500)
    // Expected exact ledger total: 4_125_000 micro-USD ($4.125)
    const events: ProviderUsageEvent[] = [
      {
        requestId: "req-child-a",
        taskId: "task-55a",
        attempt: 1,
        childId: "child-a",
        agentRole: "coder",
        taskSucceeded: true,
        modelRequested: "fixture/executor-v1",
        modelActual: "fixture/executor-v1",
        cacheHit: true,
        inputTokens: 1_000_000,
        cachedInputTokens: 500_000,
        outputTokens: 250_000,
        waitMs: 120,
        activeMs: 850,
        currency: "USD",
        pricingVersion: "2026-12-01",
        revision: 1,
        compactionBeforeChars: 18_000,
        compactionAfterChars: 7_200,
        retainedConstraintsCount: 4,
        budgetRemainingChars: 24_000,
        recordedAt: now,
      },
      {
        requestId: "req-child-b",
        taskId: "task-55a",
        attempt: 2,
        childId: "child-b",
        agentRole: "reviewer",
        taskSucceeded: true,
        modelRequested: "fixture/planner-v1",
        modelActual: "fixture/executor-v1",
        fallbackReason: "rate_limited_429",
        cacheHit: false,
        inputTokens: 500_000,
        cachedInputTokens: 0,
        outputTokens: 500_000,
        waitMs: 240,
        activeMs: 640,
        currency: "USD",
        pricingVersion: "2026-12-01",
        revision: 1,
        recordedAt: now + 100,
      },
    ];

    const summary = reconcileUsageLedger(events, DEFAULT_FIXTURE_PRICING_TABLE);
    expect(summary.totalLogicalRequests).toBe(2);
    expect(summary.cacheHits).toBe(1);
    expect(summary.fallbackCount).toBe(1);
    expect(summary.retryCount).toBe(1);
    expect(summary.totalsByCurrencyMicro).toEqual({ USD: 4_125_000 });
    expect(summary.costPerSuccessfulTaskByCurrencyMicro).toEqual({ USD: 4_125_000 });
    expect(summary.fallbacks[0].reason).toBe("rate_limited_429");
    expect(summary.compactionEvents[0].beforeChars).toBe(18_000);
    expect(summary.compactionEvents[0].afterChars).toBe(7_200);
    expect(summary.compactionEvents[0].retainedConstraintsCount).toBe(4);
  });

  test("FK55B: Missing rate, partial usage, and mixed currencies never fabricate $0 or sum across currencies", () => {
    const events: ProviderUsageEvent[] = [
      {
        requestId: "req-eur",
        taskId: "task-55b",
        attempt: 1,
        modelRequested: "fixture/eu-model-v1",
        modelActual: "fixture/eu-model-v1",
        cacheHit: false,
        inputTokens: 1_000_000,
        outputTokens: 0,
        waitMs: 50,
        activeMs: 300,
        currency: "EUR",
        pricingVersion: "2026-12-01",
        revision: 1,
        recordedAt: now,
      },
      {
        requestId: "req-usd",
        taskId: "task-55b",
        attempt: 1,
        modelRequested: "fixture/executor-v1",
        modelActual: "fixture/executor-v1",
        cacheHit: false,
        inputTokens: 1_000_000,
        outputTokens: 0,
        waitMs: 50,
        activeMs: 300,
        currency: "USD",
        pricingVersion: "2026-12-01",
        revision: 1,
        recordedAt: now + 10,
      },
      {
        requestId: "req-no-rate",
        taskId: "task-55b",
        attempt: 1,
        modelRequested: "unknown/mystery-model",
        modelActual: "unknown/mystery-model",
        cacheHit: false,
        inputTokens: 50_000,
        outputTokens: 10_000,
        waitMs: 20,
        activeMs: 100,
        revision: 1,
        recordedAt: now + 20,
      },
      {
        requestId: "req-partial",
        taskId: "task-55b",
        attempt: 1,
        modelRequested: "fixture/executor-v1",
        modelActual: "fixture/executor-v1",
        cacheHit: false,
        inputTokens: 50_000,
        outputTokens: null,
        waitMs: 20,
        activeMs: 100,
        currency: "USD",
        pricingVersion: "2026-12-01",
        revision: 1,
        recordedAt: now + 30,
      },
    ];

    const summary = reconcileUsageLedger(events, DEFAULT_FIXTURE_PRICING_TABLE);
    expect(summary.totalsByCurrencyMicro).toEqual({ EUR: 1_500_000, USD: 1_000_000 });
    expect(summary.unknownCostCount).toBe(1);
    expect(summary.partialUsageCount).toBe(1);
    expect(summary.rows.find((r) => r.requestId === "req-no-rate")?.costMicro).toBeNull();
    expect(summary.rows.find((r) => r.requestId === "req-partial")?.costMicro).toBeNull();
  });

  test("FK55C: Duplicate reconnect event is ignored and final correction updates the single logical row across DB reopen", () => {
    const initial: ProviderUsageEvent = {
      requestId: "req-corr-1",
      taskId: "task-55c",
      attempt: 1,
      taskSucceeded: true,
      modelRequested: "fixture/executor-v1",
      modelActual: "fixture/executor-v1",
      cacheHit: false,
      inputTokens: 1_000_000,
      outputTokens: 0,
      waitMs: 50,
      activeMs: 200,
      currency: "USD",
      pricingVersion: "2026-12-01",
      revision: 1,
      recordedAt: now,
    };

    const r1 = upsertUsageLedgerEvent({ ownerId: "owner-1", workspaceRoot: ws, event: initial, baseDataDir: dataDir });
    expect(r1.action).toBe("inserted");

    // Reconnect sends exact same usage twice
    const rDup = upsertUsageLedgerEvent({ ownerId: "owner-1", workspaceRoot: ws, event: initial, baseDataDir: dataDir });
    expect(rDup.action).toBe("duplicate_ignored");

    // Provider sends final usage correction (outputTokens actually 250_000 -> +1_000_000 micro-USD)
    const rCorr = upsertUsageLedgerEvent({
      ownerId: "owner-1",
      workspaceRoot: ws,
      event: { ...initial, outputTokens: 250_000, revision: 2, isCorrection: true, recordedAt: now + 50 },
      baseDataDir: dataDir,
    });
    expect(rCorr.action).toBe("corrected");

    closeWorkforceDb(dataDir);

    const summary = getWorkspaceUsageSummary({ ownerId: "owner-1", workspaceRoot: ws, baseDataDir: dataDir });
    expect(summary.totalLogicalRequests).toBe(1);
    expect(summary.totalsByCurrencyMicro).toEqual({ USD: 2_000_000 });
    expect(summary.rows[0].revision).toBe(2);
    expect(summary.rows[0].outputTokens).toBe(250_000);
  });
});
