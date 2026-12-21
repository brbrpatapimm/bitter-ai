import type OpenAI from "openai";
import type { ChatCompressionMessage } from "@/lib/bitter-guards";
import { extractMustKeepFacts, formatMustKeepBlock } from "@/lib/compactor/must-keep";
import {
  buildNormalizedTurnGroups,
  cloneChatMessage,
  compactActiveTurnToolOutputs,
  flattenToolGroupsForNonToolModel,
  type ChatMsg,
  type TurnMessageGroup,
} from "@/lib/chat/request-budget-turns";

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
  let attachmentTokens = 0;
  if (typeof msg.content === "string") {
    chars += msg.content.length;
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part && typeof part === "object" && "type" in part && part.type === "image_url") {
        attachmentTokens += 256;
      } else {
        chars += JSON.stringify(part).length;
      }
    }
  }
  if ("tool_calls" in msg && Array.isArray(msg.tool_calls)) {
    chars += JSON.stringify(msg.tool_calls).length;
  }
  return (
    Math.ceil(chars / REQUEST_BUDGET_CHARS_PER_TOKEN) +
    attachmentTokens +
    REQUEST_MESSAGE_FRAMING_TOKENS
  );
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

function collectFittingMiddleGroups(
  groups: TurnMessageGroup[],
  maxTokens: number,
  supportsTools: boolean
): ChatMsg[] {
  let remainingTokens = maxTokens;
  const keptBlocks: ChatMsg[][] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    const materialized = supportsTools
      ? group.messages.map(cloneChatMessage)
      : flattenToolGroupsForNonToolModel([group]);
    if (materialized.length === 0) continue;
    const cost = estimateMessagesTokens(materialized);
    if (cost > remainingTokens) continue;
    keptBlocks.unshift(materialized);
    remainingTokens -= cost;
  }
  return keptBlocks.flat();
}

function buildActiveTurnMessages(
  messages: ChatMsg[],
  activeStartIdx: number,
  supportsTools: boolean
): ChatMsg[] {
  if (activeStartIdx < 0 || activeStartIdx >= messages.length) return [];
  const activeSlice = messages.slice(activeStartIdx);
  const groups = buildNormalizedTurnGroups(activeSlice);
  return supportsTools
    ? groups.flatMap((g) => g.messages.map(cloneChatMessage))
    : flattenToolGroupsForNonToolModel(groups);
}

function shrinkActiveTurnToBudget(
  activeTurn: ChatMsg[],
  maxTokens: number
): ChatMsg[] {
  if (estimateMessagesTokens(activeTurn) <= maxTokens) {
    return activeTurn;
  }
  // Try progressive ID-bound structured summarization of oversized active tool results
  // before failing with ContextBudgetExceededError. Never drops the tool pairing or re-runs tools.
  for (const excerptChars of [800, 320, 120, 48]) {
    const compacted = compactActiveTurnToolOutputs(activeTurn, excerptChars);
    if (estimateMessagesTokens(compacted) <= maxTokens) {
      return compacted;
    }
  }
  return compactActiveTurnToolOutputs(activeTurn, 48);
}

/**
 * Rebuilds a non-mutated message array that fits strictly within `contextWindow`
 * after reserving output, tool schema, attachment, and framing overhead.
 * Preserves the full active turn (last real user message + completed tool pairs)
 * and active must-keep constraints; throws ContextBudgetExceededError if mandatory
 * content cannot fit even after ID-bound tool output summarization.
 */
export function fitMessagesToModelBudget(params: {
  model: string;
  messages: ChatMsg[];
  contextWindow?: number;
  tools?: ChatTool[];
  supportsTools?: boolean;
}): {
  messages: ChatMsg[];
  trimmed: boolean;
  estimatedTokens: number;
  availableMessageTokens: number | null;
  tokenCountSource: "estimated";
} {
  const supportsTools = params.supportsTools !== false;
  const systemHead: ChatMsg[] =
    params.messages[0]?.role === "system" ? [cloneChatMessage(params.messages[0])] : [];

  const materializeFullCopy = (): ChatMsg[] => {
    const bodyGroups = buildNormalizedTurnGroups(params.messages.slice(systemHead.length));
    const body = supportsTools
      ? bodyGroups.flatMap((g) => g.messages.map(cloneChatMessage))
      : flattenToolGroupsForNonToolModel(bodyGroups);
    return [...systemHead, ...body];
  };

  if (!params.contextWindow || !Number.isFinite(params.contextWindow) || params.contextWindow <= 0) {
    const fullCopy = materializeFullCopy();
    return {
      messages: fullCopy,
      trimmed: false,
      estimatedTokens: estimateMessagesTokens(fullCopy),
      availableMessageTokens: null,
      tokenCountSource: "estimated",
    };
  }

  const budget = computeModelMessageBudget({
    contextWindow: params.contextWindow,
    tools: params.tools,
  });
  const normalizedFull = materializeFullCopy();
  const currentTokens = estimateMessagesTokens(normalizedFull);
  if (currentTokens <= budget.availableMessageTokens) {
    return {
      messages: normalizedFull,
      trimmed: false,
      estimatedTokens: currentTokens,
      availableMessageTokens: budget.availableMessageTokens,
      tokenCountSource: "estimated",
    };
  }

  const lastUserIdx = findLastUserIndex(params.messages);
  const activeStartIdx = lastUserIdx >= systemHead.length ? lastUserIdx : params.messages.length;

  const facts = extractMustKeepFacts(params.messages as unknown as ChatCompressionMessage[]);
  const mustKeepBlock = formatMustKeepBlock(facts);
  const systemText = typeof systemHead[0]?.content === "string" ? systemHead[0].content : "";
  const mustKeepMsg: ChatMsg[] =
    mustKeepBlock && !systemText.includes(mustKeepBlock)
      ? [{ role: "system", content: mustKeepBlock }]
      : [];

  const mandatoryHead: ChatMsg[] = [...systemHead, ...mustKeepMsg];
  const headTokens = estimateMessagesTokens(mandatoryHead);
  const rawActiveTurn = buildActiveTurnMessages(params.messages, activeStartIdx, supportsTools);
  const activeTurnBudget = Math.max(0, budget.availableMessageTokens - headTokens);
  const activeTurn = shrinkActiveTurnToBudget(rawActiveTurn, activeTurnBudget);
  const mandatoryTokens = headTokens + estimateMessagesTokens(activeTurn);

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

  const earlierGroups = buildNormalizedTurnGroups(
    params.messages.slice(systemHead.length, activeStartIdx)
  );
  const keptMiddle = collectFittingMiddleGroups(earlierGroups, remainingTokens, supportsTools);

  const fitted: ChatMsg[] = [
    ...mandatoryHead,
    ...(includeNotice ? [noticeMsg] : []),
    ...keptMiddle,
    ...activeTurn,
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
    tokenCountSource: "estimated",
  };
}
