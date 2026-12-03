import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";

const createConversationSchema = z.object({
  workspace_id: z.string().uuid(),
  title: z.string().trim().min(1).max(120).default("New chat"),
  model_preset: z.string().trim().min(1).max(120).default("balanced"),
});

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const workspaceId = searchParams.get("workspace_id");

  let query = auth.db
    .from("conversations")
    .select("id, workspace_id, title, model_preset, created_at, updated_at")
    .eq("user_id", auth.userId)
    .order("updated_at", { ascending: false });

  if (workspaceId) {
    query = query.eq("workspace_id", workspaceId);
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ conversations: data ?? [] });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = createConversationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid conversation payload" }, { status: 400 });
  }

  const { data: ws } = await auth.db
    .from("workspaces")
    .select("id")
    .eq("id", parsed.data.workspace_id)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (!ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  const { data, error } = await auth.db
    .from("conversations")
    .insert({
      workspace_id: parsed.data.workspace_id,
      user_id: auth.userId,
      title: parsed.data.title,
      model_preset: parsed.data.model_preset,
    })
    .select("id, workspace_id, title, model_preset, created_at, updated_at")
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? "Failed to create conversation" },
      { status: 500 }
    );
  }

  return NextResponse.json({ conversation: data }, { status: 201 });
}
