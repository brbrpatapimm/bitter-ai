import type OpenAI from "openai";
import { getStreamChunkIdleTimeoutMs, getStreamMaxStepDurationMs, isReasoningOrDeepThinkingModel } from "@/lib/model-failover";

interface ConsumeWinningStreamInput {
  winner: import("@/lib/chat/model-stream-types").StartedStream;
  processChunk: (chunk: import("openai/resources/chat/completions/completions").ChatCompletionChunk) => "continue" | "break";
  attempt: import("@/lib/chat/model-stream-types").ModelAttemptState;
  liveCatalogById: Map<string, import("@/lib/models").AvailableModel>;
  isDesktopControlTurn: boolean;
  request: Request;
}

export async function consumeWinningStream({
  winner,
  processChunk,
  attempt,
  liveCatalogById,
  isDesktopControlTurn,
  request,
}: ConsumeWinningStreamInput) {
  try {
    if (winner.firstChunk) {
      const action = processChunk(winner.firstChunk);
      if (action === "continue") {
        const isWinnerReasoning = isReasoningOrDeepThinkingModel(
          attempt.winningModel,
          liveCatalogById.get(attempt.winningModel)?.supportsReasoning
        );
        const chunkIdleTimeoutMs = getStreamChunkIdleTimeoutMs(
          isWinnerReasoning,
          isDesktopControlTurn
        );
        const maxStepDurationMs = getStreamMaxStepDurationMs(
          isWinnerReasoning,
          isDesktopControlTurn
        );
        const stepStreamStartedAt = Date.now();
        const nextChunkWithWatchdog = () =>
          new Promise<IteratorResult<OpenAI.Chat.Completions.ChatCompletionChunk>>(
            (resolve, reject) => {
              if (request.signal.aborted) {
                winner.abortController.abort();
                reject(new Error("Aborted by client"));
                return;
              }
              const remainingStepMs = maxStepDurationMs - (Date.now() - stepStreamStartedAt);
              if (remainingStepMs <= 0) {
                winner.abortController.abort();
                reject(new Error("Mid-stream step duration timeout (stalled upstream stream)"));
                return;
              }
              const waitMs = Math.min(chunkIdleTimeoutMs, remainingStepMs);
              let settled = false;
              const onAbort = () => {
                if (settled) return;
                settled = true;
                clearTimeout(idleTimer);
                winner.abortController.abort();
                reject(new Error("Aborted by client"));
              };
              const idleTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                request.signal.removeEventListener("abort", onAbort);
                winner.abortController.abort();
                reject(
                  new Error(
                    `Mid-stream idle timeout after ${Math.round(waitMs / 1000)}s (stalled upstream stream)`
                  )
                );
              }, waitMs);
              request.signal.addEventListener("abort", onAbort, { once: true });
              winner.iterator.next().then(
                (res) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(idleTimer);
                  request.signal.removeEventListener("abort", onAbort);
                  resolve(res);
                },
                (err) => {
                  if (settled) return;
                  settled = true;
                  clearTimeout(idleTimer);
                  request.signal.removeEventListener("abort", onAbort);
                  reject(err);
                }
              );
            }
          );
        const drainWinningIterator = async () => {
          while (true) {
            const next = await nextChunkWithWatchdog();
            if (next.done) break;
            if (processChunk(next.value) === "break") break;
          }
        };
        await drainWinningIterator();
      }
    }
  } finally {
    void winner.iterator.return?.(undefined).catch(() => { });
    winner.releaseSlot();
    attempt.activeWinner = null;
  }
}
