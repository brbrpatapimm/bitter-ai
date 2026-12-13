import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { listWorkspaceCheckpoints, rollbackToCheckpoint } from "@/lib/checkpoints";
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
  const checkpoints = await listWorkspaceCheckpoints(cwd);
  return NextResponse.json({ cwd, checkpoints });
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
    };

    if (body.action !== "rollback") {
      return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
    }

    const cwd = resolveSafeWorkspaceCwd(body.cwd);
    const result = await rollbackToCheckpoint({
      cwd,
      checkpointId: body.checkpointId?.trim() || undefined,
    });

    return NextResponse.json({ ok: true, cwd, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Rollback failed";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
