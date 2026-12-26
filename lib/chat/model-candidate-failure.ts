import { abortableSleep } from "@/lib/chat/abortable-sleep";
import { getClientForModel, isModelOnCooldown, isRateLimitOrRetryableError, markModelTemporarilyUnavailable } from "@/lib/llm";
import { recordProviderRateLimit } from "@/lib/provider-queue";
import { emitModelFallbackEvent, type TimelineProducerContext } from "@/lib/workflow/timeline-producer";

const STALE_MODEL_COOLDOWN_MS = 30 * 60_000;

function isStaleModelError(status: number | undefined, msgLower: string): boolean {
  return (
    status === 404 ||
    msgLower.includes("model_not_found") ||
    msgLower.includes("not found or removed upstream")
  );
}

function coolDownCandidates(
  candidates: string[],
  skipped: Set<string>,
  failedModel: string,
  matchesProvider: (model: string) => boolean,
  cooldownMs: number,
) {
  for (const candidate of candidates) {
    if (candidate === failedModel || !matchesProvider(candidate)) continue;
    skipped.add(candidate);
    markModelTemporarilyUnavailable(candidate, cooldownMs);
  }
}

export interface CandidateClientMeta {
  providerId: string;
  providerName: string;
  apiKey: string;
}

interface HandleCandidateFailureInput {
  attempt: import("@/lib/chat/model-stream-types").ModelAttemptState;
  stepProgress: import("@/lib/chat/turn-progress").TurnStepProgress;
  err: unknown;
  request: Request;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  assistantTextBeforeAttempt: string;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  toolCallMap: Map<number, { id: string; name: string; arguments: string; }>;
  skippedAfterHedge: Set<string>;
  nextCandidate: string | null;
  candidates: string[];
  cursor: { index: number; };
  liveCatalogById: Map<string, import("@/lib/models").AvailableModel>;
  mcpBindings: import("@/lib/mcp-client").ActiveMcpToolBinding[];
  hasImageAttachments: boolean;
  transientRetryCounts: Map<string, number>;
  isExplicitModelSelection: boolean;
  earlyComplexity: import("@/lib/complexity-router").TurnComplexityDecision;
  isPinnedPrimary: boolean;
  isFinalWrapUpStep: boolean;
  timelineContext?: TimelineProducerContext;
  /** Narrow metadata lookup boundary; defaults to getClientForModel in production. */
  resolveClientMeta?: (modelId: string) => CandidateClientMeta;
  /** Pre-resolved known secrets to avoid re-reading host DPAPI/profile storage on error paths. */
  knownSecrets?: string[];
}

