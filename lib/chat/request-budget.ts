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

export interface ModelMessageBudget {
  contextWindow: number;
  reservedOutputTokens: number;
  reservedToolTokens: number;
  uncountedAttachmentTokens: number;
  overheadTokens: number;
  availableMessageTokens: number;
  tokenCountSource: "estimated" | "measured";
  metadataAvailable: boolean;
}

export interface RequestBudgetTelemetry {
  contextWindow: number | null;
  availableMessageTokens: number | null;
  reservedOutputTokens: number;
  effectiveMaxOutputTokens: number | null;
  reservedToolTokens: number;
  uncountedAttachmentTokens: number;
  overheadTokens: number;
  estimatedInputTokens: number;
  measuredInputTokens: number | null;
  tokenCountSource: "estimated" | "measured";
  blockTokens: {
    systemHead: number;
    mustKeep: number;
    middleHistory: number;
    activeTurn: number;
    attachmentsInline: number;
  };
  trimmed: boolean;
  trimmedGroupCount: number;
  droppedOptionalToolsCount: number;
  trimReasons: string[];
  durationMs: number;
}

export function estimateMessageTokensBreakdown(msg: ChatMsg): {
  totalTokens: number;
  attachmentTokens: number;
} {
  let chars = 0;
  let attachmentTokens = 0;
  if (typeof msg.content === "string") {
    chars += msg.content.length;
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part && typeof part === "object" && "type" in part) {
        const pType = String((part as { type?: unknown }).type ?? "");
        if (pType === "image_url" || pType === "input_audio" || pType === "file") {
          attachmentTokens += 256;
          continue;
        }
      }
      chars += JSON.stringify(part).length;
    }
  }
  if ("tool_calls" in msg && Array.isArray(msg.tool_calls)) {
    chars += JSON.stringify(msg.tool_calls).length;
  }
  return {
    totalTokens:
      Math.ceil(chars / REQUEST_BUDGET_CHARS_PER_TOKEN) +
      attachmentTokens +
      REQUEST_MESSAGE_FRAMING_TOKENS,
    attachmentTokens,
  };
}

export function estimateMessageTokens(msg: ChatMsg): number {
  return estimateMessageTokensBreakdown(msg).totalTokens;
}

export function estimateMessagesTokens(messages: ChatMsg[]): number {
  let total = 0;
  for (const msg of messages) total += estimateMessageTokens(msg);
  return total;
}

export function estimateInlineAttachmentTokens(messages: ChatMsg[]): number {
  let total = 0;
  for (const msg of messages) total += estimateMessageTokensBreakdown(msg).attachmentTokens;
  return total;
}

export function estimateToolsTokens(tools?: ChatTool[]): number {
  if (!tools || tools.length === 0) return 0;
  return estimateTextTokens(JSON.stringify(tools));
}

export function computeModelMessageBudget(params: {
  contextWindow: number;
  tools?: ChatTool[];
  requestedMaxOutputTokens?: number;
  uncountedAttachmentTokens?: number;
  marginTokens?: number;
  measuredInputTokens?: number | null;
  metadataAvailable?: boolean;
}): ModelMessageBudget {
  const contextWindow = Math.max(256, Math.floor(params.contextWindow));
  const defaultReserve = Math.min(4096, Math.max(256, Math.floor(contextWindow * 0.25)));
  const reservedOutputTokens =
    typeof params.requestedMaxOutputTokens === "number" &&
    Number.isFinite(params.requestedMaxOutputTokens) &&
    params.requestedMaxOutputTokens > 0
      ? Math.min(Math.floor(params.requestedMaxOutputTokens), Math.max(256, Math.floor(contextWindow * 0.5)))
      : defaultReserve;
  const reservedToolTokens = estimateToolsTokens(params.tools);
  const uncountedAttachmentTokens = Math.max(0, Math.floor(params.uncountedAttachmentTokens ?? 0));
  const overheadTokens =
    typeof params.marginTokens === "number" && Number.isFinite(params.marginTokens) && params.marginTokens >= 0
      ? Math.floor(params.marginTokens)
      : REQUEST_PROTOCOL_OVERHEAD_TOKENS;
  const availableMessageTokens = Math.max(
    0,
    contextWindow - reservedOutputTokens - reservedToolTokens - uncountedAttachmentTokens - overheadTokens
  );
  const hasMeasured =
    typeof params.measuredInputTokens === "number" &&
    Number.isFinite(params.measuredInputTokens) &&
    params.measuredInputTokens >= 0;
  return {
    contextWindow,
    reservedOutputTokens,
    reservedToolTokens,
    uncountedAttachmentTokens,
    overheadTokens,
    availableMessageTokens,
    tokenCountSource: hasMeasured ? "measured" : "estimated",
    metadataAvailable: params.metadataAvailable !== false,
  };
}

