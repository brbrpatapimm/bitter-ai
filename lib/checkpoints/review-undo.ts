import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { writeFileAtomicSync } from "@/lib/local-fs/atomic-write";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import { maskBoardSensitiveText } from "@/lib/workflow/board-projection";

export type GroupFileChangeKind = "created" | "modified" | "renamed" | "deleted" | "binary";

export interface RefactorGroupFileSpec {
  relativePath: string; changeKind: GroupFileChangeKind;
  beforeContent: string | null; afterContent: string | null; author: string;
}

export interface ThreeStateComparison {
  relativePath: string; changeKind: GroupFileChangeKind; author: string;
  status: "ready_restore" | "ready_delete" | "conflict_manual_edit" | "already_restored" | "binary_review";
  staged: boolean; beforeHash: string | null; afterHash: string | null; currentHash: string | null;
  beforePreview: string | null; agentPreview: string | null; currentPreview: string | null; reason: string;
}

export interface RefactorGroupPreview {
  groupId: string; taskId: string; workspaceKey: string; protectingTests: string[];
  previewFingerprint: string; hasConflict: boolean; entries: ThreeStateComparison[]; stagedPaths: string[];
  groupVersion: number; latestReceipt: ReviewUndoReceipt | null;
}

export type RefactorGroupCategory = "restorable" | "conflict" | "restored";

export interface RefactorGroupListItem {
  groupId: string;
  taskId: string;
  workspaceKey: string;
  category: RefactorGroupCategory;
  fileCount: number;
  protectingTests: string[];
  hasConflict: boolean;
  previewFingerprint: string;
  groupVersion: number;
  createdAt: number;
  latestReceipt: ReviewUndoReceipt | null;
}

export interface RefactorGroupListing {
  workspaceKey: string;
  groups: RefactorGroupListItem[];
  restorable: RefactorGroupListItem[];
  conflict: RefactorGroupListItem[];
  restored: RefactorGroupListItem[];
  recommendedGroupId: string | null;
}

export interface ReviewUndoReceipt {
  receiptId: string; receiptKey: string; groupId: string; status: "restored" | "conflict";
  idempotent: boolean; restoredPaths: string[]; deletedPaths: string[]; conflictPaths: string[];
  evidenceInvalidated: boolean; previewFingerprint: string; recordedAt: number;
}

