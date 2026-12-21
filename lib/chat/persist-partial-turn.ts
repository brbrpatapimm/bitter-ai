import { buildPartialAssistantContent, compactToolItemsForDb, hasSubstantiveProgress } from "@/lib/model-failover";
import { recordLocalSessionMessage } from "@/lib/local-sessions";
import { buildTurnOutcomeItem } from "@/lib/chat/turn-outcome/decision";
import { applyIncomingSessionEvent, readSessionRecoverySnapshot } from "@/lib/chat/session-recovery";
import type { TurnCompletionOutcome } from "@/lib/prompt-queue";
import type { AgentToolItem } from "@/lib/types";
import type { PreparedChatTurn } from "@/lib/chat/prepare-chat-turn";

interface CreatePartialPersistenceInput {
  collectedToolItems: import("@/lib/types").AgentToolItem[];
  turnProgress: import("@/lib/chat/turn-progress").TurnRunProgress;
  toolTurn: import("@/lib/chat/tools/context").ToolTurnState;
  activeConversationId: PreparedChatTurn["activeConversationId"];
  auth: PreparedChatTurn["auth"];
  storedUserContent: PreparedChatTurn["storedUserContent"];
  canUseLocalFs: PreparedChatTurn["canUseLocalFs"];
  localCwd: PreparedChatTurn["localCwd"];
}

export function createPartialPersistence({
  collectedToolItems,
  turnProgress,
  toolTurn,
  activeConversationId,
  auth,
  storedUserContent,
  canUseLocalFs,
  localCwd,
}: CreatePartialPersistenceInput) {
  const buildNormalizedToolSummary = () =>
    collectedToolItems.map((item) => {
      const rec = item as unknown as Record<string, unknown>;
      return {
        kind: typeof rec.kind === "string" ? rec.kind : undefined,
        name: typeof rec.name === "string" ? rec.name : undefined,
        path: typeof rec.path === "string" ? rec.path : undefined,
        command: typeof rec.command === "string" ? rec.command : undefined,
        status: typeof rec.status === "string" ? rec.status : undefined,
      };
    });

  const turnStartedAtIso = new Date().toISOString();

  const persistPartialOnInterrupt = async (
    interruptReason: string,
    turnOutcome?: TurnCompletionOutcome
  ) => {
    const normalizedTools = buildNormalizedToolSummary();
    const planForCheckpoint = turnProgress.activePlanSnapshotForInterrupt;
    if (
      !hasSubstantiveProgress(toolTurn.assistantText, normalizedTools) &&
      !planForCheckpoint.some((s) => s.status === "done")
    ) {
      return null;
    }
    // When user explicitly stopped/interrupted a turn that produced NO visible answer and NO file edits
    // (only read-only shell/list lookups), skip saving noisy raw `- run_command (executed)` logs.
    const hasRealMutationItem = collectedToolItems.some(
      (item) => item.kind === "write_file" && item.status === "applied"
    );
    if (
      interruptReason === "Stopped by user." &&
      !toolTurn.assistantText.trim() &&
      !hasRealMutationItem
    ) {
      return null;
    }
    // If the user already sent a newer message in this conversation after this turn started,
    // do NOT insert a stale partial reply out of order beneath their new message.
    const checkPreviousPartial = async () => {
      if (activeConversationId) {
        try {
          const { data: latestRow } = await auth.db
            .from("messages")
            .select("role, created_at, content")
            .eq("conversation_id", activeConversationId)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          if (
            latestRow?.role === "user" &&
            latestRow.content !== storedUserContent &&
            latestRow.created_at &&
            Date.parse(latestRow.created_at) >= Date.parse(turnStartedAtIso) - 1000
          ) {
            return { action: "returnValue" as const, value: null };
          }
        } catch {
          // Non-fatal check
        }
      }
    };
    const checkPreviousPartialResult = await checkPreviousPartial();
    if (checkPreviousPartialResult?.action === "returnValue") return checkPreviousPartialResult.value;
    const partialContent = buildPartialAssistantContent(
      toolTurn.assistantText,
      normalizedTools,
      interruptReason,
      planForCheckpoint
    );
    if (!partialContent) return null;
    // Demote any stuck `in_progress` plan step to `pending` before saving interrupted turn
    const baseSanitizedTools: AgentToolItem[] = collectedToolItems.map((item) =>
      item.kind === "plan"
        ? {
          ...item,
          steps: item.steps.map((s) =>
            s.status === "in_progress" ? { ...s, status: "pending" as const } : s
          ),
        }
        : item
    );
    const sanitizedToolItems: AgentToolItem[] = turnOutcome
      ? [
          ...baseSanitizedTools.filter((item) => item.kind !== "turn_outcome"),
          buildTurnOutcomeItem(`outcome_interrupt_${Date.now()}`, turnOutcome),
        ]
      : baseSanitizedTools;
    const insertAssistantMessageResilient = async (
      contentText: string,
      rawTools: AgentToolItem[],
      usedModel: string | null
    ) => {
      const attempts: Array<AgentToolItem[] | null> =
        rawTools.length > 0
          ? [
            compactToolItemsForDb(rawTools, { maxTotalChars: 420_000 }),
            compactToolItemsForDb(rawTools, { maxTotalChars: 120_000, ultraSlim: true }),
            null,
          ]
          : [null];

      if (turnProgress.pendingUserInsert) {
        await turnProgress.pendingUserInsert;
        turnProgress.pendingUserInsert = null;
      }

      for (const candidateTools of attempts) {
        const { data, error } = await auth.db
          .from("messages")
          .insert({
            conversation_id: activeConversationId,
            role: "assistant",
            content: contentText,
            tool_calls: candidateTools && candidateTools.length > 0 ? candidateTools : null,
            model_used: usedModel,
          })
          .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
          .single();
        if (!error && data) {
          return data;
        }
      }
      return null;
    };

    try {
      const savedPartial = await insertAssistantMessageResilient(
        partialContent,
        sanitizedToolItems,
        toolTurn.modelUsed || null
      );

      await auth.db
        .from("conversations")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", activeConversationId);

      if (activeConversationId) {
        recordLocalSessionMessage({
          conversationId: activeConversationId,
          workspaceCwd: canUseLocalFs ? localCwd : undefined,
          message: {
            id: savedPartial?.id,
            role: "assistant",
            content: partialContent,
            modelUsed: toolTurn.modelUsed || null,
            toolCalls: sanitizedToolItems,
            createdAt: savedPartial?.created_at,
          },
        });
        try {
          const { snapshot } = readSessionRecoverySnapshot(activeConversationId);
          const nextSeq = snapshot.lastCommittedEventSeq + 1;
          applyIncomingSessionEvent({
            conversationId: activeConversationId,
            event: {
              id: savedPartial?.id ? `interrupt_${savedPartial.id}` : `interrupt_${Date.now()}`,
              seq: nextSeq,
              kind: interruptReason === "Stopped by user." ? "turn_stopped" : "operation_failed",
              note: interruptReason,
            },
          });
        } catch {
          // Non-fatal recovery snapshot update
        }
      }

      return savedPartial ?? null;
    } catch {
      return null;
    }
  };

  return { persistPartialOnInterrupt };
}
