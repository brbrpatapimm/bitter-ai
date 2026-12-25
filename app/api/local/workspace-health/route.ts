import { NextResponse } from "next/server";
import fs from "fs";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { isSensitiveHostConfigDir } from "@/lib/request-security";
import { inspectWorkspaceStack, runGitInspect } from "@/lib/project-intel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ available: false });
  }

  const url = new URL(request.url);
  const cwd = (url.searchParams.get("cwd") || "").trim();
  if (!cwd || !fs.existsSync(cwd)) {
    return NextResponse.json({ available: false });
  }
  if (isSensitiveHostConfigDir(cwd)) {
    return NextResponse.json(
      { error: "Inspecting sensitive host config directories is blocked" },
      { status: 403 }
    );
  }

  const stackInfo = inspectWorkspaceStack(cwd);
  const [gitStatus, gitLog] = await Promise.all([
    runGitInspect(cwd, "status").catch(() => null),
    runGitInspect(cwd, "log").catch(() => null),
  ]);

  let branch = "";
  const changedFiles: string[] = [];
  if (gitStatus?.ok && gitStatus.output) {
    const lines = gitStatus.output.split(/\r?\n/).filter(Boolean);
    for (const ln of lines) {
      if (ln.startsWith("## ")) {
        branch = ln.replace(/^##\s+/, "").split("...")[0].trim();
      } else if (/^[ MADRCU?!]{2}\s+/.test(ln)) {
        changedFiles.push(ln.slice(3).trim());
      }
    }
  }

  const lastCommit =
    gitLog?.ok && gitLog.output
      ? gitLog.output.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() || ""
      : "";

  return NextResponse.json({
    available: true,
    cwd,
    languages: stackInfo.languages,
    packageManager: stackInfo.packageManagers?.[0] ?? null,
    branch: branch || null,
    dirtyCount: changedFiles.length,
    changedFiles: changedFiles.slice(0, 8),
    lastCommit: lastCommit.slice(0, 110) || null,
  });
}
