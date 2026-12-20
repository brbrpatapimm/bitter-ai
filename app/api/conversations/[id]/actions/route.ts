import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import {
  previewConversationRollback,
  rollbackConversationCheckpoints,
  validateRollbackPreviewScope,
} from "@/lib/checkpoints";
import { invalidateAcpSessionForConversation } from "@/lib/cli-provider-compat";
import { fetchLiveModels, getClientForModel } from "@/lib/llm";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { truncateLocalSessionMessages } from "@/lib/local-sessions";
import { resolveModelChain } from "@/lib/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const previewScopeSchema = z.object({
  conversationId: z.string().min(1).max(128),
  removedMessageIds: z.array(z.string().min(1).max(128)).max(500),
  checkpointVersions: z.record(z.string(), z.string()),
  filePaths: z.array(z.string().max(1000)).max(500),
});

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("fork"),
    upToMessageId: z.string().min(1).max(128).optional(),
    messageIndex: z.number().int().min(0).optional(),
    messageContent: z.string().max(4000).optional(),
  }),
  z.object({
    action: z.literal("clear"),
  }),
  z.object({
    action: z.literal("compact"),
    instructions: z.string().max(1000).optional(),
  }),
  z.object({
    action: z.literal("approve_plan"),
    messageId: z.string().min(1).max(128),
  }),
  z.object({
    action: z.literal("undo_preview"),
    messageId: z.string().min(1).max(128),
    messageIndex: z.number().int().min(0).optional(),
    messageContent: z.string().max(4000).optional(),
    localCwd: z.string().max(1000).nullable().optional(),
  }),
  z.object({
    action: z.literal("undo_to_point"),
    messageId: z.string().min(1).max(128),
    messageIndex: z.number().int().min(0).optional(),
    messageContent: z.string().max(4000).optional(),
    rollbackFiles: z.boolean().optional().default(true),
    localCwd: z.string().max(1000).nullable().optional(),
    previewHashes: z.record(z.string(), z.string()).optional(),
    previewScope: previewScopeSchema.optional(),
    forcePaths: z.array(z.string().max(1000)).max(200).optional(),
    allowLegacy: z.boolean().optional(),
  }),
]);

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid action payload" }, { status: 400 });
  }

  const { data: conv } = await auth.db
    .from("conversations")
    .select("id, workspace_id, title, model_preset")
    .eq("id", id)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (!conv) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  const data = parsed.data;

  // 1. CLEAR: empty messages in current session + reset stateful ACP session
  if (data.action === "clear") {
    await auth.db.from("messages").delete().eq("conversation_id", id);
    await auth.db
      .from("conversations")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", id);
    truncateLocalSessionMessages(id, 0);
    await invalidateAcpSessionForConversation(id);
    return NextResponse.json({ ok: true, messages: [] });
  }

  // 1b. APPROVE_PLAN: persist plan_approval status to "approved" so reloads stay in sync
  if (data.action === "approve_plan") {
    const { data: targetMsg } = await auth.db
      .from("messages")
      .select("id, tool_calls")
      .eq("id", data.messageId)
      .eq("conversation_id", id)
      .maybeSingle();

    if (targetMsg && Array.isArray(targetMsg.tool_calls)) {
      const updatedTools = (targetMsg.tool_calls as Array<Record<string, unknown>>).map((tc) =>
        tc.kind === "plan_approval" ? { ...tc, status: "approved" } : tc
      );
      await auth.db
        .from("messages")
        .update({ tool_calls: updatedTools })
        .eq("id", targetMsg.id);
    }
    return NextResponse.json({ ok: true });
  }

  // Load existing messages in chronological order
  const { data: existingMsgs } = await auth.db
    .from("messages")
    .select("id, role, content, tool_calls, model_used, created_at")
    .eq("conversation_id", id)
    .order("created_at", { ascending: true });

  const msgList = existingMsgs ?? [];

  // Resolve target message index by exact DB id first, then gracefully fall back for
  // optimistic client IDs (`local_<ts>_<runId>`) created before stream completion.
  const resolveMessageIndex = (
    targetId: string | undefined,
    fallbackIndex?: number,
    fallbackContent?: string
  ): number => {
    if (targetId) {
      const byId = msgList.findIndex((m) => m.id === targetId);
      if (byId >= 0) return byId;
    }
    const cleanContent = typeof fallbackContent === "string" ? fallbackContent.trim() : "";
    if (cleanContent) {
      for (let i = msgList.length - 1; i >= 0; i--) {
        if ((msgList[i].content || "").trim() === cleanContent) {
          return i;
        }
      }
    }
    if (
      typeof fallbackIndex === "number" &&
      Number.isInteger(fallbackIndex) &&
      fallbackIndex >= 0 &&
      fallbackIndex < msgList.length
    ) {
      return fallbackIndex;
    }
    return -1;
  };

  const resolveUndoIndex = (input: {
    messageId: string;
    messageIndex?: number;
    messageContent?: string;
  }): number => {
    const isOptimistic = input.messageId.startsWith("local_");
    const indexedMessage = isOptimistic && input.messageIndex !== undefined
      ? msgList[input.messageIndex]
      : undefined;
    const hintedId = indexedMessage?.role === "user" && input.messageContent &&
      indexedMessage.content?.slice(0, 4000).trim() === input.messageContent.trim()
      ? indexedMessage.id
      : input.messageId;
    return isOptimistic
      ? resolveMessageIndex(hintedId, input.messageIndex, input.messageContent)
      : resolveMessageIndex(input.messageId);
  };

  // 1b-preview. UNDO_PREVIEW: non-mutating conflict & diff preview before applying Undo
  if (data.action === "undo_preview") {
    const idx = resolveUndoIndex(data);
    const cwd = data.localCwd?.trim();
    if (idx < 0 || !cwd || !isLocalDesktopRuntime()) {
      return NextResponse.json({
        ok: true,
        matchedCheckpoints: 0,
        entries: [],
        previewHashes: {},
        previewScope: null,
        summary: {
          restore: 0,
          delete: 0,
          conflict: 0,
          legacyUnverified: 0,
          incompleteOperation: 0,
          missingBackup: 0,
          unchanged: 0,
        },
        retention: null,
      });
    }
    const keptMsgs = msgList.slice(0, idx);
    const removedMsgs = msgList.slice(idx);
    const preview = await previewConversationRollback({
      cwd,
      conversationId: id,
      removedMessageIds: new Set(removedMsgs.map((m) => m.id)),
      keptMessageIds: new Set(keptMsgs.map((m) => m.id)),
    });
    return NextResponse.json({
      ok: true,
      resolvedMessageId: msgList[idx]?.id ?? data.messageId,
      resolvedMessageIndex: idx,
      ...preview,
    });
  }

  // 1c. UNDO_TO_POINT (Antigravity-style rewind):
  // Deletes target message & everything after it, resets stateful ACP session so AI 100% forgets
  // rewound turns, returns target user prompt to restore into composer, and optionally rolls back
  // local workspace file checkpoints for the removed turns.
  if (data.action === "undo_to_point") {
    const isOptimistic = data.messageId.startsWith("local_");
    const idx = resolveUndoIndex(data);
    if (idx < 0) {
      // Optimistic client-only message not persisted yet: still reset ACP session cleanly
      if (isOptimistic) {
        const acpSessionReset = await invalidateAcpSessionForConversation(id);
        return NextResponse.json({
          ok: true,
          messages: msgList,
          removedCount: 0,
          restoredPrompt: data.messageContent || "",
          acpSessionReset,
          rolledBackCheckpoints: 0,
          restoredFiles: [],
          deletedFiles: [],
          skippedFiles: [],
          fileRollbackStatus: data.rollbackFiles ? "unavailable" : null,
        });
      }
      return NextResponse.json({ error: "Target message not found" }, { status: 404 });
    }

    const targetMsg = msgList[idx];
    const keptMsgs = msgList.slice(0, idx);
    const removedMsgs = msgList.slice(idx);
    const removedIds = removedMsgs.map((m) => m.id);
    const restoredPrompt = targetMsg.role === "user" ? targetMsg.content || "" : "";
    const cwd = data.localCwd?.trim();

    // R4: Validate preview scope BEFORE deleting chat history or mutating workspace files.
    if (data.rollbackFiles && cwd && isLocalDesktopRuntime() && (data.previewHashes || data.previewScope)) {
      const scopeCheck = await validateRollbackPreviewScope({
        cwd,
        conversationId: id,
        removedMessageIds: new Set(removedIds),
        keptMessageIds: new Set(keptMsgs.map((message) => message.id)),
        previewHashes: data.previewHashes,
        previewScope: data.previewScope,
      });
      if (!scopeCheck.ok) {
        return NextResponse.json(
          {
            ok: false,
            scopeChanged: true,
            requiresFreshPreview: true,
            reason: scopeCheck.reason,
            error: "Cakupan perubahan file atau riwayat berubah sejak pratinjau. Muat ulang pratinjau terlebih dahulu.",
          },
          { status: 409 }
        );
      }
    }

    if (removedIds.length > 0) {
      const { error: delErr } = await auth.db
        .from("messages")
        .delete()
        .eq("conversation_id", id)
        .in("id", removedIds);
      if (delErr) {
        return NextResponse.json(
          { error: delErr.message || "Failed to undo messages" },
          { status: 500 }
        );
      }
    }

    await auth.db
      .from("conversations")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", id);

    truncateLocalSessionMessages(id, keptMsgs.length);
    const acpSessionReset = await invalidateAcpSessionForConversation(id);

    let fileRollback: Awaited<ReturnType<typeof rollbackConversationCheckpoints>> | undefined;
    let fileRollbackStatus:
      | "completed"
      | "partial"
      | "conflict"
      | "unchanged"
      | "unavailable"
      | "failed"
      | null = data.rollbackFiles ? "unavailable" : null;
    if (data.rollbackFiles && cwd && isLocalDesktopRuntime()) {
      try {
        fileRollback = await rollbackConversationCheckpoints({
          cwd,
          conversationId: id,
          removedMessageIds: new Set(removedIds),
          keptMessageIds: new Set(keptMsgs.map((message) => message.id)),
          previewHashes: data.previewHashes,
          previewScope: data.previewScope,
          forcePaths: data.forcePaths,
          allowLegacy: data.allowLegacy,
        });
        fileRollbackStatus = fileRollback.status;
      } catch {
        fileRollbackStatus = "failed";
      }
    }

    return NextResponse.json({
      ok: true,
      messages: keptMsgs,
      removedCount: removedMsgs.length,
      restoredPrompt,
      acpSessionReset,
      rolledBackCheckpoints: fileRollback?.rolledBackCheckpoints ?? 0,
      restoredFiles: fileRollback?.restoredFiles ?? [],
      deletedFiles: fileRollback?.deletedFiles ?? [],
      skippedFiles: fileRollback?.skippedFiles ?? [],
      conflictFiles: fileRollback?.conflictFiles ?? [],
      unchangedFiles: fileRollback?.unchangedFiles ?? [],
      failedFiles: fileRollback?.failedFiles ?? [],
      skippedDetails: fileRollback?.skippedDetails ?? [],
      backupPaths: fileRollback?.backupPaths ?? [],
      scopeChanged: fileRollback?.scopeChanged ?? false,
      requiresFreshPreview: fileRollback?.requiresFreshPreview ?? false,
      fileRollbackStatus,
    });
  }

  // 2. FORK: branch conversation (full or up to a chosen message) into a new independent session
  if (data.action === "fork") {
    let slice = msgList;
    if (data.upToMessageId || data.messageIndex !== undefined) {
      const idx = resolveMessageIndex(
        data.upToMessageId,
        data.messageIndex,
        data.messageContent
      );
      if (idx >= 0) {
        slice = msgList.slice(0, idx + 1);
      }
    }

    const forkedTitle = `${conv.title.replace(/\s*\(Fork(?:\s*\d+)?\)$/i, "").slice(0, 96)} (Fork)`;
    const { data: newConv, error: createErr } = await auth.db
      .from("conversations")
      .insert({
        user_id: auth.userId,
        workspace_id: conv.workspace_id,
        title: forkedTitle,
        model_preset: conv.model_preset,
      })
      .select("id, workspace_id, title, model_preset, created_at, updated_at")
      .single();

    if (createErr || !newConv) {
      return NextResponse.json(
        { error: createErr?.message || "Failed to fork conversation" },
        { status: 500 }
      );
    }

    if (slice.length > 0) {
      const baseTime = Date.now() - slice.length * 1000;
      const toInsert = slice.map((m, i) => ({
        conversation_id: newConv.id,
        role: m.role,
        content: m.content,
        tool_calls: m.tool_calls,
        model_used: m.model_used,
        created_at: new Date(baseTime + i * 1000).toISOString(),
      }));
      const { error: copyErr } = await auth.db.from("messages").insert(toInsert);
      if (copyErr) {
        await auth.db.from("conversations").delete().eq("id", newConv.id);
        return NextResponse.json(
          { error: copyErr.message || "Failed to copy messages to forked conversation" },
          { status: 500 }
        );
      }
    }

    const { data: copiedMsgs } = await auth.db
      .from("messages")
      .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
      .eq("conversation_id", newConv.id)
      .order("created_at", { ascending: true });

    const lastPreview =
      copiedMsgs && copiedMsgs.length > 0
        ? (copiedMsgs[copiedMsgs.length - 1].content || "").slice(0, 140)
        : null;

    return NextResponse.json({
      ok: true,
      conversation: { ...newConv, last_message_preview: lastPreview },
      messages: copiedMsgs ?? [],
    });
  }

  // 3. COMPACT: summarize long conversation context via LLM & replace with concise summary
  if (data.action === "compact") {
    if (msgList.length <= 1) {
      return NextResponse.json({
        ok: true,
        alreadyCompact: true,
        messages: msgList.map((m) => ({ ...m, conversation_id: id })),
      });
    }

    const transcript = msgList
      .slice(-30)
      .map((m) => `[${m.role.toUpperCase()}]: ${(m.content || "").slice(0, 1800)}`)
      .join("\n\n");

    const liveCatalog = await fetchLiveModels();
    const candidates = resolveModelChain("balanced", liveCatalog.models);
    let summaryText = "";

    const focusHint = data.instructions?.trim()
      ? `\nExtra focus requested by user: ${data.instructions.trim()}`
      : "";

    for (const model of candidates.slice(0, 4)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25_000);
      try {
        const { client, upstreamModel } = getClientForModel(model);
        const resp = await client.chat.completions.create(
          {
            model: upstreamModel,
            max_tokens: 900,
            messages: [
              {
                role: "system",
                content:
                  "Summarize this coding/research session concisely so work can continue seamlessly with a clean context window. Include: 1) Goal & User Preferences, 2) Key Files & Changes Made, 3) Important Findings/Decisions, 4) Next Pending Steps. Respond in the same language used by the user.",
              },
              {
                role: "user",
                content: `${transcript}${focusHint}`,
              },
            ],
          },
          { signal: controller.signal }
        );
        const out = resp.choices?.[0]?.message?.content?.trim() || "";
        if (out) {
          summaryText = out;
          break;
        }
      } catch {
        // Try next candidate
      } finally {
        clearTimeout(timer);
      }
    }

    if (!summaryText) {
      // Deterministic fallback summary if gateway is momentarily busy
      summaryText = msgList
        .slice(-6)
        .map((m) => `- **${m.role}**: ${(m.content || "").replace(/\s+/g, " ").slice(0, 220)}`)
        .join("\n");
    }

    const finalSummaryContent = `**Context Compacted** *(summarized ${msgList.length} messages)*\n\n${summaryText}`;

    // Insert compacted summary FIRST so an insert failure can never wipe the conversation history
    const { data: inserted, error: insertErr } = await auth.db
      .from("messages")
      .insert({
        conversation_id: id,
        role: "assistant",
        content: finalSummaryContent,
        model_used: "compact",
      })
      .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
      .single();

    if (insertErr || !inserted) {
      return NextResponse.json(
        { error: insertErr?.message || "Failed to save compacted summary" },
        { status: 500 }
      );
    }

    const { error: deleteErr } = await auth.db
      .from("messages")
      .delete()
      .eq("conversation_id", id)
      .neq("id", inserted.id);

    if (deleteErr) {
      await auth.db.from("messages").delete().eq("id", inserted.id);
      return NextResponse.json(
        { error: deleteErr.message || "Failed to remove prior messages during compaction" },
        { status: 500 }
      );
    }

    await auth.db
      .from("conversations")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", id);

    truncateLocalSessionMessages(id, 0);
    await invalidateAcpSessionForConversation(id);

    return NextResponse.json({
      ok: true,
      compactedCount: msgList.length,
      messages: inserted ? [inserted] : [],
    });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
