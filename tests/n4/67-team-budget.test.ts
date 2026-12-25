import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type OpenAI from "openai";
import type { AvailableModel } from "@/lib/models";
import { createTeamBudgetLedger, runParallelSubagents, TeamBudgetLedger } from "@/lib/subagents";
import { callSubagentModel } from "@/lib/subagents/model-caller";
import { estimateMessagesTokens, fitMessagesToModelBudget } from "@/lib/chat/request-budget";

interface RecordedProviderCall {
  model: string;
  maxTokens: number;
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  toolNames: string[];
  estimatedInputTokens: number;
}

const providerCalls: RecordedProviderCall[] = [];
let providerHandler: (
  model: string,
  req: {
    model: string;
    messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
    tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
    max_tokens?: number;
  },
  opts?: { signal?: AbortSignal }
) => Promise<{
  choices: Array<{ message: OpenAI.Chat.Completions.ChatCompletionMessage }>;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}>;

vi.mock("@/lib/llm", () => ({
  getClientForModel: (id: string) => ({
    upstreamModel: id,
    client: {
      chat: {
        completions: {
          create: async (
            req: {
              model: string;
              messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
              tools?: OpenAI.Chat.Completions.ChatCompletionTool[];
              max_tokens?: number;
            },
            opts?: { signal?: AbortSignal }
          ) => {
            const toolNames = (req.tools ?? [])
              .filter((t): t is OpenAI.Chat.Completions.ChatCompletionTool & { type: "function" } => t.type === "function")
              .map((t) => t.function.name);
            providerCalls.push({
              model: req.model,
              maxTokens: req.max_tokens ?? 0,
              messages: req.messages,
              toolNames,
              estimatedInputTokens: estimateMessagesTokens(req.messages),
            });
            return providerHandler(id, req, opts);
          },
        },
      },
    },
  }),
  isRateLimitOrRetryableError: () => ({ retryable: true, status: 429 }),
  isModelOnCooldown: () => false,
  markModelTemporarilyUnavailable: () => undefined,
}));

const tmpDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

