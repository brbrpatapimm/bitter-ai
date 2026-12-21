import "server-only";
import { NextResponse } from "next/server";
import type { AuthContext } from "@/lib/auth";
import {
  MEMORY_DELETION_SCOPE_NOTICE,
  correctEpisodicMemory,
  deleteMemoriesByWorkspaceScopeConfirmed,
  deleteScopedMemoryById,
  exportScopedMemories,
  listScopedEpisodicMemoriesPage,
  rebuildMemoryFtsIndex,
  upsertEpisodicMemory,
  type EpisodicMemoryCategory,
  type EpisodicMemoryKind,
} from "@/lib/memory-index";
import { canonicalWorkspaceEpisodicScope } from "@/lib/memory/workspace-identity";

export interface ResolvedOwnedScope {
  ok: true;
  scope: string;
  scopeType: "global" | "workspace";
  workspaceId?: string;
  workspaceName?: string;
}

export interface DeniedOwnedScope {
  ok: false;
  status: 400 | 403;
  error: string;
}

export type OwnedScopeResult = ResolvedOwnedScope | DeniedOwnedScope;

export async function resolveOwnedMemoryScope(
  auth: AuthContext,
  scopeType: "global" | "workspace",
  workspaceId?: string
): Promise<OwnedScopeResult> {
  if (scopeType === "global") {
    return { ok: true, scope: "global", scopeType: "global" };
  }
  const cleanId = (workspaceId || "").trim();
  if (!cleanId) {
    return { ok: false, status: 400, error: "Workspace ID is required for workspace-scoped memory." };
  }
  try {
    const { data, error } = await auth.db
      .from("workspaces")
      .select("id, name")
      .eq("id", cleanId)
      .eq("user_id", auth.userId)
      .maybeSingle();

    if (error || !data || typeof data.id !== "string") {
      return { ok: false, status: 403, error: "Workspace not found or access denied." };
    }
    const workspaceName = typeof data.name === "string" ? data.name : cleanId;
    return {
      ok: true,
      scope: canonicalWorkspaceEpisodicScope(data.id),
      scopeType: "workspace",
      workspaceId: data.id,
      workspaceName,
    };
  } catch {
    return { ok: false, status: 403, error: "Workspace ownership verification failed." };
  }
}

export type EpisodicControlAction =
  | {
      action: "episodic_list";
      scopeType: "global" | "workspace";
      workspaceId?: string;
      offset?: number;
      limit?: number;
      cursor?: string;
    }
  | {
      action: "episodic_add";
      scopeType: "global" | "workspace";
      workspaceId?: string;
      category: EpisodicMemoryCategory;
      memoryKind?: EpisodicMemoryKind;
      title: string;
      content: string;
      filePath?: string;
      fileHash?: string;
    }
  | {
      action: "episodic_correct";
      scopeType: "global" | "workspace";
      workspaceId?: string;
      id: number;
      newContent: string;
      newTitle?: string;
      newMemoryKind?: EpisodicMemoryKind;
      expectedVersionHash?: string;
    }
  | {
      action: "episodic_delete";
      scopeType: "global" | "workspace";
      workspaceId?: string;
      id: number;
    }
  | {
      action: "episodic_export";
      scopeType: "global" | "workspace";
      workspaceId?: string;
    }
  | {
      action: "episodic_wipe_workspace";
      workspaceId: string;
      confirmWorkspaceName: string;
      expectedCount: number;
    };