function sha256OrNull(raw: string | null): string | null {
  if (raw === null) return null;
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function readDiskUtf8(workspaceRoot: string, relPath: string): string | null {
  const full = path.resolve(workspaceRoot, relPath);
  if (!full.startsWith(path.resolve(workspaceRoot) + path.sep)) return null;
  if (!fs.existsSync(full)) return null;
  return fs.readFileSync(full, "utf8");
}

function readGitStagedPaths(workspaceRoot: string): Set<string> {
  try {
    const out = execFileSync("git", ["diff", "--cached", "--name-only"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return new Set(
      out
        .split(/\r?\n/)
        .map((s) => s.trim().replace(/\\/g, "/"))
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

function ensureSchema(baseDataDir?: string) {
  const db = openWorkforceDb(baseDataDir);
  db.exec(`
    CREATE TABLE IF NOT EXISTS refactor_undo_groups (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      group_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      files_json TEXT NOT NULL,
      protecting_tests_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, group_id)
    );
    CREATE TABLE IF NOT EXISTS refactor_undo_receipts (
      owner_id TEXT NOT NULL,
      workspace_key TEXT NOT NULL,
      receipt_key TEXT NOT NULL,
      receipt_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      status TEXT NOT NULL,
      restored_paths_json TEXT NOT NULL,
      deleted_paths_json TEXT NOT NULL,
      conflict_paths_json TEXT NOT NULL,
      preview_fingerprint TEXT NOT NULL,
      recorded_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, workspace_key, receipt_key)
    );
  `);
  return db;
}

export function recordRefactorGroupCheckpoint(params: {
  ownerId: string;
  workspaceRoot: string;
  groupId: string;
  taskId: string;
  files: RefactorGroupFileSpec[];
  protectingTests: string[];
  nowMs?: number;
  baseDataDir?: string;
}): { ok: true; groupId: string } {
  const db = ensureSchema(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const now = params.nowMs ?? Date.now();
  db.prepare(
    `INSERT OR REPLACE INTO refactor_undo_groups
      (owner_id, workspace_key, group_id, task_id, files_json, protecting_tests_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.ownerId.trim(),
    workspaceKey,
    params.groupId.trim(),
    params.taskId.trim(),
    JSON.stringify(params.files),
    JSON.stringify(params.protectingTests),
    now
  );
  return { ok: true, groupId: params.groupId.trim() };
}

function buildPreviewEntries(
  workspaceRoot: string,
  files: RefactorGroupFileSpec[]
): { entries: ThreeStateComparison[]; stagedPaths: string[]; fingerprint: string; hasConflict: boolean } {
  const stagedSet = readGitStagedPaths(workspaceRoot);
  const entries: ThreeStateComparison[] = [];
  const fpParts: string[] = [];
  let hasConflict = false;

  for (const f of files) {
    const rel = f.relativePath.replace(/\\/g, "/");
    const currentContent = readDiskUtf8(workspaceRoot, rel);
    const beforeHash = sha256OrNull(f.beforeContent);
    const afterHash = sha256OrNull(f.afterContent);
    const currentHash = sha256OrNull(currentContent);
    const staged = stagedSet.has(rel);

    let status: ThreeStateComparison["status"] = "ready_restore";
    let reason = "Matches agent output; safe to restore before-agent state.";
    if (f.changeKind === "binary") {
      status = "binary_review";
      reason = "Binary file requires explicit review before restore.";
    } else if (currentHash === beforeHash) {
      status = "already_restored";
      reason = "Already matches before-agent state.";
    } else if (currentHash !== afterHash) {
      status = "conflict_manual_edit";
      reason =
        f.changeKind === "created"
          ? "Newly created file was modified after agent turn; refusing delete."
          : "Manual edit detected after agent turn; refusing overwrite.";
      hasConflict = true;
    } else if (f.changeKind === "created") {
      status = "ready_delete";
      reason = "Unmodified agent-created file will be removed on Undo.";
    }

    fpParts.push(`${rel}|${beforeHash ?? "null"}|${afterHash ?? "null"}|${currentHash ?? "null"}`);
    entries.push({
      relativePath: rel,
      changeKind: f.changeKind,
      author: f.author,
      status,
      staged,
      beforeHash,
      afterHash,
      currentHash,
      beforePreview: f.beforeContent === null ? null : maskBoardSensitiveText(f.beforeContent).slice(0, 400),
      agentPreview: f.afterContent === null ? null : maskBoardSensitiveText(f.afterContent).slice(0, 400),
      currentPreview: currentContent === null ? null : maskBoardSensitiveText(currentContent).slice(0, 400),
      reason,
    });
  }

  const fingerprint = crypto.createHash("sha256").update(fpParts.sort().join("\n"), "utf8").digest("hex").slice(0, 24);
  return {
    entries,
    stagedPaths: Array.from(stagedSet).sort(),
    fingerprint,
    hasConflict,
  };
}

function mapReceiptRow(row: Record<string, unknown>, idempotent: boolean): ReviewUndoReceipt {
  return {
    receiptId: String(row.receipt_id),
    receiptKey: String(row.receipt_key),
    groupId: String(row.group_id),
    status: String(row.status) as ReviewUndoReceipt["status"],
    idempotent,
    restoredPaths: JSON.parse(String(row.restored_paths_json ?? "[]")) as string[],
    deletedPaths: JSON.parse(String(row.deleted_paths_json ?? "[]")) as string[],
    conflictPaths: JSON.parse(String(row.conflict_paths_json ?? "[]")) as string[],
    evidenceInvalidated: true,
    previewFingerprint: String(row.preview_fingerprint),
    recordedAt: Number(row.recorded_at ?? 0),
  };
}

function findLatestReceiptForGroup(
  db: ReturnType<typeof openWorkforceDb>,
  ownerId: string,
  workspaceKey: string,
  groupId: string
): ReviewUndoReceipt | null {
  const row = db
    .prepare(
      `SELECT * FROM refactor_undo_receipts
       WHERE owner_id = ? AND workspace_key = ? AND group_id = ?
       ORDER BY recorded_at DESC LIMIT 1`
    )
    .get(ownerId, workspaceKey, groupId) as Record<string, unknown> | undefined;
  return row ? mapReceiptRow(row, false) : null;
}

export function listRefactorGroupsForWorkspace(params: {
  ownerId: string;
  workspaceRoot: string;
  taskId?: string | null;
  limit?: number;
  baseDataDir?: string;
}): RefactorGroupListing {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const limit = Math.max(1, Math.min(50, Math.floor(params.limit ?? 20)));
  const rows = db
    .prepare(
      `SELECT * FROM refactor_undo_groups
       WHERE owner_id = ? AND workspace_key = ?
       ORDER BY created_at DESC LIMIT ?`
    )
    .all(ownerId, workspaceKey, limit) as Array<Record<string, unknown>>;

  const groups: RefactorGroupListItem[] = [];
  for (const row of rows) {
    const groupId = String(row.group_id ?? "");
    const taskId = String(row.task_id ?? "");
    const createdAt = Number(row.created_at ?? 0);
    const files = JSON.parse(String(row.files_json ?? "[]")) as RefactorGroupFileSpec[];
    const protectingTests = JSON.parse(String(row.protecting_tests_json ?? "[]")) as string[];
    const computed = buildPreviewEntries(params.workspaceRoot, files);
    const latestReceipt = findLatestReceiptForGroup(db, ownerId, workspaceKey, groupId);
    const allAlreadyRestored =
      computed.entries.length > 0 && computed.entries.every((e) => e.status === "already_restored");
    const category: RefactorGroupCategory =
      latestReceipt?.status === "restored" || allAlreadyRestored
        ? "restored"
        : computed.hasConflict
          ? "conflict"
          : "restorable";

    groups.push({
      groupId,
      taskId,
      workspaceKey,
      category,
      fileCount: files.length,
      protectingTests,
      hasConflict: computed.hasConflict,
      previewFingerprint: computed.fingerprint,
      groupVersion: createdAt,
      createdAt,
      latestReceipt,
    });
  }

  const restorable = groups.filter((g) => g.category === "restorable");
  const conflict = groups.filter((g) => g.category === "conflict");
  const restored = groups.filter((g) => g.category === "restored");

  // Never auto-select a group belonging to a different conversation/task when taskId is supplied
  const requestedTaskId = params.taskId?.trim() || "";
  let recommendedGroupId: string | null = null;
  if (requestedTaskId) {
    const sameTask = groups.find((g) => g.taskId === requestedTaskId && g.category !== "restored")
      ?? groups.find((g) => g.taskId === requestedTaskId);
    recommendedGroupId = sameTask ? sameTask.groupId : null;
  } else {
    recommendedGroupId = restorable[0]?.groupId ?? conflict[0]?.groupId ?? restored[0]?.groupId ?? null;
  }

  return { workspaceKey, groups, restorable, conflict, restored, recommendedGroupId };
}

export function previewRefactorGroupUndo(params: {
  ownerId: string;
  workspaceRoot: string;
  groupId: string;
  baseDataDir?: string;
}): RefactorGroupPreview | null {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const row = db
    .prepare("SELECT * FROM refactor_undo_groups WHERE owner_id = ? AND workspace_key = ? AND group_id = ?")
    .get(ownerId, workspaceKey, params.groupId.trim()) as Record<string, unknown> | undefined;
  if (!row) return null;
  const files = JSON.parse(String(row.files_json ?? "[]")) as RefactorGroupFileSpec[];
  const protectingTests = JSON.parse(String(row.protecting_tests_json ?? "[]")) as string[];
  const computed = buildPreviewEntries(params.workspaceRoot, files);
  const latestReceipt = findLatestReceiptForGroup(db, ownerId, workspaceKey, String(row.group_id));
  return {
    groupId: String(row.group_id),
    taskId: String(row.task_id),
    workspaceKey,
    protectingTests,
    previewFingerprint: computed.fingerprint,
    hasConflict: computed.hasConflict,
    entries: computed.entries,
    stagedPaths: computed.stagedPaths,
    groupVersion: Number(row.created_at ?? 0),
    latestReceipt,
  };
}

export function applyRefactorGroupUndo(params: {
  ownerId: string;
  workspaceRoot: string;
  groupId: string;
  previewFingerprint: string;
  receiptKey: string;
  expectedGroupVersion?: number;
  nowMs?: number;
  baseDataDir?: string;
}):
  | { ok: true; receipt: ReviewUndoReceipt }
  | { ok: false; status: number; reason: string; preview?: RefactorGroupPreview } {
  const db = ensureSchema(params.baseDataDir);
  const ownerId = params.ownerId.trim();
  const workspaceKey = computeCanonicalWorkspaceKey(path.resolve(params.workspaceRoot));
  const groupId = params.groupId.trim();
  const receiptKey = params.receiptKey.trim();
  const now = params.nowMs ?? Date.now();

  // Idempotent retry check (FK54C / N73C): return exact committed receipt without re-touching disk!
  const existingReceipt = db
    .prepare("SELECT * FROM refactor_undo_receipts WHERE owner_id = ? AND workspace_key = ? AND receipt_key = ?")
    .get(ownerId, workspaceKey, receiptKey) as Record<string, unknown> | undefined;
  if (existingReceipt) {
    return { ok: true, receipt: mapReceiptRow(existingReceipt, true) };
  }

  // Also deduplicate reload-retry after disconnect for the same (groupId, previewFingerprint)
  const existingGroupReceipt = db
    .prepare(
      `SELECT * FROM refactor_undo_receipts
       WHERE owner_id = ? AND workspace_key = ? AND group_id = ? AND status = 'restored' AND preview_fingerprint = ?
       ORDER BY recorded_at DESC LIMIT 1`
    )
    .get(ownerId, workspaceKey, groupId, params.previewFingerprint) as Record<string, unknown> | undefined;
  if (existingGroupReceipt) {
    return { ok: true, receipt: mapReceiptRow(existingGroupReceipt, true) };
  }

  const groupRow = db
    .prepare("SELECT * FROM refactor_undo_groups WHERE owner_id = ? AND workspace_key = ? AND group_id = ?")
    .get(ownerId, workspaceKey, groupId) as Record<string, unknown> | undefined;
  if (!groupRow) return { ok: false, status: 404, reason: "Refactor group not found." };

  const groupVersion = Number(groupRow.created_at ?? 0);
  const files = JSON.parse(String(groupRow.files_json ?? "[]")) as RefactorGroupFileSpec[];
  const protectingTests = JSON.parse(String(groupRow.protecting_tests_json ?? "[]")) as string[];
  const live = buildPreviewEntries(params.workspaceRoot, files);
  const latestReceipt = findLatestReceiptForGroup(db, ownerId, workspaceKey, groupId);
  const livePreview: RefactorGroupPreview = {
    groupId: String(groupRow.group_id),
    taskId: String(groupRow.task_id),
    workspaceKey,
    protectingTests,
    previewFingerprint: live.fingerprint,
    hasConflict: live.hasConflict,
    entries: live.entries,
    stagedPaths: live.stagedPaths,
    groupVersion,
    latestReceipt,
  };

  if (
    typeof params.expectedGroupVersion === "number" &&
    Number.isFinite(params.expectedGroupVersion) &&
    params.expectedGroupVersion !== groupVersion
  ) {
    return {
      ok: false,
      status: 409,
      reason: "Stale refactor group version: reload preview before confirming Undo.",
      preview: livePreview,
    };
  }

  if (latestReceipt?.status === "restored") {
    return { ok: true, receipt: { ...latestReceipt, idempotent: true } };
  }

  if (live.fingerprint !== params.previewFingerprint) {
    return {
      ok: false,
      status: 409,
      reason: "Stale Undo preview: target files changed after preview. Review the 3-state comparison before retrying.",
      preview: livePreview,
    };
  }
  if (live.hasConflict) {
    return {
      ok: false,
      status: 409,
      reason: "Manual edit conflict detected; refusing to overwrite or delete modified user files.",
      preview: livePreview,
    };
  }

  const restoredPaths: string[] = [];
  const deletedPaths: string[] = [];
  const resolvedRoot = path.resolve(params.workspaceRoot);

  for (const f of files) {
    const rel = f.relativePath.replace(/\\/g, "/");
    const target = path.resolve(resolvedRoot, rel);
    if (!target.startsWith(resolvedRoot + path.sep)) continue;
    if (f.changeKind === "created") {
      if (fs.existsSync(target)) {
        fs.unlinkSync(target);
        deletedPaths.push(rel);
      }
    } else if (f.beforeContent !== null) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeFileAtomicSync(target, f.beforeContent);
      restoredPaths.push(rel);
    }
  }

  const receiptId = `urcpt_${crypto.randomBytes(6).toString("hex")}`;
  db.prepare(
    `INSERT INTO refactor_undo_receipts
      (owner_id, workspace_key, receipt_key, receipt_id, group_id, status, restored_paths_json, deleted_paths_json, conflict_paths_json, preview_fingerprint, recorded_at)
     VALUES (?, ?, ?, ?, ?, 'restored', ?, ?, '[]', ?, ?)`
  ).run(
    ownerId,
    workspaceKey,
    params.receiptKey.trim(),
    receiptId,
    params.groupId.trim(),
    JSON.stringify(restoredPaths),
    JSON.stringify(deletedPaths),
    live.fingerprint,
    now
  );

  return {
    ok: true,
    receipt: {
      receiptId,
      receiptKey: params.receiptKey.trim(),
      groupId: params.groupId.trim(),
      status: "restored",
      idempotent: false,
      restoredPaths,
      deletedPaths,
      conflictPaths: [],
      evidenceInvalidated: true,
      previewFingerprint: live.fingerprint,
      recordedAt: now,
    },
  };
}
