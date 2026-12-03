import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface WorkspaceFileRecord {
  id: string;
  workspace_id: string;
  path: string;
  content: string;
  storage_path: string | null;
  updated_at: string;
}

export function normalizeWorkspacePath(rawPath: string): string {
  const cleaned = rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");

  if (!cleaned || cleaned.includes("..")) {
    throw new Error("Invalid file path");
  }
  return cleaned;
}

export async function persistWorkspaceFile(
  db: SupabaseClient,
  userId: string,
  workspaceId: string,
  rawPath: string,
  content: string
): Promise<WorkspaceFileRecord> {
  const path = normalizeWorkspacePath(rawPath);
  const storagePath = `${userId}/${workspaceId}/${path}`;

  // Dual-write to Supabase Storage (best-effort) + Postgres files table
  await db.storage
    .from("workspace-files")
    .upload(storagePath, new Blob([content], { type: "text/plain;charset=utf-8" }), {
      upsert: true,
      contentType: "text/plain;charset=utf-8",
    })
    .catch(() => null);

  const { data, error } = await db
    .from("files")
    .upsert(
      {
        workspace_id: workspaceId,
        path,
        content,
        storage_path: storagePath,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "workspace_id,path" }
    )
    .select("id, workspace_id, path, content, storage_path, updated_at")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "Failed to save file");
  }

  return data as WorkspaceFileRecord;
}

export async function removeWorkspaceFile(
  db: SupabaseClient,
  userId: string,
  workspaceId: string,
  rawPath: string
): Promise<void> {
  const path = normalizeWorkspacePath(rawPath);
  const storagePath = `${userId}/${workspaceId}/${path}`;

  await db.storage.from("workspace-files").remove([storagePath]).catch(() => null);

  const { error } = await db
    .from("files")
    .delete()
    .eq("workspace_id", workspaceId)
    .eq("path", path);

  if (error) {
    throw new Error(error.message);
  }
}
