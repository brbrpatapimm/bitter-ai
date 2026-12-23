import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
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
  const incomingEvent = body.event as ProviderUsageEvent;
  const res = upsertUsageLedgerEvent({
    ownerId: auth.userId,
    workspaceRoot: body.workspaceRoot.trim(),
    event: { ...incomingEvent, source: "api_ingestion" },
  });
  return NextResponse.json(res, { status: res.action === "inserted" ? 201 : 200 });
}
