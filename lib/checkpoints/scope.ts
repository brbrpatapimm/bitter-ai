import "server-only";

import crypto from "node:crypto";
import {
  MISSING_FILE_SENTINEL,
  pathKey,
  type DiskFileState,
  type RollbackPreviewScope,
  type WorkspaceCheckpoint,
} from "./types";

export function diskHashToken(disk: DiskFileState): string {
  return disk.existed ? (disk.hash ?? "UNREADABLE") : MISSING_FILE_SENTINEL;
}

export function matchesState(
  existed: boolean,
  hash: string | null | undefined,
  targetExisted: boolean,
  targetHash: string | null | undefined
): boolean {
  return targetExisted ? existed && hash === targetHash : !existed;
}

export function checkpointFingerprint(cp: WorkspaceCheckpoint): string {
  const sig = cp.files
    .map((f) => `${pathKey(f.targetPath)}|${f.operationStatus ?? "v1"}|${f.existedBefore}|${f.beforeHash ?? ""}|${f.afterExisted ?? ""}|${f.afterHash ?? ""}|${f.lastCapturedAt ?? f.capturedAt ?? ""}`)
    .sort()
    .join("\n");
  return crypto.createHash("sha256").update(`${cp.id}:${cp.version ?? 1}:${cp.files.length}\n${sig}`).digest("hex").slice(0, 16);
}

export function buildPreviewScope(
  conversationId: string,
  removedMessageIds: ReadonlySet<string>,
  selected: WorkspaceCheckpoint[],
  actionKeys: string[]
): RollbackPreviewScope {
  const checkpointVersions: Record<string, string> = {};
  for (const cp of selected) checkpointVersions[cp.id] = checkpointFingerprint(cp);
  return {
    conversationId,
    removedMessageIds: Array.from(removedMessageIds).sort(),
    checkpointVersions,
    filePaths: [...actionKeys].sort(),
  };
}

function sameSorted(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

function checkpointVersionsMatch(
  current: Record<string, string>,
  previous: Record<string, string>
): boolean {
  const curIds = Object.keys(current).sort();
  const prevIds = Object.keys(previous).sort();
  if (!sameSorted(curIds, prevIds)) return false;
  return curIds.every((id) => current[id] === previous[id]);
}

export function checkPreviewScopeMismatch(params: {
  currentScope: RollbackPreviewScope;
  plannedKeys: string[];
  previewHashes?: Record<string, string>;
  previewScope?: RollbackPreviewScope;
}): { mismatch: boolean; unpreviewedKeys: string[]; reason?: string } {
  const { currentScope, previewHashes, previewScope } = params;
  if (!previewHashes && !previewScope) return { mismatch: false, unpreviewedKeys: [] };

  const plannedKeys = [...params.plannedKeys].sort();
  if (previewScope) {
    const prevRemoved = [...previewScope.removedMessageIds].sort();
    if (previewScope.conversationId !== currentScope.conversationId || !sameSorted(currentScope.removedMessageIds, prevRemoved)) {
      return { mismatch: true, unpreviewedKeys: plannedKeys, reason: "message_scope_changed_since_preview" };
    }
    if (!checkpointVersionsMatch(currentScope.checkpointVersions, previewScope.checkpointVersions)) {
      const prevFiles = new Set(previewScope.filePaths);
      const added = plannedKeys.filter((k) => !prevFiles.has(k));
      return { mismatch: true, unpreviewedKeys: added.length > 0 ? added : plannedKeys, reason: "checkpoint_scope_changed_since_preview" };
    }
  }
  if (previewHashes) {
    const prevKeys = Object.keys(previewHashes).sort();
    const prevSet = new Set(prevKeys);
    const added = plannedKeys.filter((k) => !prevSet.has(k));
    if (added.length > 0) {
      return { mismatch: true, unpreviewedKeys: added, reason: "unpreviewed_file_scope_changed" };
    }
    const plannedSet = new Set(plannedKeys);
    if (prevKeys.some((k) => !plannedSet.has(k))) {
      return { mismatch: true, unpreviewedKeys: plannedKeys, reason: "preview_file_set_changed" };
    }
  }
  return { mismatch: false, unpreviewedKeys: [] };
}
