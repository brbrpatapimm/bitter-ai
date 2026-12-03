import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { fetchLiveModels, getFreeLlmClient } from "@/lib/llm";
import { resolveModelChain } from "@/lib/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("fork"),
    upToMessageId: z.string().uuid().optional(),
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
    messageId: z.string().uuid(),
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

  // 1. CLEAR: empty messages in current session
  if (data.action === "clear") {
    await auth.db.from("messages").delete().eq("conversation_id", id);
    await auth.db
      .from("conversations")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", id);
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

  // 2. FORK: branch conversation (full or up to a chosen message) into a new independent session
  if (data.action === "fork") {
    let slice = msgList;
    if (data.upToMessageId) {
      const idx = msgList.findIndex((m) => m.id === data.upToMessageId);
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
      await auth.db.from("messages").insert(toInsert);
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
    const client = getFreeLlmClient();
    let summaryText = "";

    const focusHint = data.instructions?.trim()
      ? `\nExtra focus requested by user: ${data.instructions.trim()}`
      : "";

    for (const model of candidates.slice(0, 4)) {
      try {
        const resp = await client.chat.completions.create({
          model,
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
        });
        const out = resp.choices?.[0]?.message?.content?.trim() || "";
        if (out) {
          summaryText = out;
          break;
        }
      } catch {
        // Try next candidate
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

    await auth.db.from("messages").delete().eq("conversation_id", id);
    const { data: inserted } = await auth.db
      .from("messages")
      .insert({
        conversation_id: id,
        role: "assistant",
        content: finalSummaryContent,
        model_used: "compact",
      })
      .select("id, conversation_id, role, content, tool_calls, model_used, created_at")
      .single();

    await auth.db
      .from("conversations")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", id);

    return NextResponse.json({
      ok: true,
      compactedCount: msgList.length,
      messages: inserted ? [inserted] : [],
    });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
