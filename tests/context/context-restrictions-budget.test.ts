import { expect, it, vi } from "vitest";
import { createModelRequestBuilder } from "@/lib/chat/model-request-builder";
import {
  ContextBudgetExceededError,
  computeModelMessageBudget,
  estimateMessagesTokens,
  estimateToolsTokens,
} from "@/lib/chat/request-budget";
import { semanticCompactConversationHistory } from "@/lib/compactor/semantic-compact";

vi.mock("@/lib/llm", () => ({ getClientForModel: (id: string) => ({ upstreamModel: id }) }));

async function compact(instructions: string[]) {
  const turns = [...instructions, ...Array.from({ length: 10 }, (_, i) => `Lanjutkan modul ${i}`)];
  const result = await semanticCompactConversationHistory(
    [
      { role: "system" as const, content: "Base instructions." },
      ...turns.flatMap((content) => [
        { role: "user" as const, content },
        { role: "assistant" as const, content: "OK" },
      ]),
    ],
    { force: true }
  );
  expect(result.compacted).toBe(true);
  return JSON.stringify(result.messages);
}

it("C1 keeps every active restriction when there are seven or more", async () => {
  const files = Array.from({ length: 7 }, (_, i) => `protected${i}.ts`);
  const payload = await compact(files.map((file) => `Jangan edit ${file}.`));
  expect(files.filter((file) => !payload.includes(file))).toEqual([]);
});

it("C2 lifting one path keeps the other path with the same basename protected", async () => {
  const payload = await compact([
    "Jangan edit src/config.ts.",
    "Jangan edit test/config.ts.",
    "Boleh edit test/config.ts sekarang.",
  ]);
  expect(payload).toContain("src/config.ts");
  expect(payload).not.toContain("[constraint] Jangan edit test/config.ts");
});

it("C2 handles same-suffix filenames, ambiguous basenames, and paths with spaces safely", async () => {
  // Same-suffix filename must not be lifted by bare suffix match
  const suffixPayload = await compact([
    "Jangan edit my-config.ts.",
    "Jangan edit config.ts.",
    "Boleh edit config.ts sekarang.",
  ]);
  expect(suffixPayload).toContain("my-config.ts");
  expect(suffixPayload).not.toContain("[constraint] Jangan edit config.ts.");

  // Ambiguous bare filename matching multiple protected paths keeps BOTH protected
  const ambigPayload = await compact([
    "Jangan edit src/config.ts.",
    "Jangan edit test/config.ts.",
    "Boleh edit config.ts sekarang.",
  ]);
  expect(ambigPayload).toContain("src/config.ts");
  expect(ambigPayload).toContain("test/config.ts");

  // Quoted and unquoted paths with spaces match full workspace-relative path
  const spacedPayload = await compact([
    'Jangan edit "my folder/app config.ts".',
    'Jangan edit "other folder/app config.ts".',
    'Boleh edit "other folder/app config.ts" sekarang.',
    "Jangan edit docs/my notes.ts.",
    "Jangan edit test/my notes.ts.",
    "Boleh edit test/my notes.ts sekarang.",
  ]);
  expect(spacedPayload).toContain("my folder/app config.ts");
  expect(spacedPayload).not.toContain('[constraint] Jangan edit "other folder/app config.ts"');
  expect(spacedPayload).toContain("docs/my notes.ts");
  expect(spacedPayload).not.toContain("[constraint] Jangan edit test/my notes.ts");
});

