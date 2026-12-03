import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";

const patchWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = patchWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid workspace name" }, { status: 400 });
  }

  const { data, error } = await auth.db
    .from("workspaces")
    .update({ name: parsed.data.name })
    .eq("id", id)
    .eq("user_id", auth.userId)
    .select("id, name, created_at")
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  return NextResponse.json({ workspace: data });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;

  const { data: ws } = await auth.db
    .from("workspaces")
    .select("id")
    .eq("id", id)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (!ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  // Clean up database conversations, messages, and virtual files for this workspace.
  // Local folders/files on the user's computer are NEVER touched.
  const { data: convs } = await auth.db
    .from("conversations")
    .select("id")
    .eq("workspace_id", id)
    .eq("user_id", auth.userId);

  const convIds = (convs ?? []).map((c: { id: string }) => c.id);
  if (convIds.length > 0) {
    await auth.db.from("messages").delete().in("conversation_id", convIds);
    await auth.db.from("conversations").delete().in("id", convIds);
  }

  await auth.db.from("files").delete().eq("workspace_id", id);

  const { error } = await auth.db
    .from("workspaces")
    .delete()
    .eq("id", id)
    .eq("user_id", auth.userId);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ deleted: true, id });
}