export async function handleEpisodicControlPost(
  auth: AuthContext,
  payload: EpisodicControlAction
): Promise<NextResponse> {
  if (payload.action === "episodic_wipe_workspace") {
    return handleWorkspaceWipe(auth, payload);
  }

  const resolved = await resolveOwnedMemoryScope(auth, payload.scopeType, payload.workspaceId);
  if (!resolved.ok) {
    return NextResponse.json({ ok: false, error: resolved.error }, { status: resolved.status });
  }

  switch (payload.action) {
    case "episodic_list": {
      const limit =
        typeof payload.limit === "number" && Number.isFinite(payload.limit)
          ? Math.min(100, Math.max(1, Math.floor(payload.limit)))
          : 100;
      const offset =
        typeof payload.offset === "number" && Number.isFinite(payload.offset)
          ? Math.max(0, Math.floor(payload.offset))
          : 0;
      const page = listScopedEpisodicMemoriesPage(resolved.scope, {
        limit,
        offset,
        cursor: payload.cursor,
      });
      if (page.cursorError) {
        return NextResponse.json({ ok: false, error: page.cursorError }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        scope: resolved.scope,
        workspaceName: resolved.workspaceName ?? null,
        items: page.items,
        totalCount: page.totalCount,
        hasMore: page.hasMore,
        limit: page.limit,
        offset: page.offset,
        nextOffset: page.nextOffset,
        nextCursor: page.nextCursor,
        deletionNotice: MEMORY_DELETION_SCOPE_NOTICE,
      });
    }

    case "episodic_add": {
      const res = upsertEpisodicMemory({
        scope: resolved.scope,
        category: payload.category,
        memoryKind: payload.memoryKind,
        sourceKind: "user_confirmed",
        title: payload.title,
        content: payload.content,
        confidence: 0.95,
        filePath: payload.filePath,
        fileHash: payload.fileHash,
      });
      if (!res.ok) {
        return NextResponse.json(
          { ok: false, error: res.reason || "Memory entry rejected" },
          { status: 400 }
        );
      }
      const page = listScopedEpisodicMemoriesPage(resolved.scope, { limit: 100, offset: 0 });
      return NextResponse.json({
        ok: true,
        id: res.id,
        actionResult: res.action,
        scope: resolved.scope,
        items: page.items,
        totalCount: page.totalCount,
        hasMore: page.hasMore,
        nextOffset: page.nextOffset,
        nextCursor: page.nextCursor,
      });
    }

    case "episodic_correct": {
      const res = correctEpisodicMemory({
        id: payload.id,
        scope: resolved.scope,
        newContent: payload.newContent,
        newTitle: payload.newTitle,
        newMemoryKind: payload.newMemoryKind,
        expectedVersionHash: payload.expectedVersionHash,
      });
      if (!res.ok) {
        if (res.conflict) {
          const page = listScopedEpisodicMemoriesPage(resolved.scope, { limit: 100, offset: 0 });
          return NextResponse.json(
            {
              ok: false,
              conflict: true,
              error: res.reason || "Revision conflict detected. Refresh to load the latest memory.",
              scope: resolved.scope,
              items: page.items,
              totalCount: page.totalCount,
              hasMore: page.hasMore,
            },
            { status: 409 }
          );
        }
        const status = res.reason?.includes("not found") ? 404 : 400;
        return NextResponse.json(
          { ok: false, error: res.reason || "Correction rejected" },
          { status }
        );
      }
      rebuildMemoryFtsIndex();
      const page = listScopedEpisodicMemoriesPage(resolved.scope, { limit: 100, offset: 0 });
      return NextResponse.json({
        ok: true,
        id: res.id,
        supersededId: res.supersededId,
        versionHash: res.versionHash,
        scope: resolved.scope,
        items: page.items,
        totalCount: page.totalCount,
        hasMore: page.hasMore,
        nextOffset: page.nextOffset,
        nextCursor: page.nextCursor,
      });
    }

    case "episodic_delete": {
      const deleted = deleteScopedMemoryById(payload.id, resolved.scope);
      if (!deleted) {
        return NextResponse.json(
          { ok: false, error: "Memory entry not found in this scope." },
          { status: 404 }
        );
      }
      rebuildMemoryFtsIndex();
      const page = listScopedEpisodicMemoriesPage(resolved.scope, { limit: 100, offset: 0 });
      return NextResponse.json({
        ok: true,
        deleted: true,
        scope: resolved.scope,
        items: page.items,
        totalCount: page.totalCount,
        hasMore: page.hasMore,
        nextOffset: page.nextOffset,
        nextCursor: page.nextCursor,
        deletionNotice: MEMORY_DELETION_SCOPE_NOTICE,
      });
    }

    case "episodic_export": {
      const items = exportScopedMemories(resolved.scope);
      return NextResponse.json({
        ok: true,
        scope: resolved.scope,
        workspaceName: resolved.workspaceName ?? null,
        exportedAt: new Date().toISOString(),
        count: items.length,
        items,
      });
    }
  }
}

async function handleWorkspaceWipe(
  auth: AuthContext,
  payload: Extract<EpisodicControlAction, { action: "episodic_wipe_workspace" }>
): Promise<NextResponse> {
  const resolved = await resolveOwnedMemoryScope(auth, "workspace", payload.workspaceId);
  if (!resolved.ok) {
    return NextResponse.json({ ok: false, error: resolved.error }, { status: resolved.status });
  }

  const expectedName = (resolved.workspaceName || "").trim();
  const providedName = payload.confirmWorkspaceName.trim();
  if (!expectedName || providedName.toLowerCase() !== expectedName.toLowerCase()) {
    return NextResponse.json(
      {
        ok: false,
        error: `Confirmation project name does not match "${expectedName}".`,
      },
      { status: 400 }
    );
  }

  const wiped = deleteMemoriesByWorkspaceScopeConfirmed({
    scope: resolved.scope,
    expectedActiveCount: payload.expectedCount,
  });
  if (wiped.mismatch) {
    return NextResponse.json(
      {
        ok: false,
        error: `Confirmation item count mismatch: expected ${wiped.actualActiveCount}, received ${payload.expectedCount}.`,
        actualCount: wiped.actualActiveCount,
      },
      { status: 400 }
    );
  }
  if (!wiped.ok) {
    return NextResponse.json(
      { ok: false, error: "Failed to clear workspace memories." },
      { status: 500 }
    );
  }
  rebuildMemoryFtsIndex();
  return NextResponse.json({
    ok: true,
    scope: resolved.scope,
    workspaceId: resolved.workspaceId,
    workspaceName: expectedName,
    actualCount: wiped.actualActiveCount,
    deletedCount: wiped.deletedActiveCount,
    purgedRows: wiped.purgedRows,
    scopeGeneration: wiped.scopeGeneration,
    remainingSummary: wiped.remainingSummary,
    totalCount: 0,
    items: [],
    deletionNotice: MEMORY_DELETION_SCOPE_NOTICE,
  });
}