beforeEach(() => {
  providerCalls.length = 0;
  providerHandler = async (model) => ({
    choices: [{ message: { role: "assistant", content: `Completed by ${model}`, refusal: null } }],
    usage: { prompt_tokens: 400, completion_tokens: 200, total_tokens: 600 },
  });
});

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Card 67 Â· Parent team budget reservation across child dispatch (N67Aâ€“N67C / Q01, Q07)", () => {
  it("N67A: reserves 2,000 synthesis + 1,000 verification from 12,000 total before dispatching 3 equal children (<= 9,000 child pool), blocks zero-allowance dispatch, and keeps parent phases funded without double-counting", async () => {
    const wsDir = makeTempDir("bitter-n67a-");
    const persistPath = path.join(wsDir, "team-budget.json");
    const ledger = createTeamBudgetLedger({
      rootRunId: "root-n67a",
      totalTokens: 12_000,
      synthesisReserveTokens: 2_000,
      verificationReserveTokens: 1_000,
      totalCostUsd: 1.2,
      parentCostReserveUsd: 0.3,
      persistPath,
    });

    const liveModels: AvailableModel[] = [
      {
        id: "fixture::fast-child",
        name: "Fixture Fast Child",
        available: true,
        supportsTools: true,
        contextWindow: 32_000,
        executionStatus: "ready",
      },
    ];

    const ac = new AbortController();
    const results = await runParallelSubagents({
      tasks: [
        { role: "Scout A", prompt: "Inspect module A" },
        { role: "Scout B", prompt: "Inspect module B" },
        { role: "Scout C", prompt: "Inspect module C" },
      ],
      modelChain: ["fixture::fast-child"],
      liveModels,
      canUseLocalFs: true,
      localCwd: wsDir,
      allowMutations: false,
      teamBudget: ledger,
      fileMap: new Map(),
      signal: ac.signal,
      maxSteps: 2,
    });

    expect(results).toHaveLength(3);
    expect(results.every((r) => r.status === "done")).toBe(true);
    expect(providerCalls).toHaveLength(3);

    // Every child reservation and provider max_tokens must respect <= 3,000/child (total <= 9,000)
    const snapAfterChildren = ledger.getSnapshot();
    const totalChildReserved = snapAfterChildren.reservations.reduce((s, r) => s + r.reservedTokens, 0);
    expect(totalChildReserved).toBeLessThanOrEqual(9_000);
    for (const r of snapAfterChildren.reservations) {
      expect(r.reservedTokens).toBeLessThanOrEqual(3_000);
      expect(r.status).toBe("reconciled");
    }
    for (const call of providerCalls) {
      expect(call.maxTokens).toBeGreaterThan(0);
      expect(call.maxTokens).toBeLessThanOrEqual(3_000);
    }

    // Separate measurements recorded with zero double counting (3 unique requests * 600 = 1800)
    expect(snapAfterChildren.usageRecords).toHaveLength(3);
    expect(snapAfterChildren.spentInputTokens).toBe(1_200);
    expect(snapAfterChildren.spentOutputTokens).toBe(600);
    expect(snapAfterChildren.spentChildTokens).toBe(1_800);
    // Re-recording the same publicRequestId from parent receipt must NOT double-count
    const dup = ledger.recordUsage({
      publicRequestId: snapAfterChildren.usageRecords[0].publicRequestId,
      inputTokens: 400,
      outputTokens: 200,
      source: "measured",
    });
    expect(dup.applied).toBe(false);
    expect(ledger.getSnapshot().spentChildTokens).toBe(1_800);

    // Parent synthesis (2,000) and verification (1,000) reserves remain intact and usable
    expect(snapAfterChildren.availableSynthesisTokens).toBe(2_000);
    expect(snapAfterChildren.availableVerificationTokens).toBe(1_000);
    const synth = ledger.consumeParentPhase({
      phase: "synthesis",
      publicRequestId: "parent-synth-1",
      inputTokens: 1_200,
      outputTokens: 500,
      costUsd: 0.1,
      durationMs: 42,
    });
    const verify = ledger.consumeParentPhase({
      phase: "verification",
      publicRequestId: "parent-verify-1",
      inputTokens: 600,
      outputTokens: 300,
      costUsd: 0.05,
      durationMs: 28,
    });
    expect(synth.remainingPhaseReserve).toBe(300);
    expect(verify.remainingPhaseReserve).toBe(100);

    // Zero-allowance control: when total <= parent reserves, ZERO provider calls are dispatched
    providerCalls.length = 0;
    const exhaustedLedger = createTeamBudgetLedger({
      rootRunId: "root-n67a-exhausted",
      totalTokens: 3_000,
      synthesisReserveTokens: 2_000,
      verificationReserveTokens: 1_000,
    });
    const blockedRes = await runParallelSubagents({
      tasks: [{ role: "Blocked Child", prompt: "Should never call provider" }],
      modelChain: ["fixture::fast-child"],
      canUseLocalFs: true,
      localCwd: wsDir,
      allowMutations: false,
      teamBudget: exhaustedLedger,
      fileMap: new Map(),
      signal: ac.signal,
    });
    expect(blockedRes[0].status).toBe("failed");
    expect(blockedRes[0].error).toMatch(/insufficient/i);
    expect(providerCalls).toHaveLength(0);
  });

  it("N67B: smaller-context failover clamps max_tokens within model capacity, preserves latest restriction across 2 compactions, refuses silent pinned-model switch, and blocks writes in Plan mode", async () => {
    const wsDir = makeTempDir("bitter-n67b-");
    const targetFile = path.join(wsDir, "src", "payment.ts");
    fs.mkdirSync(path.dirname(targetFile), { recursive: true });
    fs.writeFileSync(targetFile, "export const charge = () => 1;\n", "utf8");

    const ledger = createTeamBudgetLedger({
      rootRunId: "root-n67b",
      totalTokens: 16_000,
      synthesisReserveTokens: 2_000,
      verificationReserveTokens: 1_000,
      isPlanMode: true,
    });

    // 1. Failover from primary (fails 429) -> smaller target model (4096 contextWindow)
    let firstAttempt = true;
    providerHandler = async (model) => {
      if (model === "fixture::big-primary" && firstAttempt) {
        firstAttempt = false;
        throw new Error("429 Too Many Requests");
      }
      return {
        choices: [{ message: { role: "assistant", content: "Plan-only inspection complete.", refusal: null } }],
        usage: { prompt_tokens: 900, completion_tokens: 150, total_tokens: 1050 },
      };
    };

    const bigHistory: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
      { role: "system", content: "ACTIVE_RESTRICTION: NEVER edit src/payment.ts. Keep billing untouched." },
      { role: "user", content: "Old turn 1" },
      { role: "assistant", content: "Verbose legacy analysis. ".repeat(1200) },
      { role: "user", content: "Old turn 2" },
      { role: "assistant", content: "More verbose context. ".repeat(1200) },
      { role: "user", content: "Now inspect parser and keep latest restriction." },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_n67b",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"src/payment.ts"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "call_n67b", content: '{"ok":true,"content":"PAYMENT_GUARD_67B"}' },
    ];

    // Two compaction passes targeting the smaller 4,096 context window
    const compact1 = fitMessagesToModelBudget({
      model: "fixture::small-fallback",
      messages: bigHistory,
      contextWindow: 4_096,
      supportsTools: true,
      requestedMaxOutputTokens: 2_048,
    });
    const compact2 = fitMessagesToModelBudget({
      model: "fixture::small-fallback",
      messages: [
        ...compact1.messages,
        { role: "assistant", content: "Intermediate verbose log. ".repeat(400) },
        { role: "user", content: "Second compaction pass: verify payment guard stays active." },
      ],
      contextWindow: 4_096,
      supportsTools: true,
      requestedMaxOutputTokens: 2_048,
    });
    expect(compact2.trimmed).toBe(true);
    expect(JSON.stringify(compact2.messages)).toContain("NEVER edit src/payment.ts");
    expect(JSON.stringify(compact1.messages)).toContain("PAYMENT_GUARD_67B");

    const res = ledger.reserveChild({
      childId: "failover-child",
      requestedTokens: 6_000,
      modelRequested: "fixture::big-primary",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const ac = new AbortController();
    const reply = await callSubagentModel({
      modelChain: ["fixture::big-primary", "fixture::small-fallback"],
      messages: compact2.messages,
      tools: [],
      withTools: false,
      maxTokens: 6_000,
      contextWindowByModel: new Map([
        ["fixture::big-primary", 128_000],
        ["fixture::small-fallback", 4_096],
      ]),
      teamBudget: ledger,
      reservationId: res.reservation.reservationId,
      childId: "failover-child",
      perStepTimeoutMs: 5_000,
      signal: ac.signal,
      onModelUsed: () => undefined,
    });
    expect(reply.content).toContain("Plan-only inspection");

    const fallbackCall = providerCalls.find((c) => c.model === "fixture::small-fallback");
    expect(fallbackCall).toBeDefined();
    expect(fallbackCall!.estimatedInputTokens + fallbackCall!.maxTokens).toBeLessThanOrEqual(4_096);
    expect(JSON.stringify(fallbackCall!.messages)).toContain("NEVER edit src/payment.ts");
    expect(ledger.getSnapshot().usageRecords.at(-1)?.fallbackReason).toMatch(/Failover from fixture::big-primary/i);

    // 2. Plan mode MUST prevent writing tools and mutations even if allowWrite=true is requested
    providerCalls.length = 0;
    providerHandler = async () => ({
      choices: [
        {
          message: {
            role: "assistant",
            content: "Tried to inspect in plan mode",
            refusal: null,
          },
        },
      ],
      usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
    });
    const planRes = await runParallelSubagents({
      tasks: [{ role: "Coder", preset: "coder", allowWrite: true, prompt: "Modify src/payment.ts" }],
      modelChain: ["fixture::small-fallback"],
      liveModels: [
        { id: "fixture::small-fallback", name: "Small", available: true, supportsTools: true, contextWindow: 4_096 },
      ],
      canUseLocalFs: true,
      localCwd: wsDir,
      allowMutations: true,
      isPlanMode: true,
      teamBudget: ledger,
      fileMap: new Map(),
      signal: ac.signal,
    });
    expect(planRes[0].status).toBe("done");
    expect(providerCalls[0].toolNames).not.toContain("edit_file");
    expect(providerCalls[0].toolNames).not.toContain("write_file");
    expect(fs.readFileSync(targetFile, "utf8")).toBe("export const charge = () => 1;\n");

    // 3. Pinned user model MUST NOT silently switch on error
    providerCalls.length = 0;
    providerHandler = async () => {
      throw new Error("503 Pinned upstream down");
    };
    const pinnedRes = await runParallelSubagents({
      tasks: [{ role: "Pinned Worker", prompt: "Use pinned model only" }],
      modelChain: ["fixture::pinned-model", "fixture::silent-backup"],
      pinnedModel: "fixture::pinned-model",
      canUseLocalFs: true,
      localCwd: wsDir,
      allowMutations: false,
      fileMap: new Map(),
      signal: ac.signal,
    });
    expect(pinnedRes[0].status).toBe("failed");
    expect(pinnedRes[0].lastAttemptedModel).toBe("fixture::pinned-model");
    expect(pinnedRes[0].modelUsed).toBeUndefined();
    expect(pinnedRes[0].error).toMatch(/silent provider fallback is blocked/i);
    expect(providerCalls.map((c) => c.model)).toEqual(["fixture::pinned-model"]);
  });

  it("does not manufacture a completed review when both the response and synthesis are blank", async () => {
    providerHandler = async () => ({
      choices: [{ message: { role: "assistant", content: "   ", refusal: null } }],
    });
    const [review] = await runParallelSubagents({
      tasks: [{ role: "Reviewer", prompt: "Inspect the patch" }],
      modelChain: ["fixture::empty"],
      canUseLocalFs: true,
      localCwd: makeTempDir("bitter-empty-review-"),
      allowMutations: false,
      fileMap: new Map(),
      signal: new AbortController().signal,
    });
    expect(review.status).toBe("failed");
    expect(review.error).toMatch(/empty report/i);
    expect(providerCalls).toHaveLength(2);
  });

  it("N67C: Stop during two active children + late usage after reopen closes reservations once without refunding spent tokens on retry", async () => {
    const wsDir = makeTempDir("bitter-n67c-");
    const persistPath = path.join(wsDir, "budget-n67c.json");
    const ledger = createTeamBudgetLedger({
      rootRunId: "root-n67c",
      totalTokens: 10_000,
      synthesisReserveTokens: 2_000,
      verificationReserveTokens: 1_000,
      persistPath,
    });

    // Two active child reservations (child budget pool = 7,000 -> 3,500 each)
    const r1 = ledger.reserveChild({ childId: "child-1", requestedTokens: 3_500, publicRequestId: "req-c1" });
    const r2 = ledger.reserveChild({ childId: "child-2", requestedTokens: 3_500, publicRequestId: "req-c2" });
    expect(r1.ok && r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;

    // Child 1 already spent 1,200 tokens before Stop; Child 2 was mid-flight (unknown usage) when Stop fired
    ledger.recordUsage({
      reservationId: r1.reservation.reservationId,
      childId: "child-1",
      publicRequestId: "req-c1",
      inputTokens: 800,
      outputTokens: 400,
      source: "measured",
    });
    ledger.markReservationUnknown(r2.reservation.reservationId, "Stopped while request in-flight");

    // Before reconciling unknown child-2 usage, borrowing new child space MUST be blocked
    const blockedWhileUnknown = ledger.planDispatch({ requestedChildren: 1 });
    expect(blockedWhileUnknown.ok).toBe(false);
    expect(blockedWhileUnknown.blockedReason).toMatch(/unknown/i);

    // Simulate process restart / reopen from disk
    const reopened = TeamBudgetLedger.loadFromDisk(persistPath);
    expect(reopened).not.toBeNull();
    if (!reopened) return;

    // Dangling reserved child-1 closed once (released unused 2,300, kept 1,200 spent)
    const afterReopen = reopened.getSnapshot();
    const c1After = afterReopen.reservations.find((r) => r.childId === "child-1")!;
    expect(c1After.status).toBe("released");
    expect(afterReopen.spentChildTokens).toBe(1_200);

    // Late provider usage arrives for child-2 (1,800 tokens), then arrives a second time (duplicate)
    const late1 = reopened.reconcileLateUsage({
      reservationId: r2.reservation.reservationId,
      publicRequestId: "req-c2",
      inputTokens: 1_100,
      outputTokens: 700,
      durationMs: 90,
    });
    const lateDup = reopened.reconcileLateUsage({
      reservationId: r2.reservation.reservationId,
      publicRequestId: "req-c2",
      inputTokens: 1_100,
      outputTokens: 700,
      durationMs: 90,
    });
    expect(late1).toEqual({ reconciled: true, duplicate: false });
    expect(lateDup).toEqual({ reconciled: false, duplicate: true });

    // Total spent across child-1 (1,200) + late child-2 (1,800) = 3,000 permanently deducted;
    // retry/resume ONLY gets remaining 4,000 (7,000 - 3,000), NEVER regains the 3,000 spent!
    const snapFinal = reopened.getSnapshot();
    expect(snapFinal.spentChildTokens).toBe(3_000);
    expect(snapFinal.availableChildTokens).toBe(4_000);
    expect(snapFinal.availableSynthesisTokens).toBe(2_000);
    expect(snapFinal.availableVerificationTokens).toBe(1_000);

    const retryPlan = reopened.planDispatch({ requestedChildren: 2 });
    expect(retryPlan.ok).toBe(true);
    expect(retryPlan.childBudgetTotalTokens).toBe(4_000);
    expect(retryPlan.perChildTokens).toBe(2_000);
  });
});
