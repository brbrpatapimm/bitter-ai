"use client";

export interface WorkspaceLocalMeta {
  localPath?: string | null;
  pinned?: boolean;
  pinnedAt?: number;
}

const STORAGE_KEY = "bitter_ai_workspace_meta_v1";

export function loadAllWorkspaceMeta(): Record<string, WorkspaceLocalMeta> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveAllWorkspaceMeta(map: Record<string, WorkspaceLocalMeta>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function updateWorkspaceMeta(
  workspaceId: string,
  patch: Partial<WorkspaceLocalMeta>
): Record<string, WorkspaceLocalMeta> {
  const current = loadAllWorkspaceMeta();
  const prev = current[workspaceId] ?? {};
  const nextEntry: WorkspaceLocalMeta = { ...prev, ...patch };
  if (patch.pinned === true && !prev.pinned) {
    nextEntry.pinnedAt = Date.now();
  } else if (patch.pinned === false) {
    delete nextEntry.pinnedAt;
  }
  const updated = { ...current, [workspaceId]: nextEntry };
  saveAllWorkspaceMeta(updated);
  return updated;
}

export function removeWorkspaceMeta(workspaceId: string): Record<string, WorkspaceLocalMeta> {
  const current = loadAllWorkspaceMeta();
  if (!(workspaceId in current)) return current;
  const copy = { ...current };
  delete copy[workspaceId];
  saveAllWorkspaceMeta(copy);
  return copy;
}
