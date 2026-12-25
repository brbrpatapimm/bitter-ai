import "server-only";
import { randomUUID } from "node:crypto";
import type OpenAI from "openai";
import {
  getClientForModel,
  isModelOnCooldown,
  isRateLimitOrRetryableError,
  markModelTemporarilyUnavailable,
} from "@/lib/llm";
import { sanitizeHistoryAssistantText } from "@/lib/stream-guard";
import { estimateMessagesTokens, estimateTextTokens, fitMessagesToModelBudget } from "@/lib/chat/request-budget";
import {
  recordProviderUsageFromCall,
  type RawProviderUsagePayload,
  type UsageProducerContext,
} from "@/lib/metrics/usage-producer";
import type { AvailableModel } from "@/lib/models";
import type { SubagentAttemptRecord, SubagentFailureKind } from "@/lib/types";
import { getProviderIdFromModel } from "./routing";
import { reserveProviderRequest } from "./provider-slots";
import type { TeamBudgetLedger } from "./team-budget";

export function stripRawToolMarkup(text: string): string {
  return sanitizeHistoryAssistantText(text)
    .replace(/<tool_call\b[^>]*>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<tool_call\b[^>]*>[\s\S]*$/gi, "")
    .replace(/<function=[^>]*>[\s\S]*?<\/function>/gi, "")
    .trim();
}

export function getAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  if (typeof signal.reason === "string" && signal.reason.trim()) return new Error(signal.reason);
  return new Error("Aborted");
}

export function classifySubagentFailureKind(
  err: unknown,
  flags?: { aborted?: boolean; timedOut?: boolean; isClientInit?: boolean }
): SubagentFailureKind {
  if (flags?.aborted) return "aborted";
  if (flags?.timedOut) return "timeout";
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (/abort|cancel/i.test(msg)) return "aborted";
  if (/\b401\b|\b403\b|invalid api key|unauthorized|forbidden|authentication/i.test(msg)) return "auth";
  if (/\b429\b|rate[\s-]*limit|quota/i.test(msg)) return "rate_limit";
  if (/timed?\s*out/i.test(msg)) return "timeout";
  if (/cooldown/i.test(msg)) return "cooldown";
  if (/budget|allowance/i.test(msg)) return "budget";
  if (/empty report/i.test(msg)) return "empty_report";
  if (flags?.isClientInit) return "client_init";
  if (/connection|econn|enotfound|fetch failed|503|502|504/i.test(msg)) return "connection";
  return "unknown";
}

function selectCandidates(params: {
  modelChain: string[];
  pinnedModel?: string | null;
  liveModels?: AvailableModel[];
  withTools: boolean;
  allowCrossProviderFallback?: boolean;
  allowedFallbackModels?: string[];
}) {
  const pin = params.pinnedModel?.trim();
  const byId = new Map((params.liveModels ?? []).map((m) => [m.id, m]));
  const hasCatalog = Boolean(params.liveModels && params.liveModels.length > 0);

  if (pin) {
    if (hasCatalog) {
      const entry = byId.get(pin);
      if (!entry || entry.available === false) {
        throw new Error(`Pinned model "${pin}" is not available in the active catalog; fallback is blocked.`);
      }
      if (params.withTools && entry.supportsTools === false) {
        throw new Error(`Pinned model "${pin}" does not support required tools; fallback is blocked.`);
      }
      if (entry.executionStatus === "exhausted") {
        throw new Error(`Pinned model "${pin}" is exhausted; fallback is blocked.`);
      }
    }
    return { pin, candidates: [pin], requestedModel: pin };
  }

  const deduped = [...new Set(params.modelChain.filter(Boolean))];
  const requestedModel = deduped[0] || null;
  const primaryProvider = requestedModel ? getProviderIdFromModel(requestedModel) : null;
  const allowCross = params.allowCrossProviderFallback !== false;
  const allowSet =
    Array.isArray(params.allowedFallbackModels) && params.allowedFallbackModels.length > 0
      ? new Set(params.allowedFallbackModels.map((s) => s.trim()).filter(Boolean))
      : null;

  let hasEligibleModel = false;
  const eligible = deduped.filter((id, index) => {
    if (hasCatalog) {
      const entry = byId.get(id);
      if (!entry || entry.available === false || entry.executionStatus === "exhausted") return false;
      if (params.withTools && entry.supportsTools === false) return false;
    }
    if (index > 0) {
      if (allowSet && !allowSet.has(id)) return false;
      if (!allowCross && primaryProvider && getProviderIdFromModel(id) !== primaryProvider) return false;
    }
    hasEligibleModel = true;
    return !isModelOnCooldown(id);
  });

  const candidates = eligible.slice(0, 6);
  if (!candidates.length) {
    throw new Error(hasEligibleModel ? "All sub-agent models are on cooldown." : "No eligible sub-agent model.");
  }
  return { pin: undefined, candidates, requestedModel };
}

