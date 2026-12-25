import { NextResponse } from "next/server";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { rejectSensitiveWorkspaceRoot } from "@/lib/workforce/workspace-guard";
import type { PermissionCapability, WorkspaceTrustLevel } from "@/lib/permissions/policy";
import {
  approveActionProposal,
  executeApprovedAction,
  getActionProposal,
  listActionAuditLog,
  listActionProposals,
  listActionReceipts,
  proposeAndReviewAction,
  type ActionOrigin,
} from "@/lib/workforce/action-reviewer";
import {
  executeTypedActionAdapter,
  previewActionEffect,
  reconcilePendingActionReceipts,
  undoActionReceipt,
  validateActionBeforeConsume,
} from "@/lib/workforce/action-executor";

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
  const blocked = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blocked) return blocked;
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
  const blocked = rejectSensitiveWorkspaceRoot(workspaceRoot);
  if (blocked) return blocked;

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

  if (body.action === "reconcile") {
    const proposalId = typeof body.proposalId === "string" ? body.proposalId.trim() : undefined;
    const summary = reconcilePendingActionReceipts({
      ownerId: auth.userId,
      workspaceRoot,
      proposalId,
    });
    return NextResponse.json({ ok: true, ...summary });
  }

  if (body.action === "undo") {
    const receiptId = typeof body.receiptId === "string" ? body.receiptId.trim() : "";
    if (!receiptId) {
      return NextResponse.json({ error: "receiptId is required" }, { status: 400 });
    }
    const res = await undoActionReceipt({
      receiptId,
      ownerId: auth.userId,
      workspaceRoot,
    });
    if (!res.ok) {
      return NextResponse.json({ ok: false, error: res.error }, { status: res.status });
    }
    return NextResponse.json(res);
  }

  const proposalId = typeof body.proposalId === "string" ? body.proposalId.trim() : "";
  if (!proposalId) {
    return NextResponse.json({ error: "proposalId is required" }, { status: 400 });
  }

  if (body.action === "preview") {
    const proposal = getActionProposal({
      proposalId,
      ownerId: auth.userId,
      workspaceRoot,
    });
    if (!proposal) {
      return NextResponse.json({ error: "Action proposal not found" }, { status: 404 });
    }
    const liveArgs = (body.args && typeof body.args === "object"
      ? body.args
      : {}) as Record<string, unknown>;
    const preview = previewActionEffect({ proposal, workspaceRoot, liveArgs });
    return NextResponse.json({ ok: true, preview });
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
    const liveArgs = (body.args && typeof body.args === "object"
      ? body.args
      : {}) as Record<string, unknown>;
    const execRes = await executeApprovedAction({
      proposalId,
      grantId: typeof body.grantId === "string" ? body.grantId : null,
      ownerId: auth.userId,
      workspaceRoot,
      workerId: String(body.workerId ?? "worker-api"),
      liveArgs,
      liveTargetSha: String(body.targetSha ?? "HEAD"),
      livePolicyVersion: typeof body.policyVersion === "string" ? body.policyVersion : undefined,
      validateBeforeConsume: (proposal) =>
        validateActionBeforeConsume({ proposal, workspaceRoot, liveArgs }),
      effectFn: (proposal) =>
        executeTypedActionAdapter({
          proposal,
          ownerId: auth.userId,
          workspaceRoot,
          liveArgs,
        }),
    });
    if (!execRes.ok) {
      const status =
        execRes.code === "not_found"
          ? 404
          : execRes.code === "unsupported_tool"
            ? 422
            : 409;
      return NextResponse.json(
        { ok: false, code: execRes.code, error: execRes.error, receipt: execRes.receipt },
        { status }
      );
    }
    return NextResponse.json({ ok: true, receipt: execRes.receipt, result: execRes.result });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
