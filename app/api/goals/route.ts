import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  cancelGoal,
  clearGoalState,
  listGoalStates,
  pauseGoal,
  reconcileGoalAfterRestart,
  resumeGoal,
  updateGoalConfig,
} from "@/lib/chat/goal-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CONVERSATION_ID_SCHEMA = z.string().trim().min(1).max(120);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

const goalActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("pause"),
    conversationId: CONVERSATION_ID_SCHEMA,
    reason: z.string().trim().max(240).optional(),
  }),
  z.object({
    action: z.literal("resume"),
    conversationId: CONVERSATION_ID_SCHEMA,
    maxRounds: z.number().int().min(1).max(500).nullable().optional(),
    stepsPerRound: z.number().int().min(4).max(120).optional(),
  }),
  z.object({
    action: z.literal("cancel"),
    conversationId: CONVERSATION_ID_SCHEMA,
    reason: z.string().trim().max(240).optional(),
  }),
  z.object({
    action: z.literal("clear"),
    conversationId: CONVERSATION_ID_SCHEMA,
  }),
  z.object({
    action: z.literal("update"),
    conversationId: CONVERSATION_ID_SCHEMA,
    maxRounds: z.number().int().min(1).max(500).nullable().optional(),
    stepsPerRound: z.number().int().min(4).max(120).optional(),
    autoContinue: z.boolean().optional(),
    objective: z.string().trim().min(1).max(800).optional(),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json(
      { error: "Goal persistence requires local desktop runtime" },
      { status: 403 }
    );
  }

  const { searchParams } = new URL(request.url);
  const rawConvId = searchParams.get("conversationId");
  if (!rawConvId) {
    const goals = listGoalStates();
    // Filter to conversations owned by this user
    const owned: typeof goals = [];
    for (const g of goals.slice(0, 50)) {
      if (await verifyConversationOwnership(auth, g.conversationId)) {
        owned.push(reconcileGoalAfterRestart(g.conversationId) ?? g);
      }
    }
    return NextResponse.json({ ok: true, goals: owned });
  }

  const parsed = CONVERSATION_ID_SCHEMA.safeParse(rawConvId);
  if (!parsed.success || !UUID_RE.test(parsed.data)) {
    return NextResponse.json({ error: "Invalid conversationId" }, { status: 400 });
  }
  if (!(await verifyConversationOwnership(auth, parsed.data))) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }

  const goal = reconcileGoalAfterRestart(parsed.data);
  return NextResponse.json({ ok: true, goal });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json(
      { error: "Goal persistence requires local desktop runtime" },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = goalActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid goal payload", details: parsed.error.flatten() },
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
    case "pause": {
      const goal = pauseGoal(data.conversationId, data.reason || "Paused by user.");
      return NextResponse.json({ ok: true, goal });
    }
    case "resume": {
      const goal = resumeGoal(data.conversationId, {
        ...(data.maxRounds !== undefined ? { maxRounds: data.maxRounds } : {}),
        ...(data.stepsPerRound !== undefined ? { stepsPerRound: data.stepsPerRound } : {}),
      });
      return NextResponse.json({ ok: true, goal });
    }
    case "cancel": {
      const goal = cancelGoal(data.conversationId, data.reason || "Cancelled by user.");
      return NextResponse.json({ ok: true, goal });
    }
    case "clear": {
      const cleared = clearGoalState(data.conversationId);
      return NextResponse.json({ ok: true, cleared, goal: null });
    }
    case "update": {
      const goal = updateGoalConfig(data.conversationId, {
        maxRounds: data.maxRounds,
        stepsPerRound: data.stepsPerRound,
        autoContinue: data.autoContinue,
        objective: data.objective,
      });
      return NextResponse.json({ ok: true, goal });
    }
  }
}