export async function callSubagentModel(params: {
  modelChain: string[];
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  tools: OpenAI.Chat.Completions.ChatCompletionTool[];
  withTools: boolean;
  maxTokens: number;
  contextWindow?: number;
  contextWindowByModel?: ReadonlyMap<string, number>;
  liveModels?: AvailableModel[];
  pinnedModel?: string | null;
  allowCrossProviderFallback?: boolean;
  allowedFallbackModels?: string[];
  teamBudget?: TeamBudgetLedger;
  reservationId?: string;
  childId?: string;
  usageContext?: UsageProducerContext;
  perStepTimeoutMs: number;
  signal: AbortSignal;
  onAttempt?: (attempt: SubagentAttemptRecord) => void;
  onModelAttempt?: (id: string) => void;
  onProviderWait?: (ms: number) => void;
  onModelUsed: (id: string) => void;
}): Promise<OpenAI.Chat.Completions.ChatCompletionMessage> {
  if (params.signal.aborted) throw getAbortError(params.signal);
  const { pin, candidates, requestedModel } = selectCandidates({
    modelChain: params.modelChain,
    pinnedModel: params.pinnedModel,
    liveModels: params.liveModels,
    withTools: params.withTools,
    allowCrossProviderFallback: params.allowCrossProviderFallback,
    allowedFallbackModels: params.allowedFallbackModels,
  });
  let lastErr: unknown = null;

  for (let idx = 0; idx < candidates.length; idx++) {
    const candidate = candidates[idx];
    if (params.signal.aborted) throw getAbortError(params.signal);

    // Never issue a provider call with zero remaining allowance
    const remainingBudgetTokens =
      params.teamBudget && params.reservationId
        ? params.teamBudget.getRemainingAllowanceForReservation(params.reservationId)
        : null;
    if (remainingBudgetTokens !== null && remainingBudgetTokens <= 0) {
      throw new Error("Child token budget exhausted before model dispatch (zero allowance blocked).");
    }

    const queuedAt = Date.now();
    const release = await reserveProviderRequest(candidate, params.signal);
    const attemptAbort = new AbortController();
    let timedOut = false;
    const onParentAbort = () => attemptAbort.abort(params.signal.reason);
    params.signal.addEventListener("abort", onParentAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      attemptAbort.abort(new Error(`Sub-agent step timed out after ${Math.round(params.perStepTimeoutMs / 1000)}s`));
    }, params.perStepTimeoutMs);

    const publicRequestId = `subreq_${randomUUID().slice(0, 12)}`;
    const tReq = Date.now();
    let phase: "client_init" | "request" = "client_init";
    try {
      if (params.signal.aborted) throw getAbortError(params.signal);
      params.onProviderWait?.(tReq - queuedAt);
      params.onModelAttempt?.(candidate);
      const { client, upstreamModel } = getClientForModel(candidate);
      phase = "request";
      const candidateWindow = params.contextWindowByModel?.get(candidate) ?? params.contextWindow;
      const requestedOutCap =
        remainingBudgetTokens !== null
          ? Math.min(params.maxTokens, Math.max(1, remainingBudgetTokens))
          : params.maxTokens;
      const fitted = fitMessagesToModelBudget({
        model: candidate,
        messages: params.messages,
        contextWindow: candidateWindow,
        tools: params.withTools ? params.tools : undefined,
        supportsTools: params.withTools,
        requestedMaxOutputTokens: requestedOutCap,
      });
      const fittedInputTokens = estimateMessagesTokens(fitted.messages);
      let effectiveMaxTokens =
        fitted.effectiveMaxOutputTokens !== null
          ? Math.min(requestedOutCap, fitted.effectiveMaxOutputTokens)
          : requestedOutCap;
      if (remainingBudgetTokens !== null) {
        const roomInReservation = remainingBudgetTokens - fittedInputTokens;
        if (roomInReservation <= 0) {
          effectiveMaxTokens = Math.min(effectiveMaxTokens, Math.max(1, Math.floor(remainingBudgetTokens * 0.25)));
        } else {
          effectiveMaxTokens = Math.min(effectiveMaxTokens, roomInReservation);
        }
      }
      if (typeof candidateWindow === "number" && Number.isFinite(candidateWindow) && candidateWindow > 0) {
        const windowRoom = Math.max(1, candidateWindow - fittedInputTokens - 128);
        if (effectiveMaxTokens > windowRoom) {
          effectiveMaxTokens = windowRoom;
          params.teamBudget?.recordFailoverClamp(
            `Clamped max_tokens to ${effectiveMaxTokens} for ${candidate} (window=${candidateWindow}, input=${fittedInputTokens}).`
          );
        }
      }
      if (effectiveMaxTokens <= 0) {
        throw new Error(`Computed non-positive max_tokens for ${candidate}; refusing zero-allowance request.`);
      }

      const resp = await client.chat.completions.create(
        {
          model: upstreamModel,
          messages: fitted.messages,
          ...(params.withTools && fitted.tools ? { tools: fitted.tools } : {}),
          max_tokens: effectiveMaxTokens,
        },
        { signal: attemptAbort.signal }
      );
      const msg = resp.choices?.[0]?.message;
      const elapsedMs = Date.now() - tReq;
      const usage = (resp as { usage?: RawProviderUsagePayload }).usage;
      const hasMeasuredUsage =
        typeof usage?.prompt_tokens === "number" && typeof usage?.completion_tokens === "number";
      const estOutTokens = estimateTextTokens(typeof msg?.content === "string" ? msg.content : "");
      const fallbackReason = requestedModel !== candidate ? `Failover from ${requestedModel} to ${candidate}` : null;
      if (params.teamBudget) {
        params.teamBudget.recordUsage({
          reservationId: params.reservationId ?? null,
          childId: params.childId ?? null,
          phase: "child",
          publicRequestId,
          inputTokens: hasMeasuredUsage ? usage.prompt_tokens! : fittedInputTokens,
          outputTokens: hasMeasuredUsage ? usage.completion_tokens! : estOutTokens,
          durationMs: elapsedMs,
          source: hasMeasuredUsage ? "measured" : "estimated",
          modelRequested: requestedModel,
          modelActual: candidate,
          fallbackReason,
        });
      }
      if (params.usageContext) {
        recordProviderUsageFromCall({
          ctx: {
            ...params.usageContext,
            childId: params.childId ?? params.usageContext.childId ?? null,
            agentRole: params.usageContext.agentRole ?? "subagent",
          },
          requestId: publicRequestId,
          providerRequestId: typeof (resp as { id?: string }).id === "string" ? (resp as { id?: string }).id : null,
          attempt: idx + 1,
          modelRequested: requestedModel || candidate,
          modelActual: candidate,
          fallbackReason,
          rawUsage: usage ?? null,
          waitMs: 0,
          activeMs: elapsedMs,
          taskSucceeded: Boolean(msg),
        });
      }
      if (msg) {
        params.onAttempt?.({
          model: candidate,
          outcome: "success",
          durationMs: elapsedMs,
          phase: "request",
          ...(fallbackReason ? { reason: fallbackReason } : {}),
        });
        params.onModelUsed(candidate);
        return msg;
      }
    } catch (err) {
      const elapsedMs = Date.now() - tReq;
      const failureKind = classifySubagentFailureKind(err, {
        aborted: params.signal.aborted,
        timedOut,
        isClientInit: phase === "client_init",
      });
      params.onAttempt?.({
        model: candidate,
        outcome: "failed",
        failureKind,
        durationMs: elapsedMs,
        phase,
        reason: failureKind,
      });
      if (params.usageContext) {
        recordProviderUsageFromCall({
          ctx: {
            ...params.usageContext,
            childId: params.childId ?? params.usageContext.childId ?? null,
            agentRole: params.usageContext.agentRole ?? "subagent",
          },
          requestId: publicRequestId,
          attempt: idx + 1,
          modelRequested: requestedModel || candidate,
          modelActual: candidate,
          fallbackReason: params.signal.aborted
            ? "aborted"
            : timedOut
              ? "timeout"
              : failureKind === "auth"
                ? "auth_error"
                : requestedModel !== candidate
                  ? `Failover from ${requestedModel} to ${candidate}`
                  : "provider_error",
          rawUsage: null,
          waitMs: elapsedMs,
          activeMs: 0,
          taskSucceeded: false,
        });
      }
      if (params.signal.aborted) {
        if (params.teamBudget && params.reservationId) {
          params.teamBudget.markReservationUnknown(params.reservationId, `Aborted during request ${publicRequestId}`);
        }
        throw getAbortError(params.signal);
      }
      lastErr =
        failureKind === "auth"
          ? new Error(`Authentication failed (401/403) for model "${candidate}". Re-authenticate or verify provider credentials.`)
          : timedOut
            ? new Error(`Sub-agent model ${candidate} timed out`)
            : err;
      if (pin) {
        throw new Error(
          `Pinned model "${pin}" failed; silent provider fallback is blocked (${lastErr instanceof Error ? lastErr.message : String(lastErr)}).`
        );
      }
      // Never blindly retry rejected credentials against other models sharing the same auth scope
      if (failureKind === "auth") {
        throw lastErr;
      }
      const info = isRateLimitOrRetryableError(lastErr);
      if (timedOut || info.retryable) markModelTemporarilyUnavailable(candidate);
    } finally {
      release();
      clearTimeout(timer);
      params.signal.removeEventListener("abort", onParentAbort);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Sub-agent model failed");
}

export function buildInitialSubagentMessages(params: {
  existingMessages?: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  role: string;
  preset: string;
  localCwd: string;
  canWrite: boolean;
  canVerify: boolean;
  systemGuidance: string;
  prompt: string;
}): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  if (params.existingMessages && params.existingMessages.length > 0) {
    return [...params.existingMessages, { role: "user", content: params.prompt }];
  }
  const perms = params.canWrite
    ? "Read, Verify, Web Research, and Write Local Files"
    : params.canVerify
      ? "Read-Only, Project Verification, & Web Research"
      : "Read-Only & Web Research";
  return [
    {
      role: "system",
      content: [
        `You are a focused Bitter AI Sub-Agent assigned the role: "${params.role}" (Preset: ${params.preset}).`,
        `Working directory: ${params.localCwd}`,
        `Permissions: ${perms}.`,
        params.systemGuidance,
        "Complete your assigned subtask thoroughly using your tools, then return a concise, high-signal, factual report (file paths, findings, code details, or changes made) for the coordinator agent.",
      ].join("\n"),
    },
    { role: "user", content: params.prompt },
  ];
}
