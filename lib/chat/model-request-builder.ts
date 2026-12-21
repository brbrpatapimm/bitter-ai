import type OpenAI from "openai";
import { getClientForModel } from "@/lib/llm";
import { capToolsForProviderApi } from "@/lib/token-optimizer";
import { mapEffortToReasoningParam } from "@/lib/agent-context";
import { resolveAdaptiveStepEffort } from "@/lib/efficiency-engine";
import { fitMessagesToModelBudget } from "@/lib/chat/request-budget";

interface CreateModelRequestBuilderInput {
  chatMessages: import("openai/resources/chat/completions/completions").ChatCompletionMessageParam[];
  liveCatalogById: Map<string, import("@/lib/models").AvailableModel>;
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  effectiveEffort: import("@/lib/types").EffortLevel;
  step: number;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  isActiveDesktopContext: boolean;
  loadedLazyMcpTools: Map<string, import("openai/resources/chat/completions/completions").ChatCompletionTool>;
  agentTools: import("openai/resources/chat/completions/completions").ChatCompletionTool[];
  message: string;
  recentContextText: string;
  conversationId: string | undefined;
  currentTurnId: string;
  useFreshAcpSessionThisStep: boolean;
}

export function createModelRequestBuilder({
  chatMessages,
  liveCatalogById,
  stepProgress,
  effectiveEffort,
  step,
  turnProgress,
  toolTurn,
  isActiveDesktopContext,
  loadedLazyMcpTools,
  agentTools,
  message,
  recentContextText,
  conversationId,
  currentTurnId,
  useFreshAcpSessionThisStep,
}: CreateModelRequestBuilderInput) {
  const buildReqPayload = (
    targetModel: string
  ): OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming => {
    const { upstreamModel } = getClientForModel(targetModel);
    const reqPayload: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
      model: upstreamModel,
      messages: chatMessages,
      stream: true,
    };
    const candidateMeta = liveCatalogById.get(targetModel);
    const modelSupportsTools = candidateMeta?.supportsTools !== false;
    if (candidateMeta?.supportsReasoning && !stepProgress.omitReasoningForRetry) {
      const adaptiveEffort = resolveAdaptiveStepEffort({
        baseEffort: effectiveEffort,
        stepIndex: step,
        hadRecentError: turnProgress.lastStepHadToolError,
        verificationPassedCleanly: toolTurn.verification.status === "passed",
        isActiveDesktopContext,
      });
      const mappedEffort = mapEffortToReasoningParam(adaptiveEffort);
      // Prevent Nemotron high-effort tool-call reasoning-in-content loops
      const safeEffort =
        targetModel.toLowerCase().includes("nemotron") &&
          !stepProgress.omitToolsForRetry &&
          modelSupportsTools &&
          mappedEffort === "high"
          ? "medium"
          : mappedEffort;
      (reqPayload as unknown as Record<string, unknown>).reasoning_effort =
        safeEffort;
    }
    if (!stepProgress.omitToolsForRetry && modelSupportsTools) {
      const effectiveTurnTools =
        loadedLazyMcpTools.size > 0
          ? [...agentTools, ...Array.from(loadedLazyMcpTools.values())]
          : agentTools;
      reqPayload.tools = stepProgress.coreToolsOnlyRetry
        ? agentTools.filter(
          (t) =>
            t.type === "function" && !t.function.name.startsWith("mcp__")
        )
        : capToolsForProviderApi(
          effectiveTurnTools,
          targetModel,
          `${message}\n${recentContextText}`
        );
    }
    const fitted = fitMessagesToModelBudget({
      model: targetModel,
      messages: reqPayload.messages,
      contextWindow: candidateMeta?.contextWindow ?? undefined,
      tools: reqPayload.tools,
      supportsTools: modelSupportsTools && !stepProgress.omitToolsForRetry,
      requestedMaxOutputTokens: candidateMeta?.maxOutputTokens ?? undefined,
    });
    reqPayload.messages = fitted.messages;
    if (fitted.tools !== undefined) {
      reqPayload.tools = fitted.tools;
    }
    if (
      fitted.effectiveMaxOutputTokens !== null &&
      !/^(?:antigravity|gemini-cli|claude-cli|codex-cli)::/i.test(targetModel)
    ) {
      reqPayload.max_tokens = fitted.effectiveMaxOutputTokens;
    }
    if (targetModel.startsWith("antigravity::")) {
      const acpReq = reqPayload as unknown as Record<string, unknown>;
      acpReq._bitter_conversation_id = conversationId;
      acpReq._bitter_turn_id = currentTurnId;
      if (useFreshAcpSessionThisStep) {
        acpReq._bitter_force_fresh_session = true;
      }
    }
    return reqPayload;
  };

  return { buildReqPayload };
}
