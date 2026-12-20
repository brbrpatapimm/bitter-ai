import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import {
  getWorkspaceCheckpointRetention,
  listWorkspaceCheckpoints,
  recoverIncompleteCheckpoints,
  rollbackToCheckpoint,
} from "@/lib/checkpoints";
import { getDefaultLocalCwd, isLocalDesktopRuntime, resolveLocalPath } from "@/lib/local-fs";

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
      previewHashes?: Record<string, string>;
      forcePaths?: string[];
      allowLegacy?: boolean;
    };

    const cwd = resolveSafeWorkspaceCwd(body.cwd);
    if (body.action === "recover") {
      const report = await recoverIncompleteCheckpoints({ cwd });
      return NextResponse.json({ ok: true, cwd, ...report });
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

    return NextResponse.json({ ok: result.status !== "failed", cwd, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Rollback failed";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
