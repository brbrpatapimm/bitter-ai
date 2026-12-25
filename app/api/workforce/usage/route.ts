import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import type { ProviderUsageEvent } from "@/lib/metrics/usage-ledger";
import { getWorkspaceUsageSummary, upsertUsageLedgerEvent } from "@/lib/metrics/usage-ledger-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const url = new URL(request.url);
  const workspaceRoot = url.searchParams.get("workspaceRoot")?.trim() || "";
  if (!workspaceRoot) return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  const blockedGet = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blockedGet) return blockedGet;
  return NextResponse.json({
    summary: getWorkspaceUsageSummary({ ownerId: auth.userId, workspaceRoot }),
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.workspaceRoot !== "string" || !body.event || typeof body.event !== "object") {
    return NextResponse.json({ error: "workspaceRoot and event are required" }, { status: 400 });
  }
  const wsRootPost = body.workspaceRoot.trim();
  const blockedPost = rejectSensitiveWorkspaceRoot(wsRootPost);
  if (blockedPost) return blockedPost;
  const incomingEvent = body.event as ProviderUsageEvent;
  const res = upsertUsageLedgerEvent({
    ownerId: auth.userId,
    workspaceRoot: wsRootPost,
    event: { ...incomingEvent, source: "api_ingestion" },
  });
  return NextResponse.json(res, { status: res.action === "inserted" ? 201 : 200 });
}
