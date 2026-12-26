import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth";
import { isLocalDesktopRuntime } from "@/lib/local-fs";
import {
  createStarterBitterMd,
  CUSTOM_SESSION_DOC_PREFIX,
  deleteCustomSessionDoc,
  listManagedDocs,
  MAX_MANAGED_DOC_CHARS,
  saveManagedDoc,
  toggleSessionTaskItem,
} from "@/lib/session-docs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    docId: z.string().trim().min(1).max(80),
    content: z.string().max(MAX_MANAGED_DOC_CHARS),
    conversationId: z.string().trim().max(128).optional(),
    cwd: z.string().trim().max(512).optional(),
  }),
  z.object({
    action: z.literal("delete_session_doc"),
    docId: z.string().trim().min(1).max(80),
    conversationId: z.string().trim().min(1).max(128),
    cwd: z.string().trim().max(512).optional(),
  }),
  z.object({
    action: z.literal("toggle_task"),
    conversationId: z.string().trim().min(1).max(128),
    taskIndex: z.number().int().min(0).max(200),
    cwd: z.string().trim().max(512).optional(),
  }),
  z.object({
    action: z.literal("create_project_bitter_md"),
    conversationId: z.string().trim().max(128).optional(),
    cwd: z.string().trim().min(1).max(512),
  }),
]);

export async function GET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const conversationId = searchParams.get("conversationId")?.trim() || undefined;
  const rawCwd = searchParams.get("cwd")?.trim() || undefined;
  const cwd = isLocalDesktopRuntime() ? rawCwd : undefined;

  const snapshot = listManagedDocs({ conversationId, cwd });
  return NextResponse.json(snapshot);
}

export async function POST(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid docs action payload." }, { status: 400 });
  }

  const data = parsed.data;
  const safeCwd = isLocalDesktopRuntime() ? data.cwd : undefined;

  if (data.action === "toggle_task") {
    const res = toggleSessionTaskItem(data.conversationId, data.taskIndex);
    if (!res.ok) {
      return NextResponse.json({ error: res.error || "Failed to toggle task." }, { status: 400 });
    }
    const snapshot = listManagedDocs({ conversationId: data.conversationId, cwd: safeCwd });
    return NextResponse.json({ ...snapshot, updatedContent: res.content });
  }

  if (data.action === "create_project_bitter_md") {
    if (!safeCwd) {
      return NextResponse.json({ error: "Local workspace access required." }, { status: 403 });
    }
    const created = createStarterBitterMd(safeCwd);
    if (!created.ok) {
      return NextResponse.json({ error: created.error || "Failed to create BITTER.md." }, { status: 400 });
    }
    const snapshot = listManagedDocs({ conversationId: data.conversationId, cwd: safeCwd });
    return NextResponse.json({ ...snapshot, createdDocId: created.docId });
  }

  if (data.action === "delete_session_doc") {
    if (!data.docId.startsWith(CUSTOM_SESSION_DOC_PREFIX)) {
      return NextResponse.json({ error: "Only custom session docs can be deleted." }, { status: 400 });
    }
    const deleted = deleteCustomSessionDoc(
      data.conversationId,
      data.docId.slice(CUSTOM_SESSION_DOC_PREFIX.length)
    );
    if (!deleted.ok) {
      return NextResponse.json({ error: deleted.error || "Failed to delete document." }, { status: 400 });
    }
    const snapshot = listManagedDocs({ conversationId: data.conversationId, cwd: safeCwd });
    return NextResponse.json(snapshot);
  }

  // action === "save"
  if (data.docId.startsWith("project:") && !safeCwd) {
    return NextResponse.json({ error: "Local workspace access required." }, { status: 403 });
  }
  if (data.docId.startsWith("global:") && !isLocalDesktopRuntime()) {
    return NextResponse.json({ error: "Local desktop runtime required." }, { status: 403 });
  }

  const saved = saveManagedDoc({
    docId: data.docId,
    content: data.content,
    conversationId: data.conversationId,
    cwd: safeCwd,
  });
  if (!saved.ok) {
    return NextResponse.json({ error: saved.error || "Failed to save document." }, { status: 400 });
  }

  const snapshot = listManagedDocs({ conversationId: data.conversationId, cwd: safeCwd });
  return NextResponse.json({ ...snapshot, updatedContent: saved.content });
}
