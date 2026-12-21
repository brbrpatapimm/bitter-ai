import type OpenAI from "openai";
import { type ChatCompressionMessage } from "@/lib/bitter-guards";
import { computeContextBudgetStats, semanticCompactConversationHistory } from "@/lib/context-compactor";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CompactOnRequestInput {
  isManualCompactTurn: PreparedChatTurn["isManualCompactTurn"];
  computeStepBudgetChars: () => 420000 | 96000 | 44000;
  chatMessages: PreparedChatTurn["chatMessages"];
  fastSemanticSummarizer: ((transcriptText: string, deterministicDraft: string) => Promise<string | null>) | undefined;
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  traceRecorder: import("@/lib/chat/turn-state").TurnTraceRecorder;
  send: import("@/lib/chat/sse-emitter").ChatSseEmitter;
  manualCompactRestPrompt: PreparedChatTurn["manualCompactRestPrompt"];
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
}

export async function compactOnRequest({
  isManualCompactTurn,
  computeStepBudgetChars,
  chatMessages,
  fastSemanticSummarizer,
  turnProgress,
  traceRecorder,
  send,
  manualCompactRestPrompt,
  toolTurn,
}: CompactOnRequestInput) {
  if (isManualCompactTurn) {
    const budget = computeStepBudgetChars();
    const compactRes = await semanticCompactConversationHistory(
      chatMessages as unknown as ChatCompressionMessage[],
      {
        maxChars: budget,
        force: true,
        keepRecentGroups: 2,
        llmSummarize: fastSemanticSummarizer,
      }
    );
    if (compactRes.compacted) {
      turnProgress.forceFreshAcpSessionNextStep = true;
      chatMessages.splice(
        0,
        chatMessages.length,
        ...(compactRes.messages as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[])
      );
      traceRecorder.recordGuard(
        `context_compact:manual_${compactRes.usedLlm ? "llm" : "deterministic"}`
      );
    }
    send("context_compacted", {
      tier: "semantic",
      manual: true,
      usedLlm: compactRes.usedLlm,
      beforeChars: compactRes.beforeChars,
      afterChars: compactRes.afterChars,
      savedPct: compactRes.savedPct,
      deadEndsCount: compactRes.deadEndsCount,
      telemetry: compactRes.telemetry,
    });
    send(
      "context_stats",
      computeContextBudgetStats(
        chatMessages as unknown as ChatCompressionMessage[],
        budget
      )
    );
    if (!manualCompactRestPrompt) {
      const summaryPreview = compactRes.summaryBlock
        ? `\n\n${compactRes.summaryBlock}`
        : "";
      const msgOut = compactRes.compacted
        ? `Konteks sesi berhasil dipadatkan (**-${compactRes.savedPct}%**, \`${Math.round(compactRes.beforeChars / 4).toLocaleString()} -> ${Math.round(compactRes.afterChars / 4).toLocaleString()} est. tokens\`, mode: ${compactRes.usedLlm ? "Semantic LLM" : "Structured Deterministic"}, Dead-End Ledger: ${compactRes.deadEndsCount} item). Siap lanjut ke langkah berikutnya.${summaryPreview}`
        : `Konteks sesi saat ini sudah ringkas (\`${Math.round(compactRes.beforeChars / 4).toLocaleString()} est. tokens\`), belum ada histori panjang yang perlu dipadatkan.`;
      toolTurn.assistantText = msgOut;
      send("text", { text: msgOut });
      turnProgress.forceFinalWrapUp = true;
    }
  }
}
