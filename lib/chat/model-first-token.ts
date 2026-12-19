import type { StartedStream } from "@/lib/chat/model-stream-types";
import { getClientForModel } from "@/lib/llm";
import { acquireProviderSlot, getProviderRateLimitState } from "@/lib/provider-queue";

interface CreateFirstTokenRaceInput {
  attemptAbort: AbortController;
  attempt: import("@/lib/chat/model-stream-types").ModelAttemptState;
  request: Request;
  isExplicitModelSelection: boolean;
  explicitPrimaryModel: string | null;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  buildReqPayload: (targetModel: string) => import("openai/resources/chat/completions/completions").ChatCompletionCreateParamsStreaming;
  hasMoreFallbacks: boolean;
  primaryTimeoutMs: number;
  candidateModel: string;
  canHedge: boolean;
  nextCandidate: string | null;
  liveCatalogById: Map<string, import("@/lib/models").AvailableModel>;
  desktopHedgeDelayMs: number;
  backupTimeoutMs: number;
}

export function createFirstTokenRace({
  attemptAbort,
  attempt,
  request,
  isExplicitModelSelection,
  explicitPrimaryModel,
  send,
  buildReqPayload,
  hasMoreFallbacks,
  primaryTimeoutMs,
  candidateModel,
  canHedge,
  nextCandidate,
  liveCatalogById,
  desktopHedgeDelayMs,
  backupTimeoutMs,
}: CreateFirstTokenRaceInput) {
  const onParentAbort = () => {
    attemptAbort.abort();
    attempt.backupAbort?.abort();
  };
  request.signal.addEventListener("abort", onParentAbort, { once: true });

  const cleanupAttemptTimers = () => {
    if (attempt.primaryTimer) {
      clearTimeout(attempt.primaryTimer);
      attempt.primaryTimer = null;
    }
    if (attempt.hedgeTimer) {
      clearTimeout(attempt.hedgeTimer);
      attempt.hedgeTimer = null;
    }
    if (attempt.backupTimer) {
      clearTimeout(attempt.backupTimer);
      attempt.backupTimer = null;
    }
  };

  const startModelFirstChunk = async (
    targetModel: string,
    role: "primary" | "backup",
    abortCtrl: AbortController
  ): Promise<StartedStream> => {
    const clientMeta = getClientForModel(targetModel);
    if (isExplicitModelSelection && targetModel === explicitPrimaryModel) {
      const rlState = getProviderRateLimitState(clientMeta.providerId, clientMeta.apiKey);
      if (rlState.limited) {
        const waitSec = Math.max(1, Math.ceil(rlState.remainingMs / 1000));
        throw Object.assign(
          new Error(
            `Rate limited by ${clientMeta.providerName}. Wait ${waitSec}s or switch model.`
          ),
          { status: 429 }
        );
      }
    }

    const releaseSlot = await acquireProviderSlot(clientMeta.providerId, {
      maxConcurrency: clientMeta.maxConcurrency,
      signal: abortCtrl.signal,
      onWait: () => {
        send("status", { message: "Waiting for slot" });
      },
    });

    try {
      const reqPayload = buildReqPayload(targetModel);
      const completion = await clientMeta.client.chat.completions.create(
        reqPayload,
        { signal: abortCtrl.signal }
      );
      const iterator = completion[Symbol.asyncIterator]();
      const firstNext = await iterator.next();
      return {
        model: targetModel,
        role,
        iterator,
        firstChunk: firstNext.done ? null : firstNext.value,
        abortController: abortCtrl,
        releaseSlot,
      };
    } catch (err) {
      releaseSlot();
      throw err;
    }
  };

  const raceFirstToken = (): Promise<StartedStream> =>
    new Promise<StartedStream>((resolve, reject) => {
      let settled = false;
      let activeCount = 1;
      let primaryErr: unknown = null;

      const win = (started: StartedStream) => {
        if (settled) {
          started.abortController.abort();
          void started.iterator.return?.(undefined).catch(() => { });
          started.releaseSlot();
          return;
        }
        settled = true;
        cleanupAttemptTimers();
        if (started.role === "primary") {
          attempt.backupAbort?.abort();
        } else {
          attemptAbort.abort();
        }
        resolve(started);
      };

      const fail = (err: unknown, role: "primary" | "backup") => {
        if (settled) return;
        if (role === "primary") {
          primaryErr = err;
        } else {
          attempt.backupErr = err;
        }
        activeCount -= 1;
        if (activeCount <= 0) {
          settled = true;
          cleanupAttemptTimers();
          reject(primaryErr ?? err);
        }
      };

      if (hasMoreFallbacks) {
        attempt.primaryTimer = setTimeout(() => {
          attempt.timedOutBeforeFirstToken = true;
          attemptAbort.abort();
        }, primaryTimeoutMs);
      }

      void startModelFirstChunk(candidateModel, "primary", attemptAbort).then(
        win,
        (err) => {
          if (attempt.hedgeTimer) {
            clearTimeout(attempt.hedgeTimer);
            attempt.hedgeTimer = null;
          }
          fail(err, "primary");
        }
      );

      if (canHedge && nextCandidate) {
        attempt.hedgeTimer = setTimeout(() => {
          if (settled || request.signal.aborted) return;
          activeCount += 1;
          attempt.backupAbort = new AbortController();
          const backupMeta = liveCatalogById.get(nextCandidate);
          const backupLabel = (backupMeta?.name || nextCandidate).replace(
            "::",
            " / "
          );
          send("status", {
            message: `Model slow (>${Math.round(desktopHedgeDelayMs / 1000)}s) · Racing ${backupLabel} in parallel...`,
            fromModel: candidateModel,
            toModel: nextCandidate,
          });
          attempt.backupTimer = setTimeout(() => {
            attempt.backupTimedOut = true;
            attempt.backupAbort?.abort();
          }, backupTimeoutMs);
          void startModelFirstChunk(nextCandidate, "backup", attempt.backupAbort).then(
            win,
            (err) => fail(err, "backup")
          );
        }, desktopHedgeDelayMs);
      }
    });

  return { raceFirstToken, cleanupAttemptTimers, onParentAbort };
}
