import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { closeWorkforceDb, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { DEFAULT_FIXTURE_PRICING_TABLE } from "@/lib/metrics/usage-ledger";
import { getWorkspaceUsageSummary } from "@/lib/metrics/usage-ledger-store";
import {
  createPhysicalRequestId,
  normalizeProviderUsage,
  reconcileLedgerWithTeamBudget,
  recordProviderUsageFromCall,
} from "@/lib/metrics/usage-producer";
import { createTeamBudgetLedger } from "@/lib/subagents/team-budget";

const { mockClientFactory } = vi.hoisted(() => ({
  mockClientFactory: vi.fn(),
}));

vi.mock("@/lib/llm", async () => {
  const actual = await vi.importActual<typeof import("@/lib/llm")>("@/lib/llm");
  return {
    ...actual,
    getClientForModel: (modelId: string) => mockClientFactory(modelId),
  };
});

import { callSubagentModel } from "@/lib/subagents/model-caller";

describe("Card 75 · Real provider usage producer for parent, fallback, and children (N75A–N75C / Q07, Q11)", () => {
  let tmpRoot: string;
  let dataDir: string;
  let wsA: string;
  let wsB: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bitter-n75-"));
    dataDir = path.join(tmpRoot, "data");
    wsA = path.join(tmpRoot, "ws-alpha");
    wsB = path.join(tmpRoot, "ws-beta");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    mockClientFactory.mockReset();
  });

  afterEach(() => {
    closeWorkforceDb(dataDir);
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test("N75A: 4+ real fixture calls (parent fail->fallback + 2 children across USD & EUR) match independent cost calculation and reconcile with Card 67 TeamBudgetLedger", async () => {
    const ownerId = "owner-n75";
    const taskId = "task-n75a-multi";

    // Independent provider fixture log (ground truth oracle)
    const fixtureLog: Array<{
      id: string;
      model: string;
      status: number;
      promptTokens: number | null;
      cachedTokens: number | null;
      completionTokens: number | null;
    }> = [];

    mockClientFactory.mockImplementation((modelId: string) => ({
      providerId: "fixture",
      providerName: "Fixture",
      apiKey: "fixture-key",
      upstreamModel: modelId,
      client: {
        chat: {
          completions: {
            create: async (req: { model: string }) => {
              if (req.model === "fixture/rate-limited-v1") {
                fixtureLog.push({ id: "prov-fail-1", model: req.model, status: 429, promptTokens: null, cachedTokens: null, completionTokens: null });
                throw Object.assign(new Error("429 Too Many Requests"), { status: 429 });
              }
              if (req.model === "fixture/executor-v1") {
                const usage = { prompt_tokens: 2000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 400 } };
                fixtureLog.push({ id: "prov-child-1", model: req.model, status: 200, promptTokens: 2000, cachedTokens: 400, completionTokens: 500 });
                return { id: "prov-child-1", choices: [{ message: { role: "assistant", content: "child-1 ok" } }], usage };
              }
              if (req.model === "fixture/eu-model-v1") {
                const usage = { prompt_tokens: 1000, completion_tokens: 250, prompt_tokens_details: { cached_tokens: 200 } };
                fixtureLog.push({ id: "prov-child-2", model: req.model, status: 200, promptTokens: 1000, cachedTokens: 200, completionTokens: 250 });
                return { id: "prov-child-2", choices: [{ message: { role: "assistant", content: "child-2 ok" } }], usage };
              }
              throw new Error(`Unexpected model ${req.model}`);
            },
          },
        },
      },
    }));

    const teamBudget = createTeamBudgetLedger({
      rootRunId: taskId,
      totalTokens: 50_000,
      synthesisReserveTokens: 5_000,
      verificationReserveTokens: 5_000,
    });

    // 1. Parent attempt #1 (fails before usage) & attempt #2 (fallback succeeds on fixture/planner-v1)
    const parentFailId = createPhysicalRequestId("parentreq");
    recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId, agentRole: "parent", baseDataDir: dataDir },
      requestId: parentFailId,
      attempt: 1,
      modelRequested: "fixture/rate-limited-v1",
      modelActual: "fixture/rate-limited-v1",
      fallbackReason: "429 Too Many Requests",
      rawUsage: null,
      waitMs: 50,
      activeMs: 0,
      taskSucceeded: false,
    });

    const parentFallbackId = createPhysicalRequestId("parentreq");
    fixtureLog.push({ id: "prov-parent-fb", model: "fixture/planner-v1", status: 200, promptTokens: 1000, cachedTokens: 200, completionTokens: 500 });
    recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId, agentRole: "parent", baseDataDir: dataDir },
      requestId: parentFallbackId,
      providerRequestId: "prov-parent-fb",
      attempt: 2,
      modelRequested: "fixture/rate-limited-v1",
      modelActual: "fixture/planner-v1",
      fallbackReason: "Fallback after 429",
      rawUsage: { prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 200 } },
      waitMs: 40,
      activeMs: 120,
      taskSucceeded: true,
    });

    // 2. Child 1 calls callSubagentModel (rate-limited primary -> fails over to fixture/executor-v1 USD)
    const res1 = teamBudget.reserveChild({ childId: "child-1", requestedTokens: 10_000 });
    expect(res1.ok).toBe(true);
    if (!res1.ok) throw new Error(res1.reason);
    await callSubagentModel({
      modelChain: ["fixture/rate-limited-v1", "fixture/executor-v1"],
      messages: [{ role: "user", content: "Inspect module A" }],
      tools: [],
      withTools: false,
      maxTokens: 1024,
      teamBudget,
      reservationId: res1.reservation.reservationId,
      childId: "child-1",
      usageContext: { ownerId, workspaceRoot: wsA, taskId, agentRole: "coder", childId: "child-1", baseDataDir: dataDir },
      perStepTimeoutMs: 5000,
      signal: new AbortController().signal,
      onModelUsed: () => undefined,
    });

    // 3. Child 2 calls callSubagentModel (fixture/eu-model-v1 EUR)
    const res2 = teamBudget.reserveChild({ childId: "child-2", requestedTokens: 10_000 });
    expect(res2.ok).toBe(true);
    if (!res2.ok) throw new Error(res2.reason);
    await callSubagentModel({
      modelChain: ["fixture/eu-model-v1"],
      messages: [{ role: "user", content: "Inspect module B" }],
      tools: [],
      withTools: false,
      maxTokens: 1024,
      teamBudget,
      reservationId: res2.reservation.reservationId,
      childId: "child-2",
      usageContext: { ownerId, workspaceRoot: wsA, taskId, agentRole: "reviewer", childId: "child-2", baseDataDir: dataDir },
      perStepTimeoutMs: 5000,
      signal: new AbortController().signal,
      onModelUsed: () => undefined,
    });

    // Reopen SQLite DB from disk and verify exact totals against independent calculation
    closeWorkforceDb(dataDir);
    const summary = getWorkspaceUsageSummary({ ownerId, workspaceRoot: wsA, baseDataDir: dataDir });

    // 5 physical calls recorded (parent fail, parent fallback, child1 fail, child1 fallback, child2 ok)
    expect(summary.totalLogicalRequests).toBe(5);
    expect(summary.partialUsageCount).toBe(2); // the two 429 failed attempts without usage
    expect(fixtureLog.length).toBe(4); // 1 parent fallback + 3 mockClient calls

    // Independent expected micro-USD:
    // parent fallback (fixture/planner-v1): uncached 800 * 2 + cached 200 * 0.5 + out 500 * 8 = 1600 + 100 + 4000 = 5700 micro-USD
    // child 1 (fixture/executor-v1): uncached 1600 * 1 + cached 400 * 0.25 + out 500 * 4 = 1600 + 100 + 2000 = 3700 micro-USD
    expect(summary.totalsByCurrencyMicro.USD).toBe(5700 + 3700);
    // Independent expected micro-EUR:
    // child 2 (fixture/eu-model-v1): uncached 800 * 1.5 + cached 200 * 0.3 + out 250 * 5 = 1200 + 60 + 1250 = 2510 micro-EUR
    expect(summary.totalsByCurrencyMicro.EUR).toBe(2510);

    // Reconcile directly with Card 67 TeamBudgetLedger (no double-counting)
    const recon = reconcileLedgerWithTeamBudget(summary, teamBudget.getSnapshot());
    expect(recon.reconciled).toBe(true);
    expect(recon.missingInLedger).toEqual([]);
    expect(recon.ledgerChildTokens).toBe(2500 + 1250);
  });

  test("N75B: Missing rate, dropped stream without usage, stale correction never fabricate $0; Anthropic cached input is not double-counted; wsB isolated from wsA", () => {
    const ownerId = "owner-n75";

    // Anthropic additive normalization check (uncached 500 + cache_read 300 -> total 800, cached 300)
    const anthropicNorm = normalizeProviderUsage({ input_tokens: 500, cache_read_input_tokens: 300, output_tokens: 100 });
    expect(anthropicNorm).toEqual({
      inputTokens: 800,
      cachedInputTokens: 300,
      outputTokens: 100,
      cacheHit: true,
      cachedInputInclusive: true,
    });

    // 1. Unknown model rate -> unknown_rate (null cost, NEVER 0)
    recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId: "task-b", baseDataDir: dataDir },
      requestId: "req-unknown-rate",
      attempt: 1,
      modelRequested: "custom/unpriced-model",
      modelActual: "custom/unpriced-model",
      rawUsage: { prompt_tokens: 500, completion_tokens: 200 },
      waitMs: 10,
      activeMs: 50,
      taskSucceeded: true,
    });

    // 2. Dropped stream before final usage -> partial_usage (null cost, NEVER 0)
    recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId: "task-b", baseDataDir: dataDir },
      requestId: "req-dropped-stream",
      attempt: 1,
      modelRequested: "fixture/planner-v1",
      modelActual: "fixture/planner-v1",
      fallbackReason: "stream_dropped",
      rawUsage: null,
      waitMs: 25,
      activeMs: 15,
      taskSucceeded: false,
    });

    // 3. Revision 2 then stale revision 1 correction -> stale ignored
    recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId: "task-b", baseDataDir: dataDir },
      requestId: "req-rev-guard",
      attempt: 1,
      modelRequested: "fixture/executor-v1",
      modelActual: "fixture/executor-v1",
      rawUsage: { prompt_tokens: 1000, completion_tokens: 500 },
      waitMs: 10,
      activeMs: 20,
      revision: 2,
      taskSucceeded: true,
    });
    const stale = recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId: "task-b", baseDataDir: dataDir },
      requestId: "req-rev-guard",
      attempt: 1,
      modelRequested: "fixture/executor-v1",
      modelActual: "fixture/executor-v1",
      rawUsage: { prompt_tokens: 0, completion_tokens: 0 },
      waitMs: 10,
      activeMs: 20,
      revision: 1,
      isCorrection: true,
      taskSucceeded: true,
    });
    expect(stale.action).toBe("duplicate_ignored");

    // 4. Workspace B record must NEVER leak into Workspace A
    recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsB, taskId: "task-ws-b", baseDataDir: dataDir },
      requestId: "req-ws-b-only",
      attempt: 1,
      modelRequested: "fixture/planner-v1",
      modelActual: "fixture/planner-v1",
      rawUsage: { prompt_tokens: 5000, completion_tokens: 5000 },
      waitMs: 10,
      activeMs: 20,
      taskSucceeded: true,
    });

    const summaryA = getWorkspaceUsageSummary({
      ownerId,
      workspaceRoot: wsA,
      pricingTable: DEFAULT_FIXTURE_PRICING_TABLE,
      baseDataDir: dataDir,
    });
    expect(summaryA.rows.map((r) => r.requestId)).not.toContain("req-ws-b-only");
    const unknownRow = summaryA.rows.find((r) => r.requestId === "req-unknown-rate")!;
    expect(unknownRow.costStatus).toBe("unknown_rate");
    expect(unknownRow.costMicro).toBeNull();

    const droppedRow = summaryA.rows.find((r) => r.requestId === "req-dropped-stream")!;
    expect(droppedRow.costStatus).toBe("partial_usage");
    expect(droppedRow.costMicro).toBeNull();

    // Only req-rev-guard contributes exact USD (1000 * 1 + 500 * 4 = 3000 micro-USD)
    expect(summaryA.totalsByCurrencyMicro.USD).toBe(3000);
  });

  test("N75C: Replaying terminal event after reconnect keeps 1 row; newer revision correction updates total once after DB reopen", () => {
    const ownerId = "owner-n75";
    const reqId = "req-n75c-idemp";

    const first = recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId: "task-c", baseDataDir: dataDir },
      requestId: reqId,
      attempt: 1,
      modelRequested: "fixture/executor-v1",
      modelActual: "fixture/executor-v1",
      rawUsage: { prompt_tokens: 1000, completion_tokens: 250 },
      waitMs: 15,
      activeMs: 35,
      revision: 1,
      taskSucceeded: true,
    });
    expect(first.action).toBe("inserted");

    // Reopen DB (reconnect) and replay exact same terminal event
    closeWorkforceDb(dataDir);
    const replay = recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId: "task-c", baseDataDir: dataDir },
      requestId: reqId,
      attempt: 1,
      modelRequested: "fixture/executor-v1",
      modelActual: "fixture/executor-v1",
      rawUsage: { prompt_tokens: 1000, completion_tokens: 250 },
      waitMs: 15,
      activeMs: 35,
      revision: 1,
      taskSucceeded: true,
    });
    expect(replay.action).toBe("duplicate_ignored");

    // Apply newer revision correction (prompt_tokens revised to 1500, completion_tokens to 500 -> 1500*1 + 500*4 = 3500 micro-USD)
    const corrected = recordProviderUsageFromCall({
      ctx: { ownerId, workspaceRoot: wsA, taskId: "task-c", baseDataDir: dataDir },
      requestId: reqId,
      attempt: 1,
      modelRequested: "fixture/executor-v1",
      modelActual: "fixture/executor-v1",
      rawUsage: { prompt_tokens: 1500, completion_tokens: 500 },
      waitMs: 15,
      activeMs: 35,
      revision: 2,
      isCorrection: true,
      taskSucceeded: true,
    });
    expect(corrected.action).toBe("corrected");

    // Reopen DB and verify exactly 1 row in SQLite and corrected total
    closeWorkforceDb(dataDir);
    const db = openWorkforceDb(dataDir);
    const countRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM usage_ledger_records WHERE request_id = ?")
      .get(reqId) as { cnt: number };
    expect(Number(countRow.cnt)).toBe(1);

    const summary = getWorkspaceUsageSummary({ ownerId, workspaceRoot: wsA, baseDataDir: dataDir });
    expect(summary.totalLogicalRequests).toBe(1);
    expect(summary.totalsByCurrencyMicro.USD).toBe(3500);
  });
});
