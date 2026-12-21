import type OpenAI from "openai";
import { detectMonologueLoop, sanitizeHistoryAssistantText, shouldInjectResumeCheckpoint } from "@/lib/stream-guard";
import { stabilizeSystemPromptForPrefixCache } from "@/lib/context-compactor";
import {
  forkSessionSnapshot,
  formatRecoveryStatusNotice,
  readSessionRecoverySnapshot,
  reconcileSessionAfterRestart,
} from "@/lib/chat/session-recovery";

const legacyRefusals = [
  "menunggu konfirmasi anda",
  "menunggu anda klik run",
  "klik tombol konfirmasi",
  "mode /plan (read-only)",
  "tidak tersedia selama mode /plan",
  "nonaktifkan toggle plan mode",
  "anda mengirim `/plan`",
  "anda mengirim /plan",
  "menyertakan `/plan`",
  "menyertakan /plan",
  "plan mode is active (read-only)",
];

interface PrepareChatHistoryInput {
  historyRows: ({ id: string; role: string; content: string; tool_calls: unknown; } | { role: string; content: string; tool_calls: null; })[];
  isLocalMode: boolean;
  message: string;
  systemPrompt: string;
  conversationId?: string;
  recoveryDataDir?: string;
}

export function prepareChatHistory({ historyRows, isLocalMode, message, systemPrompt, conversationId, recoveryDataDir }: PrepareChatHistoryInput) {
  const filteredHistory = [...(historyRows ?? [])]
    .reverse()
    .filter((r) => r.role === "user" || r.role === "assistant")
    .filter((r) => {
      if (r.role === "assistant") {
        const lower = r.content.toLowerCase();
        // Strip legacy cloud-refusal, obsolete confirmation-waiting, or stale read-only /plan refusals so the model doesn't mimic them
        if (
          legacyRefusals.some((phrase) => lower.includes(phrase)) ||
          (lower.includes("/control-device") &&
            (lower.includes("terkunci") ||
              lower.includes("strictly locked") ||
              lower.includes("belum aktif")))
        ) {
          return false;
        }
        if (
          isLocalMode &&
          (lower.includes("workspace cloud") ||
            lower.includes("cloud workspace") ||
            lower.includes("berjalan di cloud"))
        ) {
          return false;
        }
      }
      return Boolean(r.content?.trim());
    })
    .map((r) => ({
      role: r.role as "user" | "assistant",
      content:
        r.role === "assistant"
          ? sanitizeHistoryAssistantText(r.content)
          : r.content,
    }))
    .filter((r) => {
      if (!r.content?.trim()) return false;
      if (r.role === "assistant" && detectMonologueLoop(r.content).isLoop) {
        return false;
      }
      return true;
    });

  const lastHistoryAssistant = [...filteredHistory]
    .reverse()
    .find((m) => m.role === "assistant");
  const resumeCheckpointBlock =
    lastHistoryAssistant &&
    shouldInjectResumeCheckpoint(message, lastHistoryAssistant.content)
      ? [
          "",
          "<resume_checkpoint>",
          "The previous assistant turn was interrupted mid-execution and partial progress was saved in the conversation history above.",
          "Resume seamlessly from the first incomplete step (check the 'Resume checkpoint' / completed file actions above and verify disk state only where needed). Do NOT repeat already-completed steps or re-create files that were already written unless fixing an error.",
          "</resume_checkpoint>",
        ].join("\n")
      : "";

  let recoveryNoticeBlock = "";
  if (conversationId) {
    try {
      const { snapshot } = readSessionRecoverySnapshot(conversationId, recoveryDataDir);
      const effectiveSnapshot =
        snapshot &&
        snapshot.pendingOperations.some(
          (op) => op.status === "started" || op.status === "not_started"
        )
          ? reconcileSessionAfterRestart({
              conversationId,
              baseDataDir: recoveryDataDir,
            }).snapshot
          : snapshot;
      const notice = formatRecoveryStatusNotice(effectiveSnapshot);
      if (notice) recoveryNoticeBlock = `\n\n${notice}`;
    } catch {
      // Non-fatal recovery snapshot read
    }
  }

  const stabilizedSystemPrompt = stabilizeSystemPromptForPrefixCache(
    systemPrompt + resumeCheckpointBlock + recoveryNoticeBlock
  ).prompt;

  const chatMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: stabilizedSystemPrompt },
    ...filteredHistory,
  ];

  return { chatMessages };
}

export function forkConversationRecoveryState(params: {
  sourceConversationId: string;
  forkConversationId: string;
  branchEventSeq: number;
  sourceMessages: Array<{ role: "system" | "user" | "assistant" | "tool"; content: string | null; eventSeq?: number }>;
  baseDataDir?: string;
}) {
  return forkSessionSnapshot(params);
}
