import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  MAX_PROMPT_QUEUE_CHARS,
  MAX_PROMPT_QUEUE_ITEMS,
} from "@/lib/prompt-queue";
import {
  clearPromptQueueInDb,
  enqueuePromptInDb,
  listPromptQueueInDb,
  recoverPromptQueueAfterRestartInDb,
  reorderPromptQueueInDb,
  setQueuedPromptStatusInDb,
  updateQueuedPromptTextInDb,
} from "@/lib/prompt-queue-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONVERSATION_ID_SCHEMA = z.string().trim().min(1).max(120);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ITEM_ID_SCHEMA = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{3,80}$/);

async function verifyConversationOwnership(
  auth: NonNullable<Awaited<ReturnType<typeof resolveAuth>>>,
  conversationId: string
): Promise<boolean> {
  if (!UUID_RE.test(conversationId)) return false;
  const { data: conv } = await auth.db
    .from("conversations")
    .select("id")
    .eq("id", conversationId)
    .eq("user_id", auth.userId)
    .maybeSingle();
  return Boolean(conv);
}

const queueActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("enqueue"),
    conversationId: CONVERSATION_ID_SCHEMA,
    prompt: z.string().trim().min(1).max(MAX_PROMPT_QUEUE_CHARS),
    id: ITEM_ID_SCHEMA.optional(),
  }),
  z.object({
    action: z.literal("edit"),
    conversationId: CONVERSATION_ID_SCHEMA,
    id: ITEM_ID_SCHEMA,
    prompt: z.string().trim().min(1).max(MAX_PROMPT_QUEUE_CHARS),
  }),
  z.object({
    action: z.literal("remove"),
    conversationId: CONVERSATION_ID_SCHEMA,
    id: ITEM_ID_SCHEMA,
  }),
  z.object({
    action: z.literal("reorder"),
    conversationId: CONVERSATION_ID_SCHEMA,
    orderedIds: z.array(ITEM_ID_SCHEMA).max(MAX_PROMPT_QUEUE_ITEMS),
  }),
  z.object({
    action: z.literal("clear"),
    conversationId: CONVERSATION_ID_SCHEMA,
  }),
  z.object({
    action: z.literal("status"),
    conversationId: CONVERSATION_ID_SCHEMA,
    id: ITEM_ID_SCHEMA,
    status: z.enum(["pending", "sending", "sent", "cancelled"]),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json(
      { error: "Prompt queue persistence requires local desktop runtime" },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(request.url);
  const convParsed = CONVERSATION_ID_SCHEMA.safeParse(searchParams.get("conversationId") ?? "");
  if (!convParsed.success || !UUID_RE.test(convParsed.data)) {
    return NextResponse.json({ error: "Invalid conversationId" }, { status: 400 });
  }
  const conversationId = convParsed.data;
  if (!(await verifyConversationOwnership(auth, conversationId))) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }
  const recover = searchParams.get("recover") === "1";

  const items = recover
    ? recoverPromptQueueAfterRestartInDb(conversationId)
    : listPromptQueueInDb(conversationId);

  return NextResponse.json({
    ok: true,
    items,
    restoredPaused: recover && items.length > 0,
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json(
      { error: "Prompt queue persistence requires local desktop runtime" },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = queueActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid prompt queue payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const data = parsed.data;
  if (!UUID_RE.test(data.conversationId)) {
    return NextResponse.json({ error: "Invalid conversationId" }, { status: 400 });
  }
  if (!(await verifyConversationOwnership(auth, data.conversationId))) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }
  switch (data.action) {
    case "enqueue": {
      const res = enqueuePromptInDb({
        id: data.id,
        conversationId: data.conversationId,
        prompt: data.prompt,
      });
      if (!res.ok) {
        return NextResponse.json({ error: res.error }, { status: res.status });
      }
      return NextResponse.json({
        ok: true,
        item: res.item,
        items: listPromptQueueInDb(data.conversationId),
      });
    }
    case "edit": {
      const res = updateQueuedPromptTextInDb(data.conversationId, data.id, data.prompt);
      if (!res.ok) {
        return NextResponse.json({ error: res.error }, { status: res.status });
      }
      return NextResponse.json({
        ok: true,
        item: res.item,
        items: listPromptQueueInDb(data.conversationId),
      });
    }
    case "remove": {
      setQueuedPromptStatusInDb(data.conversationId, data.id, "cancelled");
      return NextResponse.json({
        ok: true,
        items: listPromptQueueInDb(data.conversationId),
      });
    }
    case "reorder": {
      const items = reorderPromptQueueInDb(data.conversationId, data.orderedIds);
      return NextResponse.json({ ok: true, items });
    }
    case "clear": {
      const cleared = clearPromptQueueInDb(data.conversationId);
      return NextResponse.json({ ok: true, cleared, items: [] });
    }
    case "status": {
      const updated = setQueuedPromptStatusInDb(data.conversationId, data.id, data.status);
      return NextResponse.json({
        ok: true,
        updated,
        items: listPromptQueueInDb(data.conversationId),
      });
    }
  }
}
