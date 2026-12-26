import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { recordLocalSessionMessage } from "@/lib/local-sessions";

import type { ChatRequestPayload } from "@/lib/chat/request-schema";

const NEW_CONV_DEDUP_WINDOW_MS = 12_000;
const gChatDedup = globalThis as unknown as {
  __bitterNewConvDedup?: Map<string, { conversationId: string; ts: number }>;
};
if (!gChatDedup.__bitterNewConvDedup) {
  gChatDedup.__bitterNewConvDedup = new Map();
}
const recentNewConvMap = gChatDedup.__bitterNewConvDedup;

interface PrepareChatConversationInput {
  auth: import("@/lib/auth").AuthContext;
  requestedConversationId: string | undefined;
  workspaceId: string | undefined;
  data: ChatRequestPayload;
  titleSeed: string;
  effectivePreset: string;
  modelPreset: string | undefined;
  priorHistoryRows: { id: string; role: string; content: string; tool_calls: unknown; }[];
  storedUserContent: string;
}

export async function prepareChatConversation({
    auth,
    requestedConversationId,
    workspaceId,
    data,
    titleSeed,
    effectivePreset,
    modelPreset,
    priorHistoryRows,
    storedUserContent,
   }: PrepareChatConversationInput) {
  let conversationId = requestedConversationId;
  const currentTurnId = randomUUID();
  let isRegenerateRetry = false;
  const lastMsgRow = priorHistoryRows[0];

  const resolveConversation = async () => {
    if (!conversationId) {
      const nowTs = Date.now();
      for (const [k, v] of recentNewConvMap.entries()) {
        if (nowTs - v.ts > NEW_CONV_DEDUP_WINDOW_MS) {
          recentNewConvMap.delete(k);
        }
      }
      const normalizedCwd = data.localContext?.enabled
        ? (data.localContext.cwd ?? "").trim().replace(/[\\/]+/g, "/").toLowerCase()
        : "";
      const dedupKey = data.clientRequestId
        ? `req:${auth.userId}:${data.clientRequestId}`
        : `msg:${auth.userId}:${workspaceId}:${normalizedCwd}:${titleSeed.slice(0, 80).toLowerCase()}`;
      const existingRecent = recentNewConvMap.get(dedupKey);
      if (existingRecent && nowTs - existingRecent.ts <= NEW_CONV_DEDUP_WINDOW_MS) {
        conversationId = existingRecent.conversationId;
      } else {
        const title = titleSeed.slice(0, 48).replace(/\s+/g, " ").trim() || "New chat";
        const { data: createdConv, error: convErr } = await auth.db
          .from("conversations")
          .insert({
            workspace_id: workspaceId,
            user_id: auth.userId,
            title,
            model_preset: effectivePreset,
          })
          .select("id")
          .single();

        if (convErr || !createdConv) {
          return { action: "returnValue" as const, value: NextResponse.json(
            { error: convErr?.message ?? "Failed to create conversation" },
            { status: 500 }
          ) };
        }
        conversationId = createdConv.id;
        recentNewConvMap.set(dedupKey, { conversationId: createdConv.id, ts: nowTs });
      }
    } else {
      if (modelPreset) {
        void auth.db
          .from("conversations")
          .update({
            model_preset: modelPreset,
            updated_at: new Date().toISOString(),
          })
          .eq("id", conversationId)
          .eq("user_id", auth.userId)
          .then(() => {}, () => {});
      }
      isRegenerateRetry =
        lastMsgRow?.role === "user" &&
        lastMsgRow.content === storedUserContent;
    }
  };
  const resolveConversationResult = await resolveConversation();
  if (resolveConversationResult?.action === "returnValue") return resolveConversationResult.value;

  const checkpointUserMessageId = isRegenerateRetry ? lastMsgRow?.id : currentTurnId;
  let persistedUserMessageId = isRegenerateRetry ? checkpointUserMessageId : undefined;
  let pendingUserInsert: Promise<void> | null = null;
  if (!isRegenerateRetry) {
    // Let streaming start before this completes. Assistant inserts await it for message ordering.
    pendingUserInsert = Promise.resolve(
      auth.db.from("messages").insert({
        id: currentTurnId,
        conversation_id: conversationId,
        role: "user",
        content: storedUserContent,
      })
    ).then(({ error }) => {
      if (!error) persistedUserMessageId = currentTurnId;
    }).catch(() => {});
  }

  // Construct historyRows identically to post-insert DESC order without waiting on a 2nd messages query!
  const historyRows = isRegenerateRetry
    ? priorHistoryRows
    : [{ role: "user", content: storedUserContent, tool_calls: null }, ...priorHistoryRows.slice(0, 23)];

  if (conversationId && !isRegenerateRetry) {
    recordLocalSessionMessage({
      conversationId,
      title: titleSeed.slice(0, 80),
      workspaceCwd: data.localContext?.enabled ? data.localContext.cwd : undefined,
      message: {
        role: "user",
        content: storedUserContent,
      },
    });
  }

  return {
    conversationId, currentTurnId, isRegenerateRetry, checkpointUserMessageId, pendingUserInsert, historyRows,
    getPersistedUserMessageId: () => persistedUserMessageId,
  };
}
