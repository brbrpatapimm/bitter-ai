import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { evaluateCommandPolicy } from "@/lib/command-policy";
import { executeWorkspaceCommand } from "@/lib/workspace-command";
import type { AgentToolItem } from "@/lib/types";

const runSchema = z.object({
  workspaceId: z.string().uuid(),
  command: z.string().trim().min(1).max(16_000),
  messageId: z.string().uuid().optional(),
  requestId: z.string().optional(),
  deny: z.boolean().optional(),
  recordOnly: z.boolean().optional(),
  output: z.string().max(100_000).optional(),
  exitCode: z.number().int().optional(),
});

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = runSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid command request" }, { status: 400 });
  }

  const {
    workspaceId,
    command,
    messageId,
    requestId,
    deny,
    recordOnly,
    output: recordedOutput,
    exitCode: recordedExitCode,
  } = parsed.data;

  const { data: ws } = await auth.db
    .from("workspaces")
    .select("id, name")
    .eq("id", workspaceId)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (!ws) {
    return NextResponse.json({ error: "Workspace not found" }, { status: 404 });
  }

  if (recordOnly && messageId && requestId) {
    await updateCommandToolStatus(auth.db, auth.userId, workspaceId, messageId, requestId, {
      status: "executed",
      output: recordedOutput ?? "",
      exitCode: recordedExitCode ?? 0,
    });
    return NextResponse.json({
      output: recordedOutput ?? "",
      exitCode: recordedExitCode ?? 0,
      status: "executed",
    });
  }

  if (deny && messageId && requestId) {
    await updateCommandToolStatus(auth.db, auth.userId, workspaceId, messageId, requestId, {
      status: "denied",
      output: "Denied by user.",
      exitCode: 1,
    });
    return NextResponse.json({ output: "Denied by user.", exitCode: 1, status: "denied" });
  }

  const policy = evaluateCommandPolicy(command);
  if (!policy.allowed) {
    if (messageId && requestId) {
      await updateCommandToolStatus(auth.db, auth.userId, workspaceId, messageId, requestId, {
        status: "denied",
        output: policy.reason ?? "Command blocked.",
        exitCode: 126,
      });
    }
    return NextResponse.json(
      {
        output: policy.reason ?? "Command blocked.",
        exitCode: 126,
        blocked: true,
      },
      { status: 403 }
    );
  }

  const { data: filesData } = await auth.db
    .from("files")
    .select("path, content")
    .eq("workspace_id", workspaceId)
    .order("path", { ascending: true });

  const files = (filesData ?? []) as Array<{ path: string; content: string }>;
  const result = executeWorkspaceCommand(ws.name, command, files);

  if (messageId && requestId) {
    await updateCommandToolStatus(auth.db, auth.userId, workspaceId, messageId, requestId, {
      status: "executed",
      output: result.output,
      exitCode: result.exitCode,
    });
  }

  return NextResponse.json({
    output: result.output,
    exitCode: result.exitCode,
    status: "executed",
  });
}

async function updateCommandToolStatus(
  db: NonNullable<Awaited<ReturnType<typeof resolveAuth>>>["db"],
  userId: string,
  workspaceId: string,
  messageId: string,
  requestId: string,
  patch: { status: "executed" | "denied"; output: string; exitCode: number }
) {
  const { data: msg } = await db
    .from("messages")
    .select("tool_calls, conversations!inner(user_id, workspace_id)")
    .eq("id", messageId)
    .maybeSingle();
  if (!msg || !Array.isArray(msg.tool_calls)) return;

  const convRel = msg.conversations as unknown as
    | { user_id: string; workspace_id: string }
    | Array<{ user_id: string; workspace_id: string }>;
  const conv = Array.isArray(convRel) ? convRel[0] : convRel;
  if (!conv || conv.user_id !== userId || conv.workspace_id !== workspaceId) return;

  const updated = (msg.tool_calls as AgentToolItem[]).map((item) =>
    item.id === requestId && item.kind === "run_command"
      ? { ...item, ...patch }
      : item
  );

  await db.from("messages").update({ tool_calls: updated }).eq("id", messageId);
}
