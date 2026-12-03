import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import {
  normalizeWorkspacePath,
  persistWorkspaceFile,
  removeWorkspaceFile,
} from "@/lib/workspace-files";

const upsertFileSchema = z.object({
  path: z.string().trim().min(1).max(260),
  content: z.string().max(1_000_000),
});

async function assertWorkspaceOwner(
  auth: NonNullable<Awaited<ReturnType<typeof resolveAuth>>>,
  workspaceId: string
) {
  const { data } = await auth.db
    .from("workspaces")
    .select("id")
    .eq("id", workspaceId)
    .eq("user_id", auth.userId)
    .maybeSingle();
  return Boolean(data);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!(await assertWorkspaceOwner(auth, id))) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  const { data, error } = await auth.db
    .from("files")
    .select("id, workspace_id, path, content, storage_path, updated_at")
    .eq("workspace_id", id)
    .order("path", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ files: data ?? [] });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  if (!(await assertWorkspaceOwner(auth, id))) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  const body = await request.json().catch(() => null);
  const parsed = upsertFileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid file payload" }, { status: 400 });
  }

  try {
    const file = await persistWorkspaceFile(
      auth.db,
      auth.userId,
      id,
      parsed.data.path,
      parsed.data.content
    );
    return NextResponse.json({ file });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save file";
    return NextResponse.json({ error: message }, { status: 400 });
  }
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
  if (!(await assertWorkspaceOwner(auth, id))) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  const { searchParams } = new URL(request.url);
  const pathParam = searchParams.get("path");
  if (!pathParam) {
    return NextResponse.json({ error: "Missing path" }, { status: 400 });
  }

  try {
    const normalized = normalizeWorkspacePath(pathParam);
    await removeWorkspaceFile(auth.db, auth.userId, id, normalized);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to delete file";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
