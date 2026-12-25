import { createModelAttemptState } from "@/lib/chat/model-stream-types";
import { createModelRequestBuilder } from "@/lib/chat/model-request-builder";
import { createFirstTokenRace } from "@/lib/chat/model-first-token";
import { createStreamConsumer } from "@/lib/chat/stream-consumer";
import { consumeWinningStream } from "@/lib/chat/model-stream-reader";
import { handleCandidateFailure } from "@/lib/chat/model-candidate-failure";
import { finishCandidateOutput } from "@/lib/chat/model-candidate-output";
import { abortableSleep } from "@/lib/chat/abortable-sleep";
import { resolveModelChain } from "@/lib/models";
import { clearModelCooldown, fetchLiveModels, getClientForModel, isModelOnCooldown, isRateLimitOrRetryableError } from "@/lib/llm";
import { HEDGE_DELAY_DESKTOP_MS, HEDGE_DELAY_MS, buildDiverseFailoverBackups, getFirstTokenTimeoutMs, isReasoningOrDeepThinkingModel, prioritizeFailoverCandidates, shouldLaunchHedgedBackup } from "@/lib/model-failover";
import { clearProviderRateLimit, getProviderRateLimitState } from "@/lib/provider-queue";
import { StreamSanitizer } from "@/lib/stream-guard";
import { filterModelChainForLocalPrivacy } from "@/lib/local-llm-hub";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";
import {
  createPhysicalRequestId,
  recordProviderUsageFromCall,
  type UsageProducerContext,
} from "@/lib/metrics/usage-producer";

