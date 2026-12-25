import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import {
  getWorkspaceCheckpointRetention,
  listWorkspaceCheckpoints,
  recoverIncompleteCheckpoints,
  rollbackToCheckpoint,
} from "@/lib/checkpoints";
import {
  forkSessionSnapshot,
  rollbackSessionToUndoPoint,
} from "@/lib/chat/session-recovery";
import { getDefaultLocalCwd, isLocalDesktopRuntime, resolveLocalPath } from "@/lib/local-fs";
import { isSensitiveHostConfigDir } from "@/lib/request-security";

function resolveSafeWorkspaceCwd(rawCwd: string | null | undefined): string {
  const fallback = getDefaultLocalCwd();
  if (!rawCwd || !rawCwd.trim()) return fallback;
  return resolveLocalPath(rawCwd.trim(), fallback);
}

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const url = new URL(request.url);
  const cwd = resolveSafeWorkspaceCwd(url.searchParams.get("cwd"));
  if (isSensitiveHostConfigDir(cwd)) {
    return NextResponse.json(
      { error: "Accessing sensitive host config directories is blocked" },
      { status: 403 }
    );
  }
  const [checkpoints, retention] = await Promise.all([
    listWorkspaceCheckpoints(cwd),
    getWorkspaceCheckpointRetention(cwd),
  ]);
  return NextResponse.json({ cwd, checkpoints, retention });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  try {
    const body = (await request.json()) as {
      action?: string;
      cwd?: string;
      checkpointId?: string;
      conversationId?: string;
      forkConversationId?: string;
      branchEventSeq?: number;
      targetEventSeq?: number;
      previewHashes?: Record<string, string>;
      forcePaths?: string[];
      allowLegacy?: boolean;
    };

    const cwd = resolveSafeWorkspaceCwd(body.cwd);
    if (isSensitiveHostConfigDir(cwd)) {
      return NextResponse.json(
        { error: "Accessing sensitive host config directories is blocked" },
        { status: 403 }
      );
    }
    if (body.action === "recover") {
      const report = await recoverIncompleteCheckpoints({ cwd });
      return NextResponse.json({ ok: true, cwd, ...report });
    }
    if (body.action === "fork_session") {
      const srcId = body.conversationId?.trim();
      const forkId = body.forkConversationId?.trim();
      if (!srcId || !forkId) {
        return NextResponse.json(
          { error: "conversationId and forkConversationId are required" },
          { status: 400 }
        );
      }
      const forked = forkSessionSnapshot({
        sourceConversationId: srcId,
        forkConversationId: forkId,
        branchEventSeq:
          typeof body.branchEventSeq === "number" && Number.isFinite(body.branchEventSeq)
            ? body.branchEventSeq
            : 0,
        sourceMessages: [],
      });
      return NextResponse.json({ ok: true, forked });
    }
    if (body.action !== "rollback") {
      return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
    }

    const result = await rollbackToCheckpoint({
      cwd,
      checkpointId: body.checkpointId?.trim() || undefined,
      previewHashes: body.previewHashes,
      forcePaths: Array.isArray(body.forcePaths) ? body.forcePaths : undefined,
      allowLegacy: Boolean(body.allowLegacy),
    });

    let sessionRollback = null;
    if (result.status !== "failed" && body.conversationId?.trim()) {
      sessionRollback = rollbackSessionToUndoPoint({
        conversationId: body.conversationId.trim(),
        targetEventSeq:
          typeof body.targetEventSeq === "number" && Number.isFinite(body.targetEventSeq)
            ? body.targetEventSeq
            : 0,
        historyUpToPoint: [],
      });
    }

    return NextResponse.json({
      ok: result.status !== "failed",
      cwd,
      ...result,
      ...(sessionRollback ? { sessionRollback } : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Rollback failed";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
