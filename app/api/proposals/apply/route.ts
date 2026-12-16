import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { persistWorkspaceFile } from "@/lib/workspace-files";
import { isLocalDesktopRuntime, writeLocalFile } from "@/lib/local-fs";
import { isSensitiveHostConfigDir, isUncPath } from "@/lib/request-security";
import type { AgentToolItem } from "@/lib/types";

const proposalActionSchema = z.object({
  messageId: z.string().uuid(),
  proposalId: z.string().min(1),
  action: z.enum(["apply", "reject"]),
});

const inFlightProposalKeys = new Set<string>();

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = proposalActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid proposal payload" }, { status: 400 });
  }

  const { messageId, proposalId, action } = parsed.data;
  const lockKey = `${messageId}:${proposalId}`;
  if (inFlightProposalKeys.has(lockKey)) {
    return NextResponse.json({ error: "Proposal is already being processed" }, { status: 409 });
  }
  inFlightProposalKeys.add(lockKey);

  try {
    const { data: msg, error: msgErr } = await auth.db
      .from("messages")
      .select("id, conversation_id, tool_calls, conversations!inner(workspace_id, user_id)")
      .eq("id", messageId)
      .maybeSingle();

    if (msgErr || !msg) {
      return NextResponse.json({ error: "Message not found" }, { status: 404 });
    }

    const convRelation = msg.conversations as unknown as
      | { workspace_id: string; user_id: string }
      | Array<{ workspace_id: string; user_id: string }>;
    const conv = Array.isArray(convRelation) ? convRelation[0] : convRelation;

    if (!conv || conv.user_id !== auth.userId) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const toolCalls = Array.isArray(msg.tool_calls)
      ? (msg.tool_calls as AgentToolItem[])
      : [];

    const target = toolCalls.find(
      (item) => item.id === proposalId && item.kind === "write_file"
    );

    if (!target || target.kind !== "write_file") {
      return NextResponse.json({ error: "Proposal not found" }, { status: 404 });
    }

    if (target.status !== "pending") {
      return NextResponse.json({ error: "Proposal has already been resolved" }, { status: 409 });
    }

    const isAbsoluteLocal =
      isLocalDesktopRuntime() &&
      (/^[a-zA-Z]:[\\/]/.test(target.path) || target.path.startsWith("/"));

    if (action === "apply" && isAbsoluteLocal) {
      if (
        isUncPath(target.path) ||
        target.path.split(/[\\/]/).includes("..") ||
        isSensitiveHostConfigDir(target.path)
      ) {
        return NextResponse.json({ error: "Disallowed local proposal path" }, { status: 403 });
      }
    }

    // Commit DB state transition first so DB failure never leaves disk mutated while proposal stays pending
    const nextStatus = action === "apply" ? "applied" : "rejected";
    const updatedTools = toolCalls.map((item) =>
      item.id === proposalId ? { ...item, status: nextStatus } : item
    );

    const { error: updateErr } = await auth.db
      .from("messages")
      .update({ tool_calls: updatedTools })
      .eq("id", messageId);

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 500 });
    }

    let savedFile = null;
    if (action === "apply") {
      try {
        if (isAbsoluteLocal) {
          writeLocalFile(target.path, target.proposedContent, "");
        } else {
          savedFile = await persistWorkspaceFile(
            auth.db,
            auth.userId,
            conv.workspace_id,
            target.path,
            target.proposedContent
          );
        }
      } catch (writeErr) {
        // Roll back DB status to pending if disk/workspace write failed
        await auth.db
          .from("messages")
          .update({ tool_calls: toolCalls })
          .eq("id", messageId);
        return NextResponse.json(
          { error: writeErr instanceof Error ? writeErr.message : "Failed to apply proposal" },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({
      status: nextStatus,
      file: savedFile,
      tool_calls: updatedTools,
    });
  } finally {
    inFlightProposalKeys.delete(lockKey);
  }
}