it("C3 rebuilds a budget-compliant request per model without mutating original history and accounts for tool overhead", () => {
  const largeText = Array.from({ length: 12000 }, (_, i) => `item ${i}`).join("\n");
  const sampleTools = [
    {
      type: "function" as const,
      function: {
        name: "read_file",
        description: "Read a workspace file safely with line range bounds.",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    },
  ];
  const { buildReqPayload } = createModelRequestBuilder({
    chatMessages: [
      { role: "system", content: "Keep the active instructions." },
      { role: "user", content: "Read the notes" },
      { role: "assistant", content: largeText },
      { role: "user", content: "Continue" },
    ],
    liveCatalogById: new Map([
      ["big", { contextWindow: 200000, supportsTools: false }],
      ["small", { contextWindow: 4096, supportsTools: true }],
    ]),
    stepProgress: {},
    turnProgress: {},
    toolTurn: {},
    loadedLazyMcpTools: new Map(),
    agentTools: sampleTools,
    message: "Continue",
    recentContextText: "",
  } as never);

  const first = buildReqPayload("big");
  const firstJson = JSON.stringify(first.messages);
  expect(firstJson).toContain("item 11999");

  const next = buildReqPayload("small");
  expect(JSON.stringify(next.messages) === firstJson).toBe(false);

  // Verify final payload strictly fits within the documented model token budget
  const budget = computeModelMessageBudget({ contextWindow: 4096, tools: next.tools });
  const msgTokens = estimateMessagesTokens(next.messages);
  const toolTokens = estimateToolsTokens(next.tools);
  expect(msgTokens).toBeLessThanOrEqual(budget.availableMessageTokens);
  expect(msgTokens + toolTokens + budget.reservedOutputTokens + budget.overheadTokens).toBeLessThanOrEqual(4096);

  // Original chatMessages was never mutated; retrying a big model still sees full history
  expect(JSON.stringify(buildReqPayload("big").messages)).toContain("item 11999");
});

it("C1+C3 stops with ContextBudgetExceededError rather than dropping mandatory active constraints on a tiny window", () => {
  const restrictions = Array.from(
    { length: 10 },
    (_, i) => `Jangan edit services/module_${i}/critical_guard_${i}.ts dalam kondisi apapun.`
  );
  const { buildReqPayload } = createModelRequestBuilder({
    chatMessages: [
      { role: "system", content: "Base system prompt." },
      ...restrictions.flatMap((text) => [
        { role: "user" as const, content: text },
        { role: "assistant" as const, content: "OK" },
      ]),
      { role: "user", content: "Continue" },
    ],
    liveCatalogById: new Map([["tiny", { contextWindow: 400, supportsTools: false }]]),
    stepProgress: {},
    turnProgress: {},
    toolTurn: {},
    loadedLazyMcpTools: new Map(),
    agentTools: [],
  } as never);

  expect(() => buildReqPayload("tiny")).toThrow(ContextBudgetExceededError);
  expect(() => buildReqPayload("tiny")).toThrow(/context budget exceeded/i);
});

it("C1+C2+C3 preserves all active constraints across double compaction and smaller-model failover", async () => {
  const initialMessages = [
    { role: "system" as const, content: "Base instructions." },
    ...Array.from({ length: 7 }, (_, i) => [
      { role: "user" as const, content: `Jangan edit src/protected${i}.ts.` },
      { role: "assistant" as const, content: "Noted." },
    ]).flat(),
    { role: "user" as const, content: "Jangan edit test/protected0.ts." },
    { role: "assistant" as const, content: "Noted." },
    { role: "user" as const, content: "Boleh edit test/protected0.ts sekarang." },
    { role: "assistant" as const, content: "Lifted." },
    ...Array.from({ length: 10 }, (_, i) => [
      { role: "user" as const, content: `Step ${i}: ${"detail ".repeat(400)}` },
      { role: "assistant" as const, content: `Done step ${i}: ${"output ".repeat(400)}` },
    ]).flat(),
  ];

  const pass1 = await semanticCompactConversationHistory(initialMessages, {
    force: true,
    keepRecentGroups: 3,
  });
  expect(pass1.compacted).toBe(true);

  const pass2 = await semanticCompactConversationHistory(
    [
      ...pass1.messages,
      { role: "user", content: "Extra turn 1: " + "bulk ".repeat(600) },
      { role: "assistant", content: "Extra ack 1: " + "reply ".repeat(600) },
      { role: "user", content: "Continue final verification" },
    ],
    { force: true, keepRecentGroups: 2 }
  );
  expect(pass2.compacted).toBe(true);

  const { buildReqPayload } = createModelRequestBuilder({
    chatMessages: pass2.messages,
    liveCatalogById: new Map([["small-fallback", { contextWindow: 4096, supportsTools: false }]]),
    stepProgress: {},
    turnProgress: {},
    toolTurn: {},
    loadedLazyMcpTools: new Map(),
    agentTools: [],
  } as never);

  const failoverReq = buildReqPayload("small-fallback");
  const budget = computeModelMessageBudget({ contextWindow: 4096 });
  const finalTokens = estimateMessagesTokens(failoverReq.messages);
  expect(finalTokens).toBeLessThanOrEqual(budget.availableMessageTokens);

  const finalJson = JSON.stringify(failoverReq.messages);
  for (let i = 0; i < 7; i++) {
    expect(finalJson).toContain(`src/protected${i}.ts`);
  }
  expect(finalJson).not.toContain("[constraint] Jangan edit test/protected0.ts");
});