interface RequestStepCompletionInput {
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  isRegenerateRetry: PreparedChatTurn["isRegenerateRetry"];
  step: number;
  chatMessages: PreparedChatTurn["chatMessages"];
  liveCatalogById: PreparedChatTurn["liveCatalogById"];
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  effectiveEffort: PreparedChatTurn["effectiveEffort"];
  isActiveDesktopContext: PreparedChatTurn["isActiveDesktopContext"];
  loadedLazyMcpTools: Map<string, import("openai/resources/chat/completions/completions").ChatCompletionTool>;
  agentTools: PreparedChatTurn["agentTools"];
  message: PreparedChatTurn["message"];
  recentContextText: PreparedChatTurn["recentContextText"];
  conversationId: PreparedChatTurn["conversationId"];
  currentTurnId: PreparedChatTurn["currentTurnId"];
  isExplicitModelSelection: PreparedChatTurn["isExplicitModelSelection"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  toolCallMap: Map<number, { id: string; name: string; arguments: string; }>;
  isDeepOrPlan: boolean;
  isDesktopControlTurn: PreparedChatTurn["isDesktopControlTurn"];
  request: Request;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  activeConversationId: PreparedChatTurn["activeConversationId"];
  emitLiveUpdate: (rawText: string) => void;
  isFinalWrapUpStep: boolean;
  mcpBindings: PreparedChatTurn["mcpBindings"];
  hasImageAttachments: PreparedChatTurn["hasImageAttachments"];
  earlyComplexity: PreparedChatTurn["earlyComplexity"];
  modelChain: PreparedChatTurn["modelChain"];
  agentPrefs: PreparedChatTurn["agentPrefs"];
  timelineContext?: import("@/lib/workflow/timeline-producer").TimelineProducerContext;
  usageContext?: UsageProducerContext;
  knownSecrets?: string[];
}

export function shouldAllowWave2Recovery(input: {
  isExplicitModelSelection: boolean;
  allowCrossProviderFallback: boolean;
  step: number;
  hadFileEdits: boolean;
  rateLimited: boolean;
}): boolean {
  if (!input.isExplicitModelSelection) return true;
  if (!input.allowCrossProviderFallback) return false;
  return input.step > 0 || input.hadFileEdits || input.rateLimited;
}

export async function requestStepCompletion(context: RequestStepCompletionInput) {
  const { turnProgress, isRegenerateRetry, step, liveCatalogById, stepProgress, isExplicitModelSelection, toolTurn, toolCallMap, isDeepOrPlan, isDesktopControlTurn, request, send, isFinalWrapUpStep, hasImageAttachments, modelChain, agentPrefs } = context;
  const runCandidateChain = async (rawCandidates: string[]) => {
    const isProviderRateLimited = (modelId: string): boolean => {
      const meta = getClientForModel(modelId);
      return getProviderRateLimitState(meta.providerId, meta.apiKey).limited;
    };
    const candidates = prioritizeFailoverCandidates(rawCandidates, {
      stickyModel: turnProgress.stickyWorkingModel,
      isOnCooldown: (id) => isModelOnCooldown(id) || isProviderRateLimited(id),
    });
    const skippedAfterHedge = new Set<string>();
    const transientRetryCounts = new Map<string, number>();

    const useFreshAcpSessionThisStep =
      (isRegenerateRetry && step === 0) || turnProgress.forceFreshAcpSessionNextStep;
    turnProgress.forceFreshAcpSessionNextStep = false;

    const { buildReqPayload } = createModelRequestBuilder({ ...context, useFreshAcpSessionThisStep });

    const explicitPrimaryModel = isExplicitModelSelection ? rawCandidates[0] : null;
    const cursor = { index: 0 };
    for (; cursor.index < candidates.length; cursor.index++) {
      const candidateModel = candidates[cursor.index];
      if (
        skippedAfterHedge.has(candidateModel) ||
        (cursor.index > 0 && (isModelOnCooldown(candidateModel) || isProviderRateLimited(candidateModel)))
      ) {
        continue;
      }

      const nextCandidate =
        candidates
          .slice(cursor.index + 1)
          .find((id) => !skippedAfterHedge.has(id) && !isModelOnCooldown(id) && !isProviderRateLimited(id)) ?? null;
      const hasMoreFallbacks = nextCandidate !== null;
      const attemptAbort = new AbortController();
      const attempt = createModelAttemptState(candidateModel);
      const assistantTextBeforeAttempt = toolTurn.assistantText;
      const sanitizer = new StreamSanitizer();
      stepProgress.stepText = "";
      stepProgress.stepAcpNativeToolRejected = false;
      toolCallMap.clear();

      const resolveHedgePolicy = () => {
        const isPinnedPrimary = Boolean(
          explicitPrimaryModel && candidateModel === explicitPrimaryModel
        );
        const isCandidateReasoning = isReasoningOrDeepThinkingModel(
          candidateModel,
          liveCatalogById.get(candidateModel)?.supportsReasoning
        );
        const isNextReasoning = Boolean(
          nextCandidate &&
          isReasoningOrDeepThinkingModel(
            nextCandidate,
            liveCatalogById.get(nextCandidate)?.supportsReasoning
          )
        );
        const baseTimeoutMs = getFirstTokenTimeoutMs(
          cursor.index,
          isDeepOrPlan,
          isDesktopControlTurn,
          isCandidateReasoning
        );
        const primaryTimeoutMs = isPinnedPrimary
          ? Math.max(baseTimeoutMs, isCandidateReasoning ? 150_000 : 35_000)
          : baseTimeoutMs;
        const backupTimeoutMs = getFirstTokenTimeoutMs(
          cursor.index + 1,
          isDeepOrPlan,
          isDesktopControlTurn,
          isNextReasoning
        );
        const desktopHedgeDelayMs = isDesktopControlTurn
          ? HEDGE_DELAY_DESKTOP_MS
          : HEDGE_DELAY_MS;
        const canHedge = isPinnedPrimary
          ? false
          : shouldLaunchHedgedBackup({
            attemptIndex: cursor.index,
            hasNextCandidate: Boolean(nextCandidate),
            nextOnCooldown: Boolean(nextCandidate && isModelOnCooldown(nextCandidate)),
            hasReceivedFirstChunk: false,
          });
        return { isPinnedPrimary, primaryTimeoutMs, backupTimeoutMs, desktopHedgeDelayMs, canHedge };
      };
      const { isPinnedPrimary, primaryTimeoutMs, backupTimeoutMs, desktopHedgeDelayMs, canHedge } = resolveHedgePolicy();
      const { raceFirstToken, cleanupAttemptTimers, onParentAbort } = createFirstTokenRace({
        ...context,
        attemptAbort,
        attempt,
        explicitPrimaryModel,
        buildReqPayload,
        hasMoreFallbacks,
        primaryTimeoutMs,
        candidateModel,
        canHedge,
        nextCandidate,
        desktopHedgeDelayMs,
        backupTimeoutMs,
      });

      const attemptStartedAt = Date.now();
      const physicalRequestId = createPhysicalRequestId("parentreq");
      let firstTokenAt = attemptStartedAt;
      try {
        const winner = await raceFirstToken();
        firstTokenAt = Date.now();
        attempt.activeWinner = winner;
        attempt.winnerRole = winner.role;
        if (winner.role === "backup") {
          attempt.timedOutBeforeFirstToken = false;
        }
        attempt.winningModel = winner.model;
        toolTurn.modelUsed = attempt.winningModel;
        const { processChunk } = createStreamConsumer({
          ...context,
          winner,
          attempt,
          rawCandidates,
          explicitPrimaryModel,
          sanitizer,
          assistantTextBeforeAttempt,
        });

        await consumeWinningStream({ ...context, winner, processChunk, attempt });

        // Flush remaining buffered non-tag characters (only when no tool call in step)
        finishCandidateOutput({ ...context, attempt, sanitizer, hasMoreFallbacks });

        stepProgress.completionOk = true;
        turnProgress.stickyWorkingModel = attempt.winningModel;
        if (context.usageContext) {
          const requestedPrimary = rawCandidates[0] ?? candidateModel;
          const actualModel = attempt.winningModel;
          const fallbackReason =
            actualModel !== requestedPrimary
              ? turnProgress.fallbackFrom
                ? `Fallback from ${turnProgress.fallbackFrom}`
                : `Fallback from ${requestedPrimary}`
              : null;
          recordProviderUsageFromCall({
            ctx: context.usageContext,
            requestId: physicalRequestId,
            providerRequestId: attempt.providerRequestId,
            attempt: cursor.index + 1,
            modelRequested: requestedPrimary,
            modelActual: actualModel,
            fallbackReason,
            rawUsage: attempt.providerUsage,
            waitMs: Math.max(0, firstTokenAt - attemptStartedAt),
            activeMs: Math.max(0, Date.now() - firstTokenAt),
            taskSucceeded: true,
          });
        }
        clearModelCooldown(attempt.winningModel);
        const winClientMeta = getClientForModel(attempt.winningModel);
        clearProviderRateLimit(winClientMeta.providerId, winClientMeta.apiKey);
        if (toolTurn.modelUsed && toolTurn.modelUsed !== attempt.winningModel) {
          clearModelCooldown(toolTurn.modelUsed);
        }
        return;
      } catch (err) {
        if (context.usageContext) {
          const requestedPrimary = rawCandidates[0] ?? candidateModel;
          recordProviderUsageFromCall({
            ctx: context.usageContext,
            requestId: physicalRequestId,
            providerRequestId: attempt.providerRequestId,
            attempt: cursor.index + 1,
            modelRequested: requestedPrimary,
            modelActual: attempt.winningModel,
            fallbackReason: request.signal.aborted
              ? "aborted"
              : err instanceof Error
                ? err.message.slice(0, 120)
                : "provider_error",
            rawUsage: attempt.providerUsage,
            waitMs: Math.max(0, firstTokenAt - attemptStartedAt),
            activeMs: Math.max(0, Date.now() - firstTokenAt),
            taskSucceeded: false,
          });
        }
        const handleCandidateFailureResult = await handleCandidateFailure({
          ...context,
          attempt,
          err,
          assistantTextBeforeAttempt,
          skippedAfterHedge,
          nextCandidate,
          candidates,
          cursor,
          transientRetryCounts,
          isPinnedPrimary,
        });
        if (handleCandidateFailureResult === "return") return;
        if (handleCandidateFailureResult === "continue") continue;
      } finally {
        attempt.activeWinner?.releaseSlot();
        attempt.activeWinner = null;
        cleanupAttemptTimers();
        request.signal.removeEventListener("abort", onParentAbort);
      }
    }
  };

  await runCandidateChain(modelChain);

  // Wave 2 Automatic Recovery:
  // Fires in Auto mode, OR for explicit model picks only when cross-provider fallback is enabled.
  const allowWave2Recovery = shouldAllowWave2Recovery({
    isExplicitModelSelection,
    allowCrossProviderFallback: Boolean(
      agentPrefs.subagentRouting?.allowCrossProviderFallback
    ),
    step,
    hadFileEdits: toolTurn.hadFileEdits,
    rateLimited: isRateLimitOrRetryableError(stepProgress.lastErr).rateLimited,
  });
  if (allowWave2Recovery && !stepProgress.completionOk && !request.signal.aborted && stepProgress.lastErr) {
    const firstWaveInfo = isRateLimitOrRetryableError(stepProgress.lastErr);
    if (firstWaveInfo.rateLimited || firstWaveInfo.retryable) {
      send("status", {
        message: "Providers momentarily busy · Auto-switching in 1.5s...",
        rateLimited: true,
      });
      await abortableSleep(1500, request.signal);
      if (!request.signal.aborted) {
        const refreshed = await fetchLiveModels(true);
        const wave2Pool = hasImageAttachments
          ? ["auto", "nemotron-3.5-super-vl"]
          : buildDiverseFailoverBackups(
            modelChain[0],
            [
              ...resolveModelChain("balanced", refreshed.models),
              ...resolveModelChain("smartest", refreshed.models),
            ],
            6
          );
        const rawWave2Chain = wave2Pool.length > 0 ? wave2Pool : ["auto"];
        const privacyFilteredWave2 = agentPrefs.localOnlyPrivacyMode
          ? filterModelChainForLocalPrivacy(rawWave2Chain, refreshed.models)
          : rawWave2Chain;
        const wave2Chain = privacyFilteredWave2.filter((id) => {
          if (isModelOnCooldown(id)) return false;
          const meta = getClientForModel(id);
          return !getProviderRateLimitState(meta.providerId, meta.apiKey).limited;
        });
        if (wave2Chain.length > 0) {
          stepProgress.omitToolsForRetry = isFinalWrapUpStep;
          stepProgress.omitReasoningForRetry = false;
          stepProgress.coreToolsOnlyRetry = true;
          turnProgress.fallbackFrom = turnProgress.fallbackFrom || modelChain[0];
          send("status", {
            message: `Retrying automatically with ${wave2Chain[0] || "auto"}...`,
            toModel: wave2Chain[0] || "auto",
            rateLimited: true,
          });
          await runCandidateChain(wave2Chain);
        }
      }
    }
  }
}