/**
 * Computes provider-safe max_tokens output limit aligned with reserved output
 * and actual remaining room in the model's context window (OpenCode outputLimit pattern).
 */
export function computeEffectiveOutputLimit(params: {
  contextWindow: number;
  inputTokens: number;
  reservedToolTokens: number;
  uncountedAttachmentTokens?: number;
  overheadTokens: number;
  requestedMaxOutputTokens: number;
}): number {
  const room =
    params.contextWindow -
    params.inputTokens -
    params.reservedToolTokens -
    Math.max(0, params.uncountedAttachmentTokens ?? 0) -
    params.overheadTokens;
  return Math.min(params.requestedMaxOutputTokens, Math.max(256, room));
}

function computeBlockTokensBreakdown(
  messages: ChatMsg[],
  systemHead: ChatMsg[],
  mustKeepMsg: ChatMsg[] = []
): RequestBudgetTelemetry["blockTokens"] {
  const sysCount = systemHead.length;
  const lastUserIdx = findLastUserIndex(messages);
  const activeStart = lastUserIdx >= sysCount ? lastUserIdx : messages.length;
  const activeSlice = messages.slice(activeStart);
  const mustKeepTokens = estimateMessagesTokens(mustKeepMsg);
  const systemTokens = estimateMessagesTokens(systemHead);
  const activeTokens = estimateMessagesTokens(activeSlice);
  const totalTokens = estimateMessagesTokens(messages);
  return {
    systemHead: systemTokens,
    mustKeep: mustKeepTokens,
    middleHistory: Math.max(0, totalTokens - systemTokens - mustKeepTokens - activeTokens),
    activeTurn: activeTokens,
    attachmentsInline: estimateInlineAttachmentTokens(messages),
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

function pruneOptionalIrrelevantTools(
  tools: ChatTool[] | undefined,
  activeHintText: string
): { tools: ChatTool[] | undefined; droppedCount: number } {
  if (!tools || tools.length === 0) return { tools, droppedCount: 0 };
  const hintLower = activeHintText.toLowerCase();
  const kept: ChatTool[] = [];
  let droppedCount = 0;
  for (const tool of tools) {
    if (tool.type !== "function") {
      kept.push(tool);
      continue;
    }
    const name = tool.function.name;
    // Only prune optional mcp__ tools that are not mentioned in the active turn hint
    if (name.startsWith("mcp__")) {
      const serverSlug = name.split("__")[1]?.toLowerCase() ?? "";
      const fnSlug = name.split("__").slice(2).join("_").toLowerCase();
      const relevant =
        (serverSlug.length >= 3 && hintLower.includes(serverSlug)) ||
        (fnSlug.length >= 4 && hintLower.includes(fnSlug));
      if (!relevant) {
        droppedCount += 1;
        continue;
      }
    }
    kept.push(tool);
  }
  return { tools: kept, droppedCount };
}

function deduplicateIdenticalEarlierGroups(groups: TurnMessageGroup[]): {
  groups: TurnMessageGroup[];
  removedCount: number;
} {
  const seen = new Set<string>();
  const kept: TurnMessageGroup[] = [];
  let removedCount = 0;
  // Traverse newest -> oldest so the freshest version of any duplicate read/block survives
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (g.kind === "tool_pair" && g.messages.length >= 2) {
      const toolBodies = g.messages
        .slice(1)
        .map((m) => (typeof m.content === "string" ? m.content.trim() : ""))
        .join("|");
      if (toolBodies.length >= 160) {
        const key = `tool:${toolBodies.length}:${toolBodies.slice(0, 120)}:${toolBodies.slice(-80)}`;
        if (seen.has(key)) {
          removedCount += 1;
          continue;
        }
        seen.add(key);
      }
    }
    kept.unshift(g);
  }
  return { groups: kept, removedCount };
}

/**
 * Rebuilds a non-mutated message array that fits strictly within `contextWindow`
 * after reserving output, tool schema, uncounted attachment, and framing overhead.
 * Preserves the full active turn (last real user message + completed tool pairs)
 * and active must-keep constraints; prunes optional irrelevant MCP tools and duplicate
 * earlier tool reads before touching mandatory evidence; throws ContextBudgetExceededError
 * if mandatory content cannot fit even after ID-bound tool output summarization.
 */
export function fitMessagesToModelBudget(params: {
  model: string;
  messages: ChatMsg[];
  contextWindow?: number;
  tools?: ChatTool[];
  supportsTools?: boolean;
  requestedMaxOutputTokens?: number;
  uncountedAttachmentTokens?: number;
  marginTokens?: number;
  measuredInputTokens?: number | null;
}): {
  messages: ChatMsg[];
  tools?: ChatTool[];
  trimmed: boolean;
  estimatedTokens: number;
  availableMessageTokens: number | null;
  reservedOutputTokens: number;
  effectiveMaxOutputTokens: number | null;
  tokenCountSource: "estimated" | "measured";
  telemetry: RequestBudgetTelemetry;
} {
  const startedAt = Date.now();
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
    const est = estimateMessagesTokens(fullCopy);
    const reservedToolTokens = estimateToolsTokens(params.tools);
    const reservedOutputTokens = params.requestedMaxOutputTokens ?? 4096;
    return {
      messages: fullCopy,
      tools: params.tools,
      trimmed: false,
      estimatedTokens: est,
      availableMessageTokens: null,
      reservedOutputTokens,
      effectiveMaxOutputTokens: params.requestedMaxOutputTokens ?? null,
      tokenCountSource: typeof params.measuredInputTokens === "number" ? "measured" : "estimated",
      telemetry: {
        contextWindow: null,
        availableMessageTokens: null,
        reservedOutputTokens,
        effectiveMaxOutputTokens: params.requestedMaxOutputTokens ?? null,
        reservedToolTokens,
        uncountedAttachmentTokens: Math.max(0, Math.floor(params.uncountedAttachmentTokens ?? 0)),
        overheadTokens: params.marginTokens ?? REQUEST_PROTOCOL_OVERHEAD_TOKENS,
        estimatedInputTokens: est,
        measuredInputTokens: params.measuredInputTokens ?? null,
        tokenCountSource: typeof params.measuredInputTokens === "number" ? "measured" : "estimated",
        blockTokens: computeBlockTokensBreakdown(fullCopy, systemHead),
        trimmed: false,
        trimmedGroupCount: 0,
        droppedOptionalToolsCount: 0,
        trimReasons: ["metadata_unavailable_unbounded"],
        durationMs: Date.now() - startedAt,
      },
    };
  }

  let effectiveTools = params.tools;
  let droppedOptionalToolsCount = 0;
  const trimReasons: string[] = [];

  let budget = computeModelMessageBudget({
    contextWindow: params.contextWindow,
    tools: effectiveTools,
    requestedMaxOutputTokens: params.requestedMaxOutputTokens,
    uncountedAttachmentTokens: params.uncountedAttachmentTokens,
    marginTokens: params.marginTokens,
    measuredInputTokens: params.measuredInputTokens,
    metadataAvailable: true,
  });

  const normalizedFull = materializeFullCopy();
  const currentTokens = estimateMessagesTokens(normalizedFull);
  if (currentTokens <= budget.availableMessageTokens) {
    const effectiveMaxOutputTokens = computeEffectiveOutputLimit({
      contextWindow: budget.contextWindow,
      inputTokens: currentTokens,
      reservedToolTokens: budget.reservedToolTokens,
      uncountedAttachmentTokens: budget.uncountedAttachmentTokens,
      overheadTokens: budget.overheadTokens,
      requestedMaxOutputTokens: budget.reservedOutputTokens,
    });
    return {
      messages: normalizedFull,
      tools: effectiveTools,
      trimmed: false,
      estimatedTokens: currentTokens,
      availableMessageTokens: budget.availableMessageTokens,
      reservedOutputTokens: budget.reservedOutputTokens,
      effectiveMaxOutputTokens,
      tokenCountSource: budget.tokenCountSource,
      telemetry: {
        contextWindow: budget.contextWindow,
        availableMessageTokens: budget.availableMessageTokens,
        reservedOutputTokens: budget.reservedOutputTokens,
        effectiveMaxOutputTokens,
        reservedToolTokens: budget.reservedToolTokens,
        uncountedAttachmentTokens: budget.uncountedAttachmentTokens,
        overheadTokens: budget.overheadTokens,
        estimatedInputTokens: currentTokens,
        measuredInputTokens: params.measuredInputTokens ?? null,
        tokenCountSource: budget.tokenCountSource,
        blockTokens: computeBlockTokensBreakdown(normalizedFull, systemHead),
        trimmed: false,
        trimmedGroupCount: 0,
        droppedOptionalToolsCount: 0,
        trimReasons: [],
        durationMs: Date.now() - startedAt,
      },
    };
  }

  const lastUserIdx = findLastUserIndex(params.messages);
  const activeStartIdx = lastUserIdx >= systemHead.length ? lastUserIdx : params.messages.length;
  const activeHintText =
    lastUserIdx >= 0 && typeof params.messages[lastUserIdx]?.content === "string"
      ? String(params.messages[lastUserIdx].content)
      : "";

  // Drop optional irrelevant MCP tools BEFORE touching mandatory evidence when over budget
  if (supportsTools && effectiveTools && effectiveTools.length > 0) {
    const pruned = pruneOptionalIrrelevantTools(effectiveTools, activeHintText);
    if (pruned.droppedCount > 0) {
      effectiveTools = pruned.tools;
      droppedOptionalToolsCount = pruned.droppedCount;
      trimReasons.push(`pruned_optional_mcp_tools:${pruned.droppedCount}`);
      budget = computeModelMessageBudget({
        contextWindow: params.contextWindow,
        tools: effectiveTools,
        requestedMaxOutputTokens: params.requestedMaxOutputTokens,
        uncountedAttachmentTokens: params.uncountedAttachmentTokens,
        marginTokens: params.marginTokens,
        measuredInputTokens: params.measuredInputTokens,
        metadataAvailable: true,
      });
      if (currentTokens <= budget.availableMessageTokens) {
        const effectiveMaxOutputTokens = computeEffectiveOutputLimit({
          contextWindow: budget.contextWindow,
          inputTokens: currentTokens,
          reservedToolTokens: budget.reservedToolTokens,
          uncountedAttachmentTokens: budget.uncountedAttachmentTokens,
          overheadTokens: budget.overheadTokens,
          requestedMaxOutputTokens: budget.reservedOutputTokens,
        });
        return {
          messages: normalizedFull,
          tools: effectiveTools,
          trimmed: true,
          estimatedTokens: currentTokens,
          availableMessageTokens: budget.availableMessageTokens,
          reservedOutputTokens: budget.reservedOutputTokens,
          effectiveMaxOutputTokens,
          tokenCountSource: budget.tokenCountSource,
          telemetry: {
            contextWindow: budget.contextWindow,
            availableMessageTokens: budget.availableMessageTokens,
            reservedOutputTokens: budget.reservedOutputTokens,
            effectiveMaxOutputTokens,
            reservedToolTokens: budget.reservedToolTokens,
            uncountedAttachmentTokens: budget.uncountedAttachmentTokens,
            overheadTokens: budget.overheadTokens,
            estimatedInputTokens: currentTokens,
            measuredInputTokens: params.measuredInputTokens ?? null,
            tokenCountSource: budget.tokenCountSource,
            blockTokens: computeBlockTokensBreakdown(normalizedFull, systemHead),
            trimmed: true,
            trimmedGroupCount: 0,
            droppedOptionalToolsCount,
            trimReasons,
            durationMs: Date.now() - startedAt,
          },
        };
      }
    }
  }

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
  const activeTurnTokens = estimateMessagesTokens(activeTurn);
  const mandatoryTokens = headTokens + activeTurnTokens;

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

  const rawEarlierGroups = buildNormalizedTurnGroups(
    params.messages.slice(systemHead.length, activeStartIdx)
  );
  const deduped = deduplicateIdenticalEarlierGroups(rawEarlierGroups);
  if (deduped.removedCount > 0) {
    trimReasons.push(`deduped_earlier_tool_groups:${deduped.removedCount}`);
  }
  const keptMiddle = collectFittingMiddleGroups(deduped.groups, remainingTokens, supportsTools);
  const trimmedGroupCount = Math.max(0, rawEarlierGroups.length - (keptMiddle.length > 0 ? 1 : 0));
  trimReasons.push("trimmed_earlier_history_to_budget");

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

  const effectiveMaxOutputTokens = computeEffectiveOutputLimit({
    contextWindow: budget.contextWindow,
    inputTokens: finalTokens,
    reservedToolTokens: budget.reservedToolTokens,
    uncountedAttachmentTokens: budget.uncountedAttachmentTokens,
    overheadTokens: budget.overheadTokens,
    requestedMaxOutputTokens: budget.reservedOutputTokens,
  });

  return {
    messages: fitted,
    tools: effectiveTools,
    trimmed: true,
    estimatedTokens: finalTokens,
    availableMessageTokens: budget.availableMessageTokens,
    reservedOutputTokens: budget.reservedOutputTokens,
    effectiveMaxOutputTokens,
    tokenCountSource: budget.tokenCountSource,
    telemetry: {
      contextWindow: budget.contextWindow,
      availableMessageTokens: budget.availableMessageTokens,
      reservedOutputTokens: budget.reservedOutputTokens,
      effectiveMaxOutputTokens,
      reservedToolTokens: budget.reservedToolTokens,
      uncountedAttachmentTokens: budget.uncountedAttachmentTokens,
      overheadTokens: budget.overheadTokens,
      estimatedInputTokens: finalTokens,
      measuredInputTokens: params.measuredInputTokens ?? null,
      tokenCountSource: budget.tokenCountSource,
      blockTokens: {
        systemHead: estimateMessagesTokens(systemHead),
        mustKeep: estimateMessagesTokens(mustKeepMsg),
        middleHistory: estimateMessagesTokens(keptMiddle),
        activeTurn: activeTurnTokens,
        attachmentsInline: estimateInlineAttachmentTokens(fitted),
      },
      trimmed: true,
      trimmedGroupCount,
      droppedOptionalToolsCount,
      trimReasons,
      durationMs: Date.now() - startedAt,
    },
  };
}
