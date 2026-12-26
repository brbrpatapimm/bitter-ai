import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import { getBitterDataDir } from "@/lib/mcp-store";
import {
  listPendingLegacyOwnership,
  migrateLegacyWorkspaceMemory,
} from "@/lib/memory/workspace-identity";
import {
  loadProjectInstructions,
  readAgentPreferences,
  readMemoryContent,
  writeAgentPreferences,
  writeMemoryContentChecked,
} from "@/lib/agent-context";
import {
  confirmGlobalHabit,
  deleteGlobalHabit,
  listGlobalHabits,
  readGlobalHabitsMarkdown,
  upsertGlobalHabit,
  writeGlobalHabitsMarkdown,
} from "@/lib/habits-engine";
import { discoverWorkspaceContextDocs } from "@/lib/project-docs-index";
import { readSessionStateDoc } from "@/lib/session-state-doc";
import {
  MEMORY_DELETION_SCOPE_NOTICE,
  getMemoryAndSkillStats,
  listReviewableLegacyGlobalMemories,
  listScopedEpisodicMemoriesPage,
  migrateLegacySqliteWorkspaceScope,
} from "@/lib/memory-index";
import {
  handleEpisodicControlPost,
  resolveOwnedMemoryScope,
} from "@/lib/memory/episodic-control";
import {
  approvePendingLesson,
  listPendingLessons,
  rejectPendingLesson,
} from "@/lib/learning/structured-lesson-extractor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const personalizationPatchSchema = z.object({
  traits: z
    .array(
      z.enum([
        "direct",
        "critical",
        "mentor",
        "casual",
        "formal",
        "code_first",
        "no_tables",
        "no_filler",
        "no_emoji",
      ])
    )
    .max(12)
    .optional(),
  responseLength: z.enum(["short", "balanced", "detailed"]).optional(),
  language: z.enum(["auto", "indotech", "id", "en"]).optional(),
  liveUpdate: z.enum(["off", "brief", "detailed"]).optional(),
  customInstructions: z.string().max(4000).optional(),
});

