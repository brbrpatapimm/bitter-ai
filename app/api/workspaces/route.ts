import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { persistWorkspaceFile } from "@/lib/workspace-files";

const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: existing, error } = await auth.db
    .from("workspaces")
    .select("id, name, created_at")
    .eq("user_id", auth.userId)
    .order("created_at", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (existing && existing.length > 0) {
    return NextResponse.json({ workspaces: existing });
  }

  // Provision starter workspace on first visit
  const { data: created, error: createError } = await auth.db
    .from("workspaces")
    .insert({ user_id: auth.userId, name: "Default" })
    .select("id, name, created_at")
    .single();

  if (createError || !created) {
    return NextResponse.json(
      { error: createError?.message ?? "Failed to create workspace" },
      { status: 500 }
    );
  }

  await persistWorkspaceFile(
    auth.db,
    auth.userId,
    created.id,
    "README.md",
    "# Bitter Workspace\n\nWorkspace cloud siap dipakai.\n"
  );
  await persistWorkspaceFile(
    auth.db,
    auth.userId,
    created.id,
    "src/index.js",
    'function greet(name) {\n  return `Halo, ${name}!`;\n}\n\nconsole.log(greet("Bitter AI"));\n'
  );

  return NextResponse.json({ workspaces: [created] });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = createWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid workspace name" }, { status: 400 });
  }

  const { data, error } = await auth.db
    .from("workspaces")
    .insert({ user_id: auth.userId, name: parsed.data.name })
    .select("id, name, created_at")
    .single();

  if (error || !data) {
    return NextResponse.json(
      { error: error?.message ?? "Failed to create workspace" },
      { status: 500 }
    );
  }

  await persistWorkspaceFile(
    auth.db,
    auth.userId,
    data.id,
    "README.md",
    `# ${parsed.data.name}\n\nWorkspace baru.\n`
  );

  return NextResponse.json({ workspace: data }, { status: 201 });
}
