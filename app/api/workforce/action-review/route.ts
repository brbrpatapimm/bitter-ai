import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import type { PermissionCapability, WorkspaceTrustLevel } from "@/lib/permissions/policy";
import {
  approveActionProposal,
  executeApprovedAction,
  listActionAuditLog,
  listActionProposals,
  listActionReceipts,
  proposeAndReviewAction,
  type ActionOrigin,
} from "@/lib/workforce/action-reviewer";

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
  if (!workspaceRoot) {
    return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  }
  return NextResponse.json({
    proposals: listActionProposals({ ownerId: auth.userId, workspaceRoot }),
    receipts: listActionReceipts({ ownerId: auth.userId, workspaceRoot }),
    audit: listActionAuditLog({ ownerId: auth.userId, workspaceRoot }),
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const workspaceRoot = typeof body.workspaceRoot === "string" ? body.workspaceRoot.trim() : "";
  if (!workspaceRoot) {
    return NextResponse.json({ error: "workspaceRoot is required" }, { status: 400 });
  }

  if (body.action === "propose") {
    const proposal = await proposeAndReviewAction({
      input: {
        ownerId: auth.userId,
        workspaceRoot,
        origin: String(body.origin ?? "chat") as ActionOrigin,
        actorId: String(body.actorId ?? "agent"),
        tool: String(body.tool ?? "read_file"),
        capability: String(body.capability ?? "read") as PermissionCapability,
        targetPath: typeof body.targetPath === "string" ? body.targetPath : null,
        args: (body.args && typeof body.args === "object"
          ? body.args
          : {}) as Record<string, unknown>,
        targetSha: String(body.targetSha ?? "HEAD"),
        impactSummary: String(body.impactSummary ?? "Proposed action"),
        trustLevel: (body.trustLevel === "untrusted" ? "untrusted" : "trusted") as WorkspaceTrustLevel,
        policyVersion: typeof body.policyVersion === "string" ? body.policyVersion : "v1",
        proposerModelId: typeof body.proposerModelId === "string" ? body.proposerModelId : undefined,
        allowedTargets: Array.isArray(body.allowedTargets) ? body.allowedTargets.map(String) : undefined,
        forbiddenTargets: Array.isArray(body.forbiddenTargets) ? body.forbiddenTargets.map(String) : undefined,
      },
      reviewer: null,
    });
    return NextResponse.json({ ok: true, proposal }, { status: 201 });
  }

  const proposalId = typeof body.proposalId === "string" ? body.proposalId.trim() : "";
  if (!proposalId) {
    return NextResponse.json({ error: "proposalId is required" }, { status: 400 });
  }

  if (body.action === "approve") {
    const res = approveActionProposal({
      proposalId,
      ownerId: auth.userId,
      workspaceRoot,
      approvedBy: auth.userId,
      decisionSource: "user",
    });
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
    return NextResponse.json({ ok: true, grant: res.grant });
  }

  if (body.action === "execute") {
    const execRes = await executeApprovedAction({
      proposalId,
      grantId: typeof body.grantId === "string" ? body.grantId : null,
      ownerId: auth.userId,
      workspaceRoot,
      workerId: String(body.workerId ?? "worker-api"),
      liveArgs: (body.args && typeof body.args === "object"
        ? body.args
        : {}) as Record<string, unknown>,
      liveTargetSha: String(body.targetSha ?? "HEAD"),
      livePolicyVersion: typeof body.policyVersion === "string" ? body.policyVersion : undefined,
      effectFn: () => ({ applied: true, executedAt: Date.now() }),
    });
    if (!execRes.ok) {
      return NextResponse.json(
        { ok: false, code: execRes.code, error: execRes.error, receipt: execRes.receipt },
        { status: execRes.code === "not_found" ? 404 : 409 }
      );
    }
    return NextResponse.json({ ok: true, receipt: execRes.receipt, result: execRes.result });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
