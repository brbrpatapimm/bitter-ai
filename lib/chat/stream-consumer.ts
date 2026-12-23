import { randomUUID } from "crypto";
import type OpenAI from "openai";
import { isNonAgentOrLowQualityModel } from "@/lib/models";
import { detectMonologueLoop } from "@/lib/stream-guard";

interface CreateStreamConsumerInput {
  winner: import("@/lib/chat/model-stream-types").StartedStream;
  attempt: import("@/lib/chat/model-stream-types").ModelAttemptState;
  rawCandidates: string[];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  activeConversationId: string | undefined;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  request: Request;
  isExplicitModelSelection: boolean;
  explicitPrimaryModel: string | null;
  toolCallMap: Map<number, { id: string; name: string; arguments: string; }>;
  sanitizer: import("@/lib/stream-guard").StreamSanitizer;
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  emitLiveUpdate: (rawText: string) => void;
  assistantTextBeforeAttempt: string;
}

export function createStreamConsumer({
  winner,
  attempt,
  rawCandidates,
  turnProgress,
  send,
  activeConversationId,
  toolTurn,
  request,
  isExplicitModelSelection,
  explicitPrimaryModel,
  toolCallMap,
  sanitizer,
  stepProgress,
  emitLiveUpdate,
  assistantTextBeforeAttempt,
}: CreateStreamConsumerInput) {
  let reportedResolvedModel = false;
  if (winner.role === "backup" || attempt.winningModel !== rawCandidates[0] || turnProgress.fallbackFrom) {
    turnProgress.fallbackFrom = turnProgress.fallbackFrom || rawCandidates[0];
    send("meta", {
      conversationId: activeConversationId,
      model: toolTurn.modelUsed,
      fallbackFrom: turnProgress.fallbackFrom,
    });
  }

  const processChunk = (
    chunk: OpenAI.Chat.Completions.ChatCompletionChunk
  ): "continue" | "break" => {
    if (request.signal.aborted) return "break";

    // Guard against upstream auto-routers ("auto" / "balanced" / "smartest") silently picking
    // a safety-classifier, roleplay/KoboldCPP, or non-agent model.
    // NEVER abort when the user EXPLICITLY pinned this model (e.g. custom-sakelar-ai::*-uncensored).
    const updateResolvedModel = () => {
      const isUserPinnedExplicitModel =
        isExplicitModelSelection && attempt.winningModel === explicitPrimaryModel;
      if (
        !isUserPinnedExplicitModel &&
        typeof chunk.model === "string" &&
        isNonAgentOrLowQualityModel(chunk.model.trim())
      ) {
        attempt.nonAgentModelReason = `non_agent_model:${chunk.model.trim()}`;
        winner.abortController.abort();
        return "break" as const;
      }

      // When an alias (e.g. auto/kilo-auto/free-router) resolves to a real upstream model, report it live
      if (
        !reportedResolvedModel &&
        typeof chunk.model === "string" &&
        chunk.model.trim() &&
        (attempt.winningModel === "auto" ||
          attempt.winningModel.startsWith("auto:") ||
          attempt.winningModel === "kilo-auto" ||
          attempt.winningModel === "free-router")
      ) {
        reportedResolvedModel = true;
        toolTurn.modelUsed = chunk.model.trim();
        send("meta", {
          conversationId: activeConversationId,
          model: toolTurn.modelUsed,
          ...(turnProgress.fallbackFrom ? { fallbackFrom: turnProgress.fallbackFrom } : {}),
        });
      }
    };
    const updateResolvedModelResult = updateResolvedModel();
    if (updateResolvedModelResult !== undefined) return updateResolvedModelResult;
    if (typeof chunk.id === "string" && chunk.id.trim()) {
      attempt.providerRequestId = chunk.id.trim();
    }
    const chunkUsage = (chunk as { usage?: import("@/lib/metrics/usage-producer").RawProviderUsagePayload | null }).usage;
    if (chunkUsage && typeof chunkUsage === "object") {
      attempt.providerUsage = chunkUsage;
    }
    const choice = chunk.choices?.[0];
    if (!choice) return "continue";

    const appendVisibleText = () => {
      if (choice.delta?.content && toolCallMap.size === 0) {
        const visibleChunk = sanitizer.push(choice.delta.content);
        if (visibleChunk) {
          if (!stepProgress.stepText && toolTurn.assistantText.trim()) {
            // Never concatenate stale prior-step draft text onto a fresh response step
            toolTurn.assistantText = "";
            send("replace_text", { text: "" });
          }
          stepProgress.stepText += visibleChunk;
          toolTurn.assistantText += visibleChunk;
          send("delta", { text: visibleChunk });
        }

        // Live mid-stream guard: abort runaway self-talk monologue loops immediately
        if (sanitizer.visibleText.length >= 180) {
          const loopCheck = detectMonologueLoop(sanitizer.visibleText);
          if (loopCheck.isLoop) {
            attempt.monologueLoopReason = loopCheck.reason || "monologue_loop";
            winner.abortController.abort();
            return "break" as const;
          }
        }
      }
    };
    const appendVisibleTextResult = appendVisibleText();
    if (appendVisibleTextResult !== undefined) return appendVisibleTextResult;
    const collectToolDeltas = () => {
      if (choice.delta?.tool_calls) {
        if (!attempt.rolledBackForToolCall) {
          attempt.rolledBackForToolCall = true;
          const preToolDraft = stepProgress.stepText || sanitizer.visibleText;
          if (preToolDraft.trim()) {
            emitLiveUpdate(preToolDraft);
          }
          if (toolTurn.assistantText !== assistantTextBeforeAttempt) {
            toolTurn.assistantText = assistantTextBeforeAttempt;
            stepProgress.stepText = "";
            send("replace_text", { text: toolTurn.assistantText });
          }
        }
        for (const tc of choice.delta.tool_calls) {
          const existing = toolCallMap.get(tc.index) ?? {
            id: tc.id || `tc_${randomUUID()}`,
            name: "",
            arguments: "",
          };
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.name += tc.function.name;
          if (tc.function?.arguments) existing.arguments += tc.function.arguments;
          toolCallMap.set(tc.index, existing);
        }
      }
    };
    collectToolDeltas();
    return "continue";
  };

  return { processChunk };
}
