import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  loadProjectInstructions,
  readAgentPreferences,
  readMemoryContent,
  writeAgentPreferences,
  writeMemoryContent,
} from "@/lib/agent-context";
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
  const workspaceKey = searchParams.get("workspaceId") || cwd || "default";

  const preferences = readAgentPreferences();
  const globalMemory = readMemoryContent("global");
  const workspaceMemory = readMemoryContent("workspace", workspaceKey);
  const { files: instructionFiles } = loadProjectInstructions(cwd);
  const episodicStats = getMemoryAndSkillStats();

  return NextResponse.json({
    preferences,
    globalMemory,
    workspaceMemory,
    instructionFiles,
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

  const updated = writeMemoryContent(
    parsed.data.scope,
    parsed.data.content,
    parsed.data.workspaceKey
  );
  return NextResponse.json({
    ok: true,
    scope: parsed.data.scope,
    content: updated,
  });
}
