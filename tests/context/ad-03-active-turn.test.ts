import { expect, it, vi } from "vitest";
import { createModelRequestBuilder } from "@/lib/chat/model-request-builder";
import {
  ContextBudgetExceededError,
  computeModelMessageBudget,
  estimateMessagesTokens,
  estimateToolsTokens,
  fitMessagesToModelBudget,
} from "@/lib/chat/request-budget";

vi.mock("@/lib/llm", () => ({ getClientForModel: (id: string) => ({ upstreamModel: id }) }));

const readTool = {
  type: "function" as const,
  function: {
    name: "read_file",
    description: "Read a file safely from the active workspace.",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
};

it("A1 keeps the latest completed tool pair on small-model failover and never mutates source across big->small->big", () => {
  const tail = [
    { role: "user" as const, content: "Read the module version before proceeding." },
    {
      role: "assistant" as const,
      content: null,
      tool_calls: [
        {
          type: "function" as const,
          id: "call1",
          function: { name: "read_file", arguments: '{"path":"version.txt"}' },
        },
      ],
    },
    { role: "tool" as const, tool_call_id: "call1", content: '{"ok":true,"content":"BitterFixture-91"}' },
  ];
  const chatMessages = [
    { role: "system" as const, content: "Local test" },
    { role: "user" as const, content: "Review the old notes" },
    { role: "assistant" as const, content: "Older notes. ".repeat(3000) },
    ...tail,
  ];
  const snapshotBefore = JSON.stringify(chatMessages);

  const { buildReqPayload } = createModelRequestBuilder({
    chatMessages,
    liveCatalogById: new Map([
      ["big", { contextWindow: 200000, supportsTools: true }],
      ["small", { contextWindow: 4096, supportsTools: true }],
    ]),
    stepProgress: {},
    turnProgress: {},
    toolTurn: {},
    loadedLazyMcpTools: new Map(),
    agentTools: [readTool],
    message: "Read the module version before proceeding.",
    recentContextText: "",
  } as never);

  const full = buildReqPayload("big");
  expect(JSON.stringify(full.messages)).toContain("BitterFixture-91");

  const small = buildReqPayload("small");
  const budget = computeModelMessageBudget({ contextWindow: 4096, tools: small.tools });
  expect(estimateMessagesTokens(full.messages.slice(-3))).toBeLessThan(budget.availableMessageTokens / 2);
  expect(estimateMessagesTokens(small.messages)).toBeLessThanOrEqual(budget.availableMessageTokens);
  expect(JSON.stringify(small.messages)).toContain("BitterFixture-91");
  expect(small.messages.slice(-2).map((m) => m.role)).toEqual(["assistant", "tool"]);

  // Retrying big model still gets full history and source array was never mutated
  const retryBig = buildReqPayload("big");
  expect(JSON.stringify(retryBig.messages)).toContain("Older notes.");
  expect(JSON.stringify(retryBig.messages)).toContain("BitterFixture-91");
  expect(JSON.stringify(chatMessages)).toBe(snapshotBefore);
});

it("preserves two parallel tool calls in declared order, deduplicates duplicate results, and strips orphans/incomplete calls", () => {
  const chatMessages = [
    { role: "system" as const, content: "System" },
    { role: "user" as const, content: "Old turn" },
    { role: "assistant" as const, content: "Long old reply. ".repeat(2000) },
    // Orphan tool row in old history must never survive
    { role: "tool" as const, tool_call_id: "orphan_99", content: "ORPHAN_DATA" },
    { role: "user" as const, content: "Read both config and version files." },
    {
      role: "assistant" as const,
      content: null,
      tool_calls: [
        { type: "function" as const, id: "call_a", function: { name: "read_file", arguments: '{"path":"a.txt"}' } },
        { type: "function" as const, id: "call_b", function: { name: "read_file", arguments: '{"path":"b.txt"}' } },
        { type: "function" as const, id: "call_pending", function: { name: "read_file", arguments: '{"path":"c.txt"}' } },
      ],
    },
    // Out-of-order + duplicate result for call_a, and call_pending has no result yet
    { role: "tool" as const, tool_call_id: "call_b", content: '{"ok":true,"content":"BETA_VALUE"}' },
    { role: "tool" as const, tool_call_id: "call_a", content: '{"ok":true,"content":"ALPHA_STALE"}' },
    { role: "tool" as const, tool_call_id: "call_a", content: '{"ok":true,"content":"ALPHA_FINAL"}' },
  ];

  const fitted = fitMessagesToModelBudget({
    model: "small",
    messages: chatMessages,
    contextWindow: 4096,
    tools: [readTool],
    supportsTools: true,
  });

  expect(fitted.tokenCountSource).toBe("estimated");
  const json = JSON.stringify(fitted.messages);
  expect(json).not.toContain("ORPHAN_DATA");
  expect(json).not.toContain("call_pending");
  expect(json).not.toContain("ALPHA_STALE");
  expect(json).toContain("ALPHA_FINAL");
  expect(json).toContain("BETA_VALUE");

  const toolTail = fitted.messages.slice(-3);
  expect(toolTail.map((m) => m.role)).toEqual(["assistant", "tool", "tool"]);
  expect((toolTail[1] as { tool_call_id?: string }).tool_call_id).toBe("call_a");
  expect((toolTail[2] as { tool_call_id?: string }).tool_call_id).toBe("call_b");
});

it("summarizes oversized active tool outputs by tool_call_id, handles non-tool models, accounts for schema cost, and blocks impossible sends", async () => {
  const hugeToolOutput = JSON.stringify({
    ok: true,
    path: "src/version.ts",
    content: "export const VERSION = '9.9.9';\n" + "// padding line\n".repeat(1200),
  });
  const messages = [
    { role: "system" as const, content: "System" },
    { role: "user" as const, content: "Inspect src/version.ts and report version." },
    {
      role: "assistant" as const,
      content: null,
      tool_calls: [
        { type: "function" as const, id: "call_huge", function: { name: "read_file", arguments: '{"path":"src/version.ts"}' } },
      ],
    },
    { role: "tool" as const, tool_call_id: "call_huge", content: hugeToolOutput },
  ];

  const { buildReqPayload } = createModelRequestBuilder({
    chatMessages: messages,
    liveCatalogById: new Map([
      ["small-tools", { contextWindow: 4096, supportsTools: true }],
      ["small-notools", { contextWindow: 4096, supportsTools: false }],
      ["impossible", { contextWindow: 300, supportsTools: true }],
    ]),
    stepProgress: {},
    turnProgress: {},
    toolTurn: {},
    loadedLazyMcpTools: new Map(),
    agentTools: [readTool],
    message: "Inspect src/version.ts",
    recentContextText: "",
  } as never);

  // Racing parallel payload builds stay isolated and budget-compliant
  const [withTools, withoutTools] = await Promise.all([
    Promise.resolve(buildReqPayload("small-tools")),
    Promise.resolve(buildReqPayload("small-notools")),
  ]);

  const toolsBudget = computeModelMessageBudget({ contextWindow: 4096, tools: withTools.tools });
  expect(estimateToolsTokens(withTools.tools)).toBeGreaterThan(0);
  expect(estimateMessagesTokens(withTools.messages)).toBeLessThanOrEqual(toolsBudget.availableMessageTokens);
  expect(withTools.messages.slice(-2).map((m) => m.role)).toEqual(["assistant", "tool"]);
  const compactedTool = JSON.parse(String(withTools.messages[withTools.messages.length - 1].content));
  expect(compactedTool).toMatchObject({
    compacted: true,
    tool_call_id: "call_huge",
    tool: "read_file",
    status: "ok",
    ref: "src/version.ts",
  });
  expect(compactedTool.excerpt).toContain("9.9.9");

  // Non-tool candidate flattens tool evidence cleanly without emitting role="tool"
  expect(withoutTools.messages.some((m) => m.role === "tool")).toBe(false);
  expect(JSON.stringify(withoutTools.messages)).toContain("call_huge");
  expect(JSON.stringify(withoutTools.messages)).toContain("9.9.9");

  // Simulated provider adapter is NEVER called when impossible budget fails before send
  const providerSendSpy = vi.fn();
  const sendToProvider = (model: string) => {
    const payload = buildReqPayload(model);
    providerSendSpy(payload);
    return payload;
  };
  expect(() => sendToProvider("impossible")).toThrow(ContextBudgetExceededError);
  expect(providerSendSpy).not.toHaveBeenCalled();
});
