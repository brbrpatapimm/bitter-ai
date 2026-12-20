import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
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
import { getMemoryAndSkillStats } from "@/lib/memory-index";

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

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_preferences"),
    autoMemoryEnabled: z.boolean().optional(),
    autoSubagentsEnabled: z.boolean().optional(),
    defaultEffort: z.enum(["low", "medium", "high", "max"]).optional(),
    outputStyle: z.enum(["concise", "detailed", "explanatory", "custom"]).optional(),
    customStylePrompt: z.string().max(4000).optional(),
    personalization: personalizationPatchSchema.optional(),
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
  const workspaceKey = searchParams.get("workspaceId") || cwd || "default";

  const preferences = readAgentPreferences();
  const globalMemory = readMemoryContent("global");
  const workspaceMemory = readMemoryContent("workspace", workspaceKey);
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

  return NextResponse.json({
    preferences,
    globalMemory,
    workspaceMemory,
    instructionFiles,
    projectDocs,
    habits,
    habitsMarkdown,
    sessionDoc,
    episodicStats,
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
