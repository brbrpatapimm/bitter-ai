import type OpenAI from "openai";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";
import { extractMustKeepFacts, formatMustKeepBlock } from "@/lib/compactor/must-keep";

type ChatMsg = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type ChatTool = OpenAI.Chat.Completions.ChatCompletionTool;

/**
 * Conservative estimator (3.5 chars/token + per-message framing overhead) so
 * fitted payloads remain safely within real provider tokenizers.
 */
export const REQUEST_BUDGET_CHARS_PER_TOKEN = 3.5;
export const REQUEST_MESSAGE_FRAMING_TOKENS = 6;
export const REQUEST_PROTOCOL_OVERHEAD_TOKENS = 128;

export class ContextBudgetExceededError extends Error {
  readonly code = "CONTEXT_BUDGET_EXCEEDED";
  readonly model: string;
  readonly contextWindow: number;
  readonly requiredTokens: number;
  readonly availableTokens: number;

  constructor(params: {
    model: string;
    contextWindow: number;
    requiredTokens: number;
    availableTokens: number;
    reservedOutputTokens: number;
    reservedToolTokens: number;
  }) {
    super(
      `Context budget exceeded for model "${params.model}": mandatory instructions and active constraints (~${params.requiredTokens} est. tokens) exceed available message budget (~${params.availableTokens} est. tokens; window=${params.contextWindow}, outputReserve=${params.reservedOutputTokens}, toolReserve=${params.reservedToolTokens}, overhead=${REQUEST_PROTOCOL_OVERHEAD_TOKENS}).`
    );
    this.name = "ContextBudgetExceededError";
    this.model = params.model;
    this.contextWindow = params.contextWindow;
    this.requiredTokens = params.requiredTokens;
    this.availableTokens = params.availableTokens;
  }
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / REQUEST_BUDGET_CHARS_PER_TOKEN);
}

export function estimateMessageTokens(msg: ChatMsg): number {
  let chars = 0;
  if (typeof msg.content === "string") {
    chars += msg.content.length;
  } else if (Array.isArray(msg.content)) {
    chars += JSON.stringify(msg.content).length;
  }
  if ("tool_calls" in msg && Array.isArray(msg.tool_calls)) {
    chars += JSON.stringify(msg.tool_calls).length;
  }
  return estimateTextTokens("x".repeat(chars)) + REQUEST_MESSAGE_FRAMING_TOKENS;
}

export function estimateMessagesTokens(messages: ChatMsg[]): number {
  let total = 0;
  for (const msg of messages) total += estimateMessageTokens(msg);
  return total;
}

export function estimateToolsTokens(tools?: ChatTool[]): number {
  if (!tools || tools.length === 0) return 0;
  return estimateTextTokens(JSON.stringify(tools));
}

export function computeModelMessageBudget(params: {
  contextWindow: number;
  tools?: ChatTool[];
}): {
  contextWindow: number;
  reservedOutputTokens: number;
  reservedToolTokens: number;
  overheadTokens: number;
  availableMessageTokens: number;
} {
  const contextWindow = Math.max(256, Math.floor(params.contextWindow));
  const reservedOutputTokens = Math.min(4096, Math.max(256, Math.floor(contextWindow * 0.25)));
  const reservedToolTokens = estimateToolsTokens(params.tools);
  const overheadTokens = REQUEST_PROTOCOL_OVERHEAD_TOKENS;
  const availableMessageTokens = Math.max(
    0,
    contextWindow - reservedOutputTokens - reservedToolTokens - overheadTokens
  );
  return {
    contextWindow,
    reservedOutputTokens,
    reservedToolTokens,
    overheadTokens,
    availableMessageTokens,
  };
}

function findLastUserIndex(messages: ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return i;
  }
  return -1;
}

function collectFittingMiddleMessages(
  messages: ChatMsg[],
  startIdx: number,
  endIdx: number,
  maxTokens: number
): ChatMsg[] {
  let remainingTokens = maxTokens;
  const keptMiddle: ChatMsg[] = [];
  for (let i = endIdx - 1; i >= startIdx; i--) {
    const candidate = messages[i];
    if (candidate.role === "tool") continue;
    const hasToolCalls =
      candidate.role === "assistant" &&
      "tool_calls" in candidate &&
      Array.isArray(candidate.tool_calls) &&
      candidate.tool_calls.length > 0;
    if (hasToolCalls) continue;
    const cost = estimateMessageTokens(candidate);
    if (cost > remainingTokens) break;
    keptMiddle.unshift(candidate);
    remainingTokens -= cost;
  }
  return keptMiddle;
}