const episodicScopeTypeSchema = z.enum(["global", "workspace"]);
const episodicCategorySchema = z.enum([
  "preference",
  "fact",
  "pitfall",
  "workflow",
  "decision",
  "episode",
]);
const episodicKindSchema = z.enum(["preference", "fact", "hypothesis"]);

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_preferences"),
    autoMemoryEnabled: z.boolean().optional(),
    autoSubagentsEnabled: z.boolean().optional(),
    defaultEffort: z.enum(["low", "medium", "high", "max"]).optional(),
    outputStyle: z.enum(["concise", "detailed", "explanatory", "custom"]).optional(),
    customStylePrompt: z.string().max(4000).optional(),
    personalization: personalizationPatchSchema.optional(),
    subagentRouting: z
      .object({
        mode: z.enum(["inherit_parent", "auto", "custom"]).optional(),
        allowCrossProviderFallback: z.boolean().optional(),
        roleModels: z
          .object({
            planner: z.string().max(200).optional(),
            explorer: z.string().max(200).optional(),
            coder: z.string().max(200).optional(),
            reviewer: z.string().max(200).optional(),
            verifier: z.string().max(200).optional(),
          })
          .optional(),
        allowedFallbackModels: z.array(z.string().max(200)).max(12).optional(),
      })
      .optional(),
  }),
  z.object({
    action: z.literal("write_memory"),
    scope: z.enum(["global", "workspace"]),
    workspaceKey: z.string().optional(),
    content: z.string().max(40_000),
  }),
  z.object({
    action: z.literal("write_habits"),
    content: z.string().max(24_000),
  }),
  z.object({
    action: z.literal("upsert_habit"),
    id: z.string().trim().max(40).optional(),
    scope: z.string().trim().max(64).optional(),
    trigger: z.string().trim().max(40).optional(),
    actionText: z.string().trim().min(5).max(220),
    safety: z.enum(["auto", "confirm"]).optional(),
    status: z.enum(["confirmed", "candidate"]).optional(),
  }),
  z.object({
    action: z.literal("confirm_habit"),
    id: z.string().trim().min(1).max(40),
  }),
  z.object({
    action: z.literal("delete_habit"),
    id: z.string().trim().min(1).max(40),
  }),
  z.object({
    action: z.literal("episodic_list"),
    scopeType: episodicScopeTypeSchema,
    workspaceId: z.string().trim().max(128).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z.string().trim().max(240).optional(),
  }),
  z.object({
    action: z.literal("episodic_add"),
    scopeType: episodicScopeTypeSchema,
    workspaceId: z.string().trim().max(128).optional(),
    category: episodicCategorySchema,
    memoryKind: episodicKindSchema.optional(),
    title: z.string().trim().min(1).max(140),
    content: z.string().trim().min(1).max(1200),
    filePath: z.string().trim().max(260).optional(),
    fileHash: z.string().trim().max(128).optional(),
  }),
  z.object({
    action: z.literal("episodic_correct"),
    scopeType: episodicScopeTypeSchema,
    workspaceId: z.string().trim().max(128).optional(),
    id: z.number().int().positive(),
    newContent: z.string().trim().min(1).max(1200),
    newTitle: z.string().trim().min(1).max(140).optional(),
    newMemoryKind: episodicKindSchema.optional(),
  }),
  z.object({
    action: z.literal("episodic_delete"),
    scopeType: episodicScopeTypeSchema,
    workspaceId: z.string().trim().max(128).optional(),
    id: z.number().int().positive(),
  }),
  z.object({
    action: z.literal("episodic_export"),
    scopeType: episodicScopeTypeSchema,
    workspaceId: z.string().trim().max(128).optional(),
  }),
  z.object({
    action: z.literal("episodic_wipe_workspace"),
    workspaceId: z.string().trim().min(1).max(128),
    confirmWorkspaceName: z.string().trim().min(1).max(120),
    expectedCount: z.number().int().min(0),
  }),
  z.object({
    action: z.literal("resolve_legacy_owner"),
    workspaceId: z.string().trim().min(1).max(128),
    kind: z.enum(["markdown", "sqlite", "both"]).optional(),
  }),
  z.object({
    action: z.literal("pending_lessons_list"),
    status: z.enum(["pending_approval", "approved", "rejected", "superseded", "all"]).optional(),
    workspaceScope: z.string().trim().max(128).optional(),
  }),
  z.object({
    action: z.literal("pending_lesson_approve"),
    id: z.string().trim().min(1).max(80),
  }),
  z.object({
    action: z.literal("pending_lesson_reject"),
    id: z.string().trim().min(1).max(80),
    reason: z.string().trim().max(240).optional(),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const cwd = searchParams.get("cwd") || undefined;
  const conversationId = searchParams.get("conversationId") || undefined;
  const requestedWorkspaceId = searchParams.get("workspaceId")?.trim() || undefined;

  let workspaceScope = "";
  let workspaceName = "";
  let ownedWorkspaceKeys: string[] = [];
  let workspaceListVerified = false;
  if (requestedWorkspaceId) {
    const owned = await resolveOwnedMemoryScope(auth, "workspace", requestedWorkspaceId);
    if (!owned.ok) {
      return NextResponse.json({ error: owned.error }, { status: owned.status });
    }
    workspaceScope = owned.scope;
    workspaceName = owned.workspaceName ?? "";
    try {
      const listRes = await auth.db
        .from("workspaces")
        .select("id")
        .eq("user_id", auth.userId);
      if (!listRes?.error && Array.isArray(listRes?.data)) {
        ownedWorkspaceKeys = listRes.data
          .map((row: { id?: unknown }) => (typeof row?.id === "string" ? row.id : ""))
          .filter(Boolean);
        workspaceListVerified = true;
      }
    } catch {
      // Never assume a single workspace owner when workspace listing fails.
      ownedWorkspaceKeys = [];
      workspaceListVerified = false;
    }
    if (workspaceListVerified) {
      migrateLegacySqliteWorkspaceScope({
        workspaceKey: requestedWorkspaceId,
        knownWorkspaceKeys: ownedWorkspaceKeys,
      });
    }
  }

  const workspaceKey = requestedWorkspaceId || cwd || "";
  const preferences = readAgentPreferences();
  const globalMemory = readMemoryContent("global");
  const workspaceMemory = workspaceKey
    ? readMemoryContent("workspace", workspaceKey, {
        knownWorkspaceKeys: workspaceListVerified ? ownedWorkspaceKeys : undefined,
        allowLegacyMigration: Boolean(requestedWorkspaceId && workspaceListVerified),
      })
    : "";
  const pendingLegacyOwnership = listPendingLegacyOwnership(
    path.join(getBitterDataDir(), "memory")
  );
  const { files: instructionFiles } = loadProjectInstructions(cwd);
  const projectDocs = discoverWorkspaceContextDocs(cwd).map((d) => ({
    kind: d.kind,
    label: d.label,
    charCount: d.charCount,
    headings: d.sections.map((s) => s.heading),
  }));
  const habits = listGlobalHabits();
  const habitsMarkdown = readGlobalHabitsMarkdown();
  const sessionDoc = conversationId ? readSessionStateDoc(conversationId) : "";
  const episodicStats = getMemoryAndSkillStats();
  const workspacePage = workspaceScope
    ? listScopedEpisodicMemoriesPage(workspaceScope, { limit: 100, offset: 0 })
    : { items: [], totalCount: 0, hasMore: false, nextOffset: null, nextCursor: null };
  const globalPage = listScopedEpisodicMemoriesPage("global", { limit: 100, offset: 0 });
  const reviewableLegacyGlobalMemories = listReviewableLegacyGlobalMemories();

  return NextResponse.json({
    preferences,
    globalMemory,
    workspaceMemory,
    workspaceScope,
    workspaceName,
    instructionFiles,
    projectDocs,
    habits,
    habitsMarkdown,
    sessionDoc,
    episodicStats,
    episodicMemories: workspacePage.items,
    episodicTotalCount: workspacePage.totalCount,
    episodicHasMore: workspacePage.hasMore,
    episodicNextOffset: workspacePage.nextOffset,
    episodicNextCursor: workspacePage.nextCursor,
    globalEpisodicMemories: globalPage.items,
    globalEpisodicTotalCount: globalPage.totalCount,
    globalEpisodicHasMore: globalPage.hasMore,
    globalEpisodicNextOffset: globalPage.nextOffset,
    globalEpisodicNextCursor: globalPage.nextCursor,
    reviewableLegacyGlobalMemories,
    pendingLegacyOwnership,
    deletionNotice: MEMORY_DELETION_SCOPE_NOTICE,
  });
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop mode required" }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (parsed.data.action === "update_preferences") {
    const preferences = writeAgentPreferences({
      ...(typeof parsed.data.autoMemoryEnabled === "boolean"
        ? { autoMemoryEnabled: parsed.data.autoMemoryEnabled }
        : {}),
      ...(typeof parsed.data.autoSubagentsEnabled === "boolean"
        ? { autoSubagentsEnabled: parsed.data.autoSubagentsEnabled }
        : {}),
      ...(parsed.data.defaultEffort ? { defaultEffort: parsed.data.defaultEffort } : {}),
      ...(parsed.data.outputStyle ? { outputStyle: parsed.data.outputStyle } : {}),
      ...(typeof parsed.data.customStylePrompt === "string"
        ? { customStylePrompt: parsed.data.customStylePrompt }
        : {}),
      ...(parsed.data.personalization
        ? {
            personalization: {
              ...readAgentPreferences().personalization,
              ...parsed.data.personalization,
            },
          }
        : {}),
      ...(parsed.data.subagentRouting
        ? {
            subagentRouting: {
              ...(readAgentPreferences().subagentRouting ?? {
                mode: "inherit_parent" as const,
                allowCrossProviderFallback: false,
                roleModels: {},
              }),
              ...parsed.data.subagentRouting,
              roleModels: {
                ...(readAgentPreferences().subagentRouting?.roleModels ?? {}),
                ...(parsed.data.subagentRouting.roleModels ?? {}),
              },
            },
          }
        : {}),
    });
    return NextResponse.json({ preferences });
  }

  if (parsed.data.action === "write_habits") {
    const res = writeGlobalHabitsMarkdown(parsed.data.content);
    if (!res.ok) {
      return NextResponse.json({ error: res.error || "Invalid habits content" }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      habits: listGlobalHabits(),
      habitsMarkdown: readGlobalHabitsMarkdown(),
    });
  }

  if (parsed.data.action === "upsert_habit") {
    const res = upsertGlobalHabit({
      id: parsed.data.id,
      scope: parsed.data.scope,
      trigger: parsed.data.trigger,
      action: parsed.data.actionText,
      safety: parsed.data.safety,
      status: parsed.data.status,
    });
    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      habit: res.habit,
      habits: listGlobalHabits(),
      habitsMarkdown: readGlobalHabitsMarkdown(),
    });
  }

  if (parsed.data.action === "confirm_habit") {
    const ok = confirmGlobalHabit(parsed.data.id);
    return NextResponse.json({
      ok,
      habits: listGlobalHabits(),
      habitsMarkdown: readGlobalHabitsMarkdown(),
    });
  }

  if (parsed.data.action === "delete_habit") {
    const ok = deleteGlobalHabit(parsed.data.id);
    return NextResponse.json({
      ok,
      habits: listGlobalHabits(),
      habitsMarkdown: readGlobalHabitsMarkdown(),
    });
  }

  if (parsed.data.action === "resolve_legacy_owner") {
    const chosenId = parsed.data.workspaceId;
    const owned = await resolveOwnedMemoryScope(auth, "workspace", chosenId);
    if (!owned.ok) {
      return NextResponse.json({ error: owned.error }, { status: owned.status });
    }
    let knownKeys: string[] = [chosenId];
    try {
      const listRes = await auth.db
        .from("workspaces")
        .select("id")
        .eq("user_id", auth.userId);
      if (!listRes?.error && Array.isArray(listRes?.data)) {
        knownKeys = listRes.data
          .map((row: { id?: unknown }) => (typeof row?.id === "string" ? row.id : ""))
          .filter(Boolean);
      }
    } catch {
      // Explicit owner selection already verified by resolveOwnedMemoryScope.
    }
    const kind = parsed.data.kind ?? "both";
    const memRoot = path.join(getBitterDataDir(), "memory");
    const markdown =
      kind === "markdown" || kind === "both"
        ? migrateLegacyWorkspaceMemory({
            workspacesDir: path.join(memRoot, "workspaces"),
            backupsDir: path.join(memRoot, "backups"),
            memoryRootDir: memRoot,
            workspaceKey: chosenId,
            knownWorkspaceKeys: knownKeys,
            chosenOwnerKey: chosenId,
          })
        : null;
    const sqlite =
      kind === "sqlite" || kind === "both"
        ? migrateLegacySqliteWorkspaceScope({
            workspaceKey: chosenId,
            knownWorkspaceKeys: knownKeys,
            chosenOwnerKey: chosenId,
          })
        : null;
    return NextResponse.json({
      ok: true,
      workspaceId: chosenId,
      markdown,
      sqlite,
      pendingLegacyOwnership: listPendingLegacyOwnership(memRoot),
    });
  }

  if (parsed.data.action === "pending_lessons_list") {
    return NextResponse.json({
      ok: true,
      lessons: listPendingLessons({
        status: parsed.data.status,
        workspaceScope: parsed.data.workspaceScope,
      }),
    });
  }
  if (parsed.data.action === "pending_lesson_approve") {
    const res = approvePendingLesson({ id: parsed.data.id });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.reason }, { status: 400 });
    return NextResponse.json({ ok: true, lesson: res.record, memoryId: res.memoryId });
  }
  if (parsed.data.action === "pending_lesson_reject") {
    const res = rejectPendingLesson({ id: parsed.data.id, reason: parsed.data.reason });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.reason }, { status: 400 });
    return NextResponse.json({ ok: true, lesson: res.record });
  }

  if (
    parsed.data.action === "episodic_list" ||
    parsed.data.action === "episodic_add" ||
    parsed.data.action === "episodic_correct" ||
    parsed.data.action === "episodic_delete" ||
    parsed.data.action === "episodic_export" ||
    parsed.data.action === "episodic_wipe_workspace"
  ) {
    return handleEpisodicControlPost(auth, parsed.data);
  }

  const writeRes = writeMemoryContentChecked(
    parsed.data.scope,
    parsed.data.content,
    parsed.data.workspaceKey
  );
  if (!writeRes.ok) {
    return NextResponse.json(
      { ok: false, error: writeRes.reason || "Memory write rejected", redacted: writeRes.redacted },
      { status: 400 }
    );
  }
  return NextResponse.json({
    ok: true,
    scope: parsed.data.scope,
    content: writeRes.content,
  });
}
