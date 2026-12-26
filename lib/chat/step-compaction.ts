import type OpenAI from "openai";
import { type ChatCompressionMessage } from "@/lib/bitter-guards";
import { computeContextBudgetStats, microCompactConversationHistory, semanticCompactConversationHistory } from "@/lib/context-compactor";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface PrepareStepContextInput {
  computeStepBudgetChars: () => 420000 | 96000 | 44000;
  step: number;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  chatMessages: PreparedChatTurn["chatMessages"];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  fastSemanticSummarizer: ((transcriptText: string, deterministicDraft: string) => Promise<string | null>) | undefined;
  fileReadDedupCache: import("@/lib/efficiency-engine").FileReadDedupCache;
  loopBreaker?: import("@/lib/guards/loop-breaker").ToolLoopBreaker;
  modelChain: PreparedChatTurn["modelChain"];
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
}

export async function prepareStepContext({
  computeStepBudgetChars,
  step,
  send,
  chatMessages,
  turnProgress,
  fastSemanticSummarizer,
  fileReadDedupCache,
  loopBreaker,
  modelChain,
  traceRecorder,
}: PrepareStepContextInput) {
  const stepCompressBudget = computeStepBudgetChars();
  if (step === 0) {
    send(
      "context_stats",
      computeContextBudgetStats(
        chatMessages as unknown as ChatCompressionMessage[],
        stepCompressBudget
      )
    );
  } else {
    // Tier 1: Zero-LLM Micro-Compaction prunes stale read-only built-in & MCP payloads.
    // Only trigger when context usage is actually meaningful so high-context models (420K chars)
    // do NOT wipe freshly read specs/source files and trigger exact_repeat re-read spirals!
    const statsBeforeTier1 = computeContextBudgetStats(
      chatMessages as unknown as ChatCompressionMessage[],
      stepCompressBudget
    );
    const isHighContextBudget = stepCompressBudget >= 200_000;
    const microTriggerChars = isHighContextBudget
      ? Math.round(stepCompressBudget * 0.4)
      : Math.round(stepCompressBudget * 0.55);
    if (step >= 2 && statsBeforeTier1.usedChars >= microTriggerChars) {
      const microOptions = isHighContextBudget
        ? { keepRecentMessages: 26, minToolCharsToPrune: 650 }
        : { keepRecentMessages: 14, minToolCharsToPrune: 650 };
      const microRes = microCompactConversationHistory(
        chatMessages as unknown as ChatCompressionMessage[],
        microOptions
      );
      if (microRes.compactedCount > 0) {
        chatMessages.splice(
          0,
          chatMessages.length,
          ...(microRes.messages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
        );
        // Allow legitimately re-reading any file whose payload micro-compaction just pruned.
        loopBreaker?.clearReadCaches();
        if (microRes.savedPct >= 10) {
          send("context_compacted", {
            tier: "micro",
            manual: false,
            usedLlm: false,
            beforeChars: microRes.beforeChars,
            afterChars: microRes.afterChars,
            savedPct: microRes.savedPct,
            prunedTools: microRes.compactedCount,
          });
        }
      }
    }

    // Tier 2: Structured LLM Semantic Auto-Compaction + Dead-End Ledger when over budget.
    // Guard against compaction-amnesia spirals: enforce >=8-step cooldown unless hard 1.35x ceiling
    // is breached, and only reset the stateful ACP session when genuinely heavy history was dropped.
    const statsBeforeTier2 = computeContextBudgetStats(
      chatMessages as unknown as ChatCompressionMessage[],
      stepCompressBudget
    );
    const tier2CooldownReady =
      step - turnProgress.lastSemanticCompactStep >= 8 ||
      statsBeforeTier2.usedChars > Math.round(stepCompressBudget * 1.35);
    if (statsBeforeTier2.usedChars > stepCompressBudget && tier2CooldownReady) {
      const semRes = await semanticCompactConversationHistory(
        chatMessages as unknown as ChatCompressionMessage[],
        {
          maxChars: stepCompressBudget,
          force: false,
          keepRecentGroups: 3,
          llmSummarize: fastSemanticSummarizer,
        }
      );
      chatMessages.splice(
        0,
        chatMessages.length,
        ...(semRes.messages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
      );
      if (semRes.compacted) {
        turnProgress.lastSemanticCompactStep = step;
        fileReadDedupCache.invalidateAll();
        loopBreaker?.clearReadCaches();
        const isHighContextAcpActive = /^antigravity::/i.test(
          turnProgress.stickyWorkingModel || modelChain[0] || ""
        );
        if (
          semRes.droppedGroups >= 3 &&
          semRes.savedPct >= 30 &&
          (!isHighContextAcpActive || semRes.beforeChars >= 360_000)
        ) {
          // Reset stateful server-side ACP session ONLY when compaction trimmed genuinely heavy history
          turnProgress.forceFreshAcpSessionNextStep = true;
        }
        traceRecorder.recordGuard(
          `context_compact:auto_${semRes.usedLlm ? "llm" : "deterministic"}`
        );
        send("context_compacted", {
          tier: "semantic",
          manual: false,
          usedLlm: semRes.usedLlm,
          beforeChars: semRes.beforeChars,
          afterChars: semRes.afterChars,
          savedPct: semRes.savedPct,
          deadEndsCount: semRes.deadEndsCount,
          telemetry: semRes.telemetry,
        });
      }
    }

    send(
      "context_stats",
      computeContextBudgetStats(
        chatMessages as unknown as ChatCompressionMessage[],
        stepCompressBudget
      )
    );
  }
}
