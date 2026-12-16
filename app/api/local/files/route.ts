import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import {
  deleteLocalFileSafe,
  getDefaultLocalCwd,
  isLocalDesktopRuntime,
  listLocalWorkspaceFiles,
  readLocalFile,
  writeLocalFile,
} from "@/lib/local-fs";
import { isSensitiveHostConfigDir, resolvePathConfinedToRoot } from "@/lib/request-security";

const saveLocalFileSchema = z.object({
  cwd: z.string().trim().min(1).max(500),
  workspaceId: z.string().trim().min(1).max(120),
  path: z.string().trim().min(1).max(300),
  content: z.string().max(1_000_000),
});

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const rawCwd = searchParams.get("cwd")?.trim() || "";
  const workspaceId = searchParams.get("workspaceId")?.trim() || "local";
  const singleFile = searchParams.get("file")?.trim() || "";
  const effectiveCwd = rawCwd && fs.existsSync(rawCwd) ? rawCwd : getDefaultLocalCwd();

  if (singleFile) {
    const resolvedTarget = path.isAbsolute(singleFile)
      ? path.resolve(singleFile)
      : path.resolve(effectiveCwd, singleFile);
    if (isSensitiveHostConfigDir(path.dirname(resolvedTarget))) {
      return NextResponse.json(
        { error: "Reading sensitive host config directories is blocked" },
        { status: 403 }
      );
    }
    if (!fs.existsSync(resolvedTarget)) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }
    const stat = fs.statSync(resolvedTarget);
    if (stat.isDirectory()) {
      return NextResponse.json({ kind: "directory", path: resolvedTarget });
    }
    if (stat.size > 1_000_000) {
      return NextResponse.json({ kind: "binary_or_large", path: resolvedTarget });
    }
    const readRes = readLocalFile(resolvedTarget, effectiveCwd);
    if (readRes.error || typeof readRes.content !== "string") {
      return NextResponse.json({ kind: "binary_or_large", path: resolvedTarget });
    }
    const relOrAbs = resolvedTarget.toLowerCase().startsWith(path.resolve(effectiveCwd).toLowerCase())
      ? path.relative(path.resolve(effectiveCwd), resolvedTarget).replace(/\\/g, "/")
      : resolvedTarget.replace(/\\/g, "/");
    return NextResponse.json({
      kind: "file",
      file: {
        id: `local:${relOrAbs}`,
        workspace_id: workspaceId,
        path: relOrAbs,
        content: readRes.content,
        storage_path: resolvedTarget,
        updated_at: stat.mtime.toISOString(),
      },
    });
  }

  const files = listLocalWorkspaceFiles(effectiveCwd, workspaceId);
  return NextResponse.json({ files, cwd: effectiveCwd });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const parsed = saveLocalFileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid file payload" }, { status: 400 });
  }

  try {
    if (isSensitiveHostConfigDir(parsed.data.cwd)) {
      return NextResponse.json({ error: "Writing to sensitive host config directories is blocked" }, { status: 403 });
    }
    const confined = resolvePathConfinedToRoot(parsed.data.path, parsed.data.cwd);
    if (!confined.ok || !confined.resolved) {
      return NextResponse.json(
        { error: confined.error || "File path escapes workspace root" },
        { status: 403 }
      );
    }
    const abs = writeLocalFile(confined.resolved, parsed.data.content, parsed.data.cwd);
    const rel = path.relative(path.resolve(parsed.data.cwd), abs).replace(/\\/g, "/");
    return NextResponse.json({
      file: {
        id: `local:${rel}`,
        workspace_id: parsed.data.workspaceId,
        path: rel,
        content: parsed.data.content,
        storage_path: abs,
        updated_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save file" },
      { status: 400 }
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const cwd = searchParams.get("cwd")?.trim();
  const relPath = searchParams.get("path")?.trim();
  if (!cwd || !relPath) {
    return NextResponse.json({ error: "Missing cwd or path" }, { status: 400 });
  }

  try {
    deleteLocalFileSafe(relPath, cwd);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to delete file" },
      { status: 400 }
    );
  }
}