export async function handleCandidateFailure({
  attempt,
  stepProgress,
  err,
  request,
  toolTurn,
  assistantTextBeforeAttempt,
  send,
  toolCallMap,
  skippedAfterHedge,
  nextCandidate,
  candidates,
  cursor,
  liveCatalogById,
  mcpBindings,
  hasImageAttachments,
  transientRetryCounts,
  isExplicitModelSelection,
  earlyComplexity,
  isPinnedPrimary,
  isFinalWrapUpStep,
  timelineContext,
  resolveClientMeta,
  knownSecrets,
}: HandleCandidateFailureInput) {
  const lookupClientMeta: (modelId: string) => CandidateClientMeta =
    resolveClientMeta ?? getClientForModel;
  const errorClassifyOpts = knownSecrets !== undefined ? { knownSecrets } : undefined;
  const isPrimaryFirstTokenTimeout =
    attempt.timedOutBeforeFirstToken && attempt.winnerRole === "primary";
  stepProgress.lastErr = isPrimaryFirstTokenTimeout
    ? new Error(`Model ${attempt.winningModel} timed out waiting for first token`)
    : err;
  if (request.signal.aborted) return "return" as const;

  const prepareFallbackAfterFailure = () => {
    // Roll back any leaked/partial text emitted during the failed or looping attempt
    if (toolTurn.assistantText !== assistantTextBeforeAttempt) {
      toolTurn.assistantText = assistantTextBeforeAttempt;
      stepProgress.stepText = "";
      send("replace_text", { text: toolTurn.assistantText });
    }
    toolCallMap.clear();

    if (attempt.winnerRole === "backup") {
      skippedAfterHedge.add(attempt.winningModel);
    }

    // If parallel hedged backup also failed during attempt 0, put it on cooldown and skip double-trying it
    if (nextCandidate && (attempt.backupErr !== null || attempt.backupTimedOut)) {
      const backupInfo = isRateLimitOrRetryableError(attempt.backupErr, errorClassifyOpts);
      const backupStatus =
        typeof attempt.backupErr === "object" && attempt.backupErr !== null && "status" in attempt.backupErr
          ? Number((attempt.backupErr as { status?: unknown }).status)
          : undefined;
      const backupStale = isStaleModelError(backupStatus, backupInfo.message.toLowerCase());
      if (attempt.backupTimedOut || backupInfo.retryable || backupStale) {
        markModelTemporarilyUnavailable(
          nextCandidate,
          backupStale
            ? STALE_MODEL_COOLDOWN_MS
            : backupInfo.rateLimited
              ? 60_000
              : 90_000
        );
      }
      skippedAfterHedge.add(nextCandidate);
    }

    const followUpCandidate =
      candidates
        .slice(cursor.index + 1)
        .find((id) => !skippedAfterHedge.has(id) && !isModelOnCooldown(id)) ?? null;
    const hasFollowUp = followUpCandidate !== null;

    const errMsg =
      stepProgress.lastErr instanceof Error ? stepProgress.lastErr.message.toLowerCase() : "";

    const errStatus =
      typeof stepProgress.lastErr === "object" && stepProgress.lastErr !== null && "status" in stepProgress.lastErr
        ? Number((stepProgress.lastErr as { status?: unknown }).status)
        : undefined;
    return { followUpCandidate, hasFollowUp, errMsg, errStatus };
  };
  const { followUpCandidate, hasFollowUp, errMsg, errStatus } = prepareFallbackAfterFailure();
  const retryRejectedModel = () => {
    // If a model entered a self-talk monologue loop or resolved to a safety classifier / roleplay model, switch immediately to next healthy model
    if (attempt.monologueLoopReason || attempt.nonAgentModelReason) {
      if (attempt.nonAgentModelReason || !isExplicitModelSelection) {
        markModelTemporarilyUnavailable(attempt.winningModel, 90_000);
        if (toolTurn.modelUsed && toolTurn.modelUsed !== attempt.winningModel) {
          markModelTemporarilyUnavailable(toolTurn.modelUsed, 90_000);
        }
      }
      if (attempt.nonAgentModelReason?.startsWith("non_agent_model:")) {
        const rejectedResolved = attempt.nonAgentModelReason.slice("non_agent_model:".length).trim();
        if (rejectedResolved) {
          markModelTemporarilyUnavailable(rejectedResolved, 90_000);
        }
      }
      if (hasFollowUp && followUpCandidate) {
        const nextLabel =
          liveCatalogById.get(followUpCandidate)?.name || followUpCandidate;
        send("status", {
          message: attempt.nonAgentModelReason
            ? `Bypassed safety classifier · Switching to ${nextLabel}...`
            : `Model looped internally · Auto-switching to ${nextLabel}...`,
          fromModel: attempt.winningModel,
          toModel: followUpCandidate,
        });
        stepProgress.omitToolsForRetry = false;
        stepProgress.omitReasoningForRetry = true;
        stepProgress.coreToolsOnlyRetry = false;
        return "continue" as const;
      }
      // Last model in chain: retry once without reasoning_effort
      if (!stepProgress.omitReasoningForRetry && attempt.winnerRole === "primary") {
        stepProgress.omitReasoningForRetry = true;
        cursor.index -= 1;
        return "continue" as const;
      }
      return "return" as const;
    }
  };
  const retryRejectedModelResult = retryRejectedModel();
  if (retryRejectedModelResult !== undefined) return retryRejectedModelResult;
  const retryCompatibleRequest = () => {
    // If a model rejects `reasoning_effort` with HTTP 400, retry the same model once without `reasoning_effort`
    if (
      attempt.winnerRole === "primary" &&
      errStatus === 400 &&
      !stepProgress.omitReasoningForRetry &&
      liveCatalogById.get(attempt.winningModel)?.supportsReasoning
    ) {
      stepProgress.omitReasoningForRetry = true;
      cursor.index -= 1;
      return "continue" as const;
    }

    // If a provider rejects MCP tool schemas with HTTP 400, retry once with core built-in tools only
    if (
      attempt.winnerRole === "primary" &&
      errStatus === 400 &&
      !stepProgress.coreToolsOnlyRetry &&
      mcpBindings.length > 0
    ) {
      stepProgress.coreToolsOnlyRetry = true;
      cursor.index -= 1;
      return "continue" as const;
    }

    // If a model rejects tool definitions (vision or chat-only model), retry THAT model without tools
    if (
      attempt.winnerRole === "primary" &&
      !stepProgress.omitToolsForRetry &&
      (errMsg.includes("lacks tool") ||
        (hasImageAttachments &&
          (errMsg.includes("tool") || errMsg.includes("function"))))
    ) {
      stepProgress.omitToolsForRetry = true;
      cursor.index -= 1;
      return "continue" as const;
    }
  };
  const retryCompatibleRequestResult = retryCompatibleRequest();
  if (retryCompatibleRequestResult !== undefined) return retryCompatibleRequestResult;
  const classifyProviderFailure = () => {
    const lacksVision =
      errMsg.includes("lacks vision") ||
      errMsg.includes("vision") ||
      errMsg.includes("image") ||
      errMsg.includes("multimodal");

    const info = isRateLimitOrRetryableError(stepProgress.lastErr, errorClassifyOpts);
    const failedMeta = lookupClientMeta(attempt.winningModel);
    const isHardQuotaError =
      /\b(individual quota reached|quota(?:\s+has\s+been)?\s+(?:reached|exceeded|exhausted)|out of quota|no quota|model quota|usage limit|credit balance|upgrade your subscription|limit reached for this model)\b/i.test(
        errMsg
      );
    const isPerModelAntigravityQuota =
      attempt.winningModel.startsWith("antigravity::") && (info.rateLimited || isHardQuotaError);
    return { lacksVision, info, failedMeta, isHardQuotaError, isPerModelAntigravityQuota };
  };
  const { lacksVision, info, failedMeta, isHardQuotaError, isPerModelAntigravityQuota } = classifyProviderFailure();
  const retryTransientProviderFailure = async () => {
    // For transient rate-limit / gateway hiccups / ACP session resets (NOT hard quota exhaustion),
    // auto-wait & retry the chosen model up to 2 times before failing over so marathon turns
    // automatically resume without forcing the user to type "lanjut".
    const planTransientRetry = () => {
      const priorRetries = transientRetryCounts.get(attempt.winningModel) ?? 0;
      const isDeadCustomGateway =
        attempt.winningModel.startsWith("custom-") && !info.rateLimited && !isExplicitModelSelection;
      const isMidStreamTimeout =
        errMsg.includes("mid-stream idle timeout") ||
        errMsg.includes("mid-stream step duration timeout") ||
        errMsg.includes("timed out after");
      const maxAutoRetries =
        ((earlyComplexity.tier === "instant" && !isExplicitModelSelection) || isDeadCustomGateway) &&
          hasFollowUp
          ? 0
          : isPrimaryFirstTokenTimeout || isMidStreamTimeout
            ? hasFollowUp
              ? 0
              : 1
            : isPinnedPrimary
              ? info.rateLimited
                ? 3
                : 2
              : 1;
      const canAutoWaitRateLimit =
        !info.rateLimited ||
        info.retryAfterMs === null ||
        info.retryAfterMs <= 30_000;
      return { priorRetries, maxAutoRetries, canAutoWaitRateLimit };
    };
    const { priorRetries, maxAutoRetries, canAutoWaitRateLimit } = planTransientRetry();
    if (
      attempt.winnerRole === "primary" &&
      !isHardQuotaError &&
      canAutoWaitRateLimit &&
      (info.transientRetryable || info.rateLimited || isPrimaryFirstTokenTimeout) &&
      priorRetries < maxAutoRetries &&
      !request.signal.aborted
    ) {
      transientRetryCounts.set(attempt.winningModel, priorRetries + 1);
      const baseWait = priorRetries === 0 ? 2_500 : priorRetries === 1 ? 6_000 : 12_000;
      const retryWaitMs = info.rateLimited && info.retryAfterMs
        ? Math.min(30_000, Math.max(2_000, info.retryAfterMs))
        : Math.min(12_000, Math.max(baseWait, info.retryAfterMs ?? baseWait));
      send("status", {
        message: `Transient ${info.rateLimited ? "rate limit" : "gateway hiccup"} · auto-resuming ${(liveCatalogById.get(attempt.winningModel)?.name || attempt.winningModel).replace("::", " / ")} in ${Math.round(retryWaitMs / 1000)}s...`,
      });
      await abortableSleep(retryWaitMs, request.signal);
      if (!request.signal.aborted) {
        cursor.index -= 1;
        return "continue" as const;
      }
    }
  };
  const retryTransientProviderFailureResult = await retryTransientProviderFailure();
  if (retryTransientProviderFailureResult !== undefined) return retryTransientProviderFailureResult;
  const applyProviderCooldown = () => {
    if (info.rateLimited && !isPerModelAntigravityQuota) {
      recordProviderRateLimit(
        failedMeta.providerId,
        failedMeta.apiKey,
        info.retryAfterMs
      );
    }
    const staleModel = isStaleModelError(errStatus, errMsg);
    if (isPrimaryFirstTokenTimeout || info.retryable || isHardQuotaError || staleModel) {
      markModelTemporarilyUnavailable(
        attempt.winningModel,
        staleModel
          ? STALE_MODEL_COOLDOWN_MS
          : isHardQuotaError
            ? 300_000
            : info.rateLimited
              ? 60_000
              : 90_000
      );
      // If a custom-* gateway (e.g. offline local proxy/router) fails with a non-rate-limit hiccup,
      // skip & cool down all sibling models on that same custom prefix so failover jumps to a healthy provider immediately.
      if (attempt.winningModel.startsWith("custom-") && !info.rateLimited) {
        const customPrefix = attempt.winningModel.slice(0, attempt.winningModel.indexOf("::") + 2);
        if (customPrefix.length > 2) {
          coolDownCandidates(candidates, skippedAfterHedge, attempt.winningModel, (cid) => cid.startsWith(customPrefix), 90_000);
        }
      }
      // If OpenRouter Free hits a 429 rate limit, skip & cool down sibling openrouter:: models
      // (they share the same per-minute free RPM bucket) so failover jumps to Antigravity / FreeLLMAPI immediately.
      if (attempt.winningModel.startsWith("openrouter::") && info.rateLimited) {
        coolDownCandidates(candidates, skippedAfterHedge, attempt.winningModel, (cid) => cid.startsWith("openrouter::"), 45_000);
      }
      // If an Antigravity Claude model hits hard quota, also skip & cool down sibling Claude variants so failover jumps directly to Gemini
      if (isPerModelAntigravityQuota && isHardQuotaError && /claude/i.test(attempt.winningModel)) {
        coolDownCandidates(candidates, skippedAfterHedge, attempt.winningModel, (cid) => cid.startsWith("antigravity::") && /claude/i.test(cid), 300_000);
      }
    }
  };
  applyProviderCooldown();
  const selectNextAttempt = () => {
    const effectiveFollowUp =
      candidates
        .slice(cursor.index + 1)
        .find((id) => !skippedAfterHedge.has(id) && !isModelOnCooldown(id)) ?? null;

    if (
      (!info.retryable && !lacksVision && !attempt.timedOutBeforeFirstToken && !isHardQuotaError) ||
      !effectiveFollowUp
    ) {
      return "return" as const;
    }

    // Notify user cleanly in real-time while seamlessly switching to the next healthy model
    if (effectiveFollowUp) {
      const rawMeta = liveCatalogById.get(effectiveFollowUp);
      const followMeta = lookupClientMeta(effectiveFollowUp);
      const nextLabel = (rawMeta?.name || effectiveFollowUp).replace("::", " / ");
      const failedLabel = (liveCatalogById.get(attempt.winningModel)?.name || attempt.winningModel).replace("::", " / ");
      const statusNote = isHardQuotaError
        ? `${failedLabel} quota reached · auto-switched to ${nextLabel}`
        : info.rateLimited
          ? `Rate limited · switched to ${nextLabel} (${followMeta.providerName})`
          : attempt.timedOutBeforeFirstToken
            ? `Slow response · switched to ${nextLabel}`
            : `Busy · switched to ${nextLabel}`;
      send("status", {
        message: statusNote,
        fromModel: attempt.winningModel,
        toModel: effectiveFollowUp,
        rateLimited: info.rateLimited,
      });
      if (timelineContext) {
        emitModelFallbackEvent(timelineContext, {
          fromModel: attempt.winningModel,
          toModel: effectiveFollowUp,
          reasonCode: isHardQuotaError
            ? "quota"
            : info.rateLimited
              ? "rate_limit"
              : attempt.timedOutBeforeFirstToken
                ? "timeout"
                : "provider_fallback",
          summary: statusNote,
        });
      }
    }
  };
  const selectNextAttemptResult = selectNextAttempt();
  if (selectNextAttemptResult !== undefined) return selectNextAttemptResult;
  stepProgress.omitToolsForRetry = isFinalWrapUpStep;
  stepProgress.omitReasoningForRetry = false;
  stepProgress.coreToolsOnlyRetry = false;
}
