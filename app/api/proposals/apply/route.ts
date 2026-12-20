import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import {
  completeFileCheckpointSnapshot,
  markFileCheckpointFailed,
  recordFileCheckpointSnapshot,
} from "@/lib/checkpoints";
import { persistWorkspaceFile } from "@/lib/workspace-files";
import { isLocalDesktopRuntime, writeLocalFile } from "@/lib/local-fs";
import { AtomicWriteConflictError, type ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import { isSensitiveHostConfigDir, isUncPath } from "@/lib/request-security";
import type { AgentToolItem, FileProposal } from "@/lib/types";

const proposalActionSchema = z.object({
  messageId: z.string().uuid(),
  proposalId: z.string().min(1),
  action: z.enum(["apply", "reject"]),
  localCwd: z.string().max(1000).optional(),
});

const inFlightProposalKeys = new Set<string>();

function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function buildProposalCheckpointId(proposalId: string): string {
  const safe = proposalId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
  return `cp_prop_${safe || "item"}`;
}

function verifyProposalMatchesDiskBase(
  target: FileProposal,
  snapshot: { validatedBaseExisted?: boolean; validatedBaseHash?: string | null }
): { ok: true } | { ok: false; reason: string } {
  const existed = Boolean(snapshot.validatedBaseExisted);
  if (!existed) {
    if (target.originalContent === "") return { ok: true };
    return { ok: false, reason: "File was deleted on disk after proposal was generated." };
  }
  const expectedOrigHash = sha256Text(target.originalContent);
  if (snapshot.validatedBaseHash !== expectedOrigHash) {
    return { ok: false, reason: "File changed on disk since proposal was generated; manual edits preserved." };
  }
  return { ok: true };
}

async function applyLocalProposalSafely(params: {
  target: FileProposal;
  conversationId: string;
  messageId: string;
  proposalId: string;
  localCwd?: string;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { target, conversationId, messageId, proposalId, localCwd } = params;
  const resolvedTarget = path.resolve(target.path);
  const cwd = localCwd && localCwd.trim() ? path.resolve(localCwd.trim()) : path.dirname(resolvedTarget);
  const checkpointId = buildProposalCheckpointId(proposalId);
  const owner = { conversationId, userMessageId: messageId, workspaceCwd: cwd };
  const initialOp = fs.existsSync(resolvedTarget) ? "edit" : "create";

  const snapshot = await recordFileCheckpointSnapshot({
    checkpointId,
    owner,
    cwd,
    targetPath: resolvedTarget,
    operation: initialOp,
    expectedAfterContent: target.proposedContent,
    label: "Auto snapshot before proposal apply",
  });
  if (!snapshot.recorded && !(snapshot.reason === "already_snapshotted" && snapshot.backupValid !== false)) {
    return {
      ok: false,
      status: 409,
      error: `Blocked proposal apply because a recoverable checkpoint could not be recorded (${snapshot.reason ?? "unknown"}).`,
    };
  }

  const baseCheck = verifyProposalMatchesDiskBase(target, snapshot);
  if (!baseCheck.ok) {
    await markFileCheckpointFailed({
      checkpointId, owner, cwd, targetPath: resolvedTarget, operationId: snapshot.operationId, reason: baseCheck.reason,
    });
    return { ok: false, status: 409, error: baseCheck.reason };
  }

  const expectedBase: ExpectedFileBase = {
    existed: Boolean(snapshot.validatedBaseExisted),
    hash: snapshot.validatedBaseHash ?? null,
  };
  const actualOp = expectedBase.existed ? "edit" : "create";

  try {
    const writtenPath = writeLocalFile(resolvedTarget, target.proposedContent, cwd, { expectedBase });
    const completion = await completeFileCheckpointSnapshot({
      checkpointId,
      owner,
      cwd,
      targetPath: writtenPath,
      operation: actualOp,
      operationId: snapshot.operationId,
      expectedAfterContent: target.proposedContent,
    });
    if (!completion.completed) {
      return {
        ok: false,
        status: 409,
        error: `File was modified externally after proposal write (${completion.reason ?? "checkpoint_conflict"}); preserved external version.`,
      };
    }
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to apply proposal";
    await markFileCheckpointFailed({
      checkpointId, owner, cwd, targetPath: resolvedTarget, operationId: snapshot.operationId, reason: msg,
    });
    return { ok: false, status: err instanceof AtomicWriteConflictError ? 409 : 500, error: msg };
  }
}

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

  const { messageId, proposalId, action, localCwd } = parsed.data;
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
      if (isAbsoluteLocal) {
        const localRes = await applyLocalProposalSafely({
          target,
          conversationId: msg.conversation_id,
          messageId,
          proposalId,
          localCwd,
        });
        if (!localRes.ok) {
          await auth.db.from("messages").update({ tool_calls: toolCalls }).eq("id", messageId);
          return NextResponse.json({ error: localRes.error, conflict: localRes.status === 409 }, { status: localRes.status });
        }
      } else {
        try {
          savedFile = await persistWorkspaceFile(
            auth.db,
            auth.userId,
            conv.workspace_id,
            target.path,
            target.proposedContent
          );
        } catch (writeErr) {
          await auth.db.from("messages").update({ tool_calls: toolCalls }).eq("id", messageId);
          return NextResponse.json(
            { error: writeErr instanceof Error ? writeErr.message : "Failed to apply proposal" },
            { status: 500 }
          );
        }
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