/**
 * Rebuilds a non-mutated message array that fits strictly within `contextWindow`
 * after reserving output, tool schema, and framing overhead. Never drops active
 * must-keep constraints; throws ContextBudgetExceededError if mandatory content
 * cannot fit.
 */
export function fitMessagesToModelBudget(params: {
  model: string;
  messages: ChatMsg[];
  contextWindow?: number;
  tools?: ChatTool[];
}): {
  messages: ChatMsg[];
  trimmed: boolean;
  estimatedTokens: number;
  availableMessageTokens: number | null;
} {
  if (!params.contextWindow || !Number.isFinite(params.contextWindow) || params.contextWindow <= 0) {
    return {
      messages: params.messages,
      trimmed: false,
      estimatedTokens: estimateMessagesTokens(params.messages),
      availableMessageTokens: null,
    };
  }

  const budget = computeModelMessageBudget({
    contextWindow: params.contextWindow,
    tools: params.tools,
  });
  const currentTokens = estimateMessagesTokens(params.messages);
  if (currentTokens <= budget.availableMessageTokens) {
    return {
      messages: params.messages,
      trimmed: false,
      estimatedTokens: currentTokens,
      availableMessageTokens: budget.availableMessageTokens,
    };
  }

  const systemHead: ChatMsg[] =
    params.messages[0]?.role === "system" ? [params.messages[0]] : [];
  const lastUserIdx = findLastUserIndex(params.messages);
  const tailUser: ChatMsg[] =
    lastUserIdx >= systemHead.length ? [params.messages[lastUserIdx]] : [];

  const facts = extractMustKeepFacts(params.messages as unknown as ChatCompressionMessage[]);
  const mustKeepBlock = formatMustKeepBlock(facts);
  const systemText = typeof systemHead[0]?.content === "string" ? systemHead[0].content : "";
  const mustKeepMsg: ChatMsg[] =
    mustKeepBlock && !systemText.includes(mustKeepBlock)
      ? [{ role: "system", content: mustKeepBlock }]
      : [];

  const mandatoryHead: ChatMsg[] = [...systemHead, ...mustKeepMsg];
  const mandatoryTokens = estimateMessagesTokens([...mandatoryHead, ...tailUser]);
  if (mandatoryTokens > budget.availableMessageTokens) {
    throw new ContextBudgetExceededError({
      model: params.model,
      contextWindow: budget.contextWindow,
      requiredTokens: mandatoryTokens,
      availableTokens: budget.availableMessageTokens,
      reservedOutputTokens: budget.reservedOutputTokens,
      reservedToolTokens: budget.reservedToolTokens,
    });
  }

  const noticeMsg: ChatMsg = {
    role: "system",
    content: `[Context budget: earlier history omitted to fit model "${params.model}" (${budget.contextWindow} token window). Active constraints preserved.]`,
  };
  const noticeTokens = estimateMessageTokens(noticeMsg);
  const includeNotice = mandatoryTokens + noticeTokens <= budget.availableMessageTokens;
  const remainingTokens =
    budget.availableMessageTokens - mandatoryTokens - (includeNotice ? noticeTokens : 0);

  const middleEnd = lastUserIdx >= systemHead.length ? lastUserIdx : params.messages.length;
  const keptMiddle = collectFittingMiddleMessages(
    params.messages,
    systemHead.length,
    middleEnd,
    remainingTokens
  );

  const fitted: ChatMsg[] = [
    ...mandatoryHead,
    ...(includeNotice ? [noticeMsg] : []),
    ...keptMiddle,
    ...tailUser,
  ];
  const finalTokens = estimateMessagesTokens(fitted);
  if (finalTokens > budget.availableMessageTokens) {
    throw new ContextBudgetExceededError({
      model: params.model,
      contextWindow: budget.contextWindow,
      requiredTokens: finalTokens,
      availableTokens: budget.availableMessageTokens,
      reservedOutputTokens: budget.reservedOutputTokens,
      reservedToolTokens: budget.reservedToolTokens,
    });
  }

  return {
    messages: fitted,
    trimmed: true,
    estimatedTokens: finalTokens,
    availableMessageTokens: budget.availableMessageTokens,
  };
}
