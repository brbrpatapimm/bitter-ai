import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { editLocalFileSurgical } from "@/lib/code-intel";
import { resolveLocalPath } from "@/lib/local-fs";
import type { ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import {
  completeFileCheckpointSnapshot,
  ensureTurnCheckpoint,
  markFileCheckpointFailed,
  recordFileCheckpointSnapshot,
  rollbackToCheckpoint,
} from "@/lib/checkpoints";
import { computeCanonicalWorkspaceKey, openWorkforceDb } from "@/lib/workforce/agent-profiles";
import type { ActionProposalRecord, ActionReceiptRecord } from "@/lib/workforce/action-reviewer";

export type ActionEffectStatus =
  | "pending"
  | "applied"
  | "no_change"
  | "blocked"
  | "conflict"
  | "recovery";

export interface TypedActionEffectResult {
  applied: boolean;
  readOnly?: boolean;
  effectStatus: ActionEffectStatus;
  path: string | null;
  beforeHash: string | null;
  afterHash: string | null;
  checkpointId: string | null;
  operationId?: string | null;
  executedAt: number;
  bytes?: number;
  replacementsCount?: number;
}

export interface ActionPreviewResult {
  previewOnly: true;
  simulated: false;
  supported: boolean;
  wouldApply: boolean;
  effectStatus: ActionEffectStatus;
  path: string | null;
  beforeHash: string | null;
  expectedAfterHash: string | null;
  error?: string;
}

const SUPPORTED_TOOLS = new Set(["edit_file", "read_file"]);

export function isSupportedActionTool(tool: string): boolean {
  return SUPPORTED_TOOLS.has(tool.trim().toLowerCase());
}

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function computeFileByteHash(absPath: string): string | null {
  try {
    if (!fs.existsSync(absPath)) return null;
    const st = fs.statSync(absPath);
    if (!st.isFile()) return null;
    return sha256Buffer(fs.readFileSync(absPath));
  } catch {
    return null;
  }
}

function resolveActionTargetPath(
  workspaceRoot: string,
  proposal: ActionProposalRecord,
  liveArgs: Record<string, unknown>
): { ok: true; relPath: string; absPath: string } | { ok: false; error: string } {
  const rawArgPath =
    typeof liveArgs.path === "string" && liveArgs.path.trim()
      ? liveArgs.path.trim()
      : proposal.normalizedTarget ?? "";
  if (!rawArgPath) {
    return { ok: false, error: "Target file path is required." };
  }
  try {
    const absPath = resolveLocalPath(rawArgPath, workspaceRoot);
    const resolvedRoot = path.resolve(workspaceRoot);
    const rel = path.relative(resolvedRoot, absPath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      return { ok: false, error: "Target path escapes workspace root." };
    }
    return { ok: true, relPath: rel.replace(/\\/g, "/"), absPath };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Target path cannot be resolved safely.",
    };
  }
}

function parseEditArgs(liveArgs: Record<string, unknown>): {
  ok: true;
  target: string;
  replacement: string;
  replaceAll: boolean;
} | { ok: false; error: string } {
  const target =
    typeof liveArgs.target === "string"
      ? liveArgs.target
      : typeof liveArgs.old_string === "string"
        ? liveArgs.old_string
        : typeof liveArgs.oldString === "string"
          ? liveArgs.oldString
          : "";
  const replacement =
    typeof liveArgs.replacement === "string"
      ? liveArgs.replacement
      : typeof liveArgs.new_string === "string"
        ? liveArgs.new_string
        : typeof liveArgs.newString === "string"
          ? liveArgs.newString
          : null;
  if (!target) {
    return { ok: false, error: "edit_file requires a non-empty 'target' string." };
  }
  if (replacement === null) {
    return { ok: false, error: "edit_file requires a 'replacement' string." };
  }
  const replaceAll = Boolean(liveArgs.replace_all ?? liveArgs.replaceAll);
  return { ok: true, target, replacement, replaceAll };
}

function computeExpectedEditedContent(
  original: string,
  target: string,
  replacement: string,
  replaceAll: boolean
): { ok: true; nextContent: string; count: number } | { ok: false; error: string } {
  if (!original.includes(target)) {
    return { ok: false, error: "Target text not found in current file content." };
  }
  if (replaceAll) {
    const parts = original.split(target);
    return { ok: true, nextContent: parts.join(replacement), count: parts.length - 1 };
  }
  const idx = original.indexOf(target);
  const secondIdx = original.indexOf(target, idx + target.length);
  if (secondIdx !== -1) {
    return {
      ok: false,
      error: "Target text matches multiple locations; provide more context or set replaceAll.",
    };
  }
  const nextContent = original.slice(0, idx) + replacement + original.slice(idx + target.length);
  return { ok: true, nextContent, count: 1 };
}

/**
 * Pure read-only preview of a proposed action. Never mutates disk or consumes grants.
 */
export function previewActionEffect(params: {
  proposal: ActionProposalRecord;
  workspaceRoot: string;
  liveArgs: Record<string, unknown>;
}): ActionPreviewResult {
  const tool = params.proposal.tool.trim().toLowerCase();
  if (!isSupportedActionTool(tool)) {
    return {
      previewOnly: true,
      simulated: false,
      supported: false,
      wouldApply: false,
      effectStatus: "blocked",
      path: params.proposal.normalizedTarget,
      beforeHash: null,
      expectedAfterHash: null,
      error: `Tool "${params.proposal.tool}" has no registered typed action executor.`,
    };
  }

  const resolved = resolveActionTargetPath(params.workspaceRoot, params.proposal, params.liveArgs);
  if (!resolved.ok) {
    return {
      previewOnly: true,
      simulated: false,
      supported: true,
      wouldApply: false,
      effectStatus: "blocked",
      path: params.proposal.normalizedTarget,
      beforeHash: null,
      expectedAfterHash: null,
      error: resolved.error,
    };
  }

  const beforeHash = computeFileByteHash(resolved.absPath);
  if (beforeHash === null) {
    return {
      previewOnly: true,
      simulated: false,
      supported: true,
      wouldApply: false,
      effectStatus: "conflict",
      path: resolved.relPath,
      beforeHash: null,
      expectedAfterHash: null,
      error: `Target file does not exist: ${resolved.relPath}`,
    };
  }

  if (
    params.proposal.baseFileHash &&
    params.proposal.baseFileHash !== beforeHash
  ) {
    return {
      previewOnly: true,
      simulated: false,
      supported: true,
      wouldApply: false,
      effectStatus: "conflict",
      path: resolved.relPath,
      beforeHash,
      expectedAfterHash: null,
      error: "Target file changed on disk since proposal review; re-propose required.",
    };
  }

  if (tool === "read_file") {
    return {
      previewOnly: true,
      simulated: false,
      supported: true,
      wouldApply: false,
      effectStatus: "no_change",
      path: resolved.relPath,
      beforeHash,
      expectedAfterHash: beforeHash,
    };
  }

  const parsed = parseEditArgs(params.liveArgs);
  if (!parsed.ok) {
    return {
      previewOnly: true,
      simulated: false,
      supported: true,
      wouldApply: false,
      effectStatus: "blocked",
      path: resolved.relPath,
      beforeHash,
      expectedAfterHash: null,
      error: parsed.error,
    };
  }

  const currentContent = fs.readFileSync(resolved.absPath, "utf8");
  const computed = computeExpectedEditedContent(
    currentContent,
    parsed.target,
    parsed.replacement,
    parsed.replaceAll
  );
  if (!computed.ok) {
    return {
      previewOnly: true,
      simulated: false,
      supported: true,
      wouldApply: false,
      effectStatus: "conflict",
      path: resolved.relPath,
      beforeHash,
      expectedAfterHash: null,
      error: computed.error,
    };
  }

  const expectedAfterHash = sha256Buffer(Buffer.from(computed.nextContent, "utf8"));
  return {
    previewOnly: true,
    simulated: false,
    supported: true,
    wouldApply: expectedAfterHash !== beforeHash,
    effectStatus: expectedAfterHash !== beforeHash ? "applied" : "no_change",
    path: resolved.relPath,
    beforeHash,
    expectedAfterHash,
  };
}

/**
 * Validates adapter support, target boundaries, and current file hash BEFORE consuming
 * a single-use grant or writing to disk.
 */
export function validateActionBeforeConsume(params: {
  proposal: ActionProposalRecord;
  workspaceRoot: string;
  liveArgs: Record<string, unknown>;
}):
  | { ok: true; beforeHash: string | null; expectedAfterHash: string | null }
  | { ok: false; code: string; effectStatus: ActionEffectStatus; error: string } {
  const preview = previewActionEffect(params);
  if (!preview.supported) {
    return {
      ok: false,
      code: "unsupported_tool",
      effectStatus: "blocked",
      error: preview.error || `Tool "${params.proposal.tool}" is not supported by action executor.`,
    };
  }
  if (preview.error) {
    const code =
      preview.effectStatus === "conflict" ? "target_file_drifted" : "action_precondition_failed";
    return {
      ok: false,
      code,
      effectStatus: preview.effectStatus,
      error: preview.error,
    };
  }
  return {
    ok: true,
    beforeHash: preview.beforeHash,
    expectedAfterHash: preview.expectedAfterHash,
  };
}

/**
 * Executes a supported, validated, approved action through Bitter's official local editor
 * and checkpoint system, then re-reads actual disk bytes to produce verifiable evidence.
 */
export async function executeTypedActionAdapter(params: {
  proposal: ActionProposalRecord;
  ownerId: string;
  workspaceRoot: string;
  liveArgs: Record<string, unknown>;
  baseDataDir?: string;
}): Promise<TypedActionEffectResult> {
  const tool = params.proposal.tool.trim().toLowerCase();
  const resolved = resolveActionTargetPath(params.workspaceRoot, params.proposal, params.liveArgs);
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }

  const beforeHash = computeFileByteHash(resolved.absPath);
  if (beforeHash === null) {
    throw new Error(`Target file not found: ${resolved.relPath}`);
  }
  if (params.proposal.baseFileHash && params.proposal.baseFileHash !== beforeHash) {
    throw new Error("Target file modified externally after approval; refusing write.");
  }

  if (tool === "read_file") {
    const buf = fs.readFileSync(resolved.absPath);
    return {
      applied: false,
      readOnly: true,
      effectStatus: "applied",
      path: resolved.relPath,
      beforeHash,
      afterHash: beforeHash,
      checkpointId: null,
      bytes: buf.byteLength,
      executedAt: Date.now(),
    };
  }

  if (tool !== "edit_file") {
    throw new Error(`Unsupported action tool "${params.proposal.tool}".`);
  }

  const parsed = parseEditArgs(params.liveArgs);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }

  const checkpointId = `act_${params.proposal.proposalId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const checkpointOwner = {
    conversationId: `workforce-action:${params.proposal.proposalId}`,
    userMessageId: params.proposal.proposalId,
  };

  await ensureTurnCheckpoint({
    checkpointId,
    owner: checkpointOwner,
    cwd: params.workspaceRoot,
    label: `Action ${params.proposal.tool} on ${resolved.relPath}`,
    baseDataDir: params.baseDataDir,
  });

  const snapshot = await recordFileCheckpointSnapshot({
    checkpointId,
    owner: checkpointOwner,
    cwd: params.workspaceRoot,
    targetPath: resolved.absPath,
    operation: "edit",
    label: `Action snapshot before ${params.proposal.tool}`,
    baseDataDir: params.baseDataDir,
  });

  if (!snapshot.recorded && !(snapshot.reason === "already_snapshotted" && snapshot.backupValid !== false)) {
    throw new Error(
      `Checkpoint snapshot could not be recorded (${snapshot.reason ?? "unknown"}).`
    );
  }

  const expectedBase: ExpectedFileBase = {
    existed: true,
    hash: snapshot.validatedBaseHash ?? beforeHash,
  };

  const editRes = editLocalFileSurgical(
    resolved.relPath,
    parsed.target,
    parsed.replacement,
    params.workspaceRoot,
    { replaceAll: parsed.replaceAll, expectedBase }
  );

  if (!editRes.ok) {
    await markFileCheckpointFailed({
      checkpointId,
      owner: checkpointOwner,
      cwd: params.workspaceRoot,
      targetPath: resolved.absPath,
      operationId: snapshot.operationId,
      reason: editRes.error ?? "edit_failed",
      baseDataDir: params.baseDataDir,
    });
    throw new Error(editRes.error ?? "Surgical edit failed.");
  }

  const completion = await completeFileCheckpointSnapshot({
    checkpointId,
    owner: checkpointOwner,
    cwd: params.workspaceRoot,
    targetPath: editRes.resolvedPath,
    operation: "edit",
    operationId: snapshot.operationId,
    expectedAfterContent: editRes.proposedContent,
    baseDataDir: params.baseDataDir,
  });

  if (!completion.completed) {
    throw new Error(
      `File modified externally after write (${completion.reason ?? "checkpoint_conflict"}).`
    );
  }

  // Re-read actual bytes from disk to verify persisted effect
  const afterHash = computeFileByteHash(resolved.absPath);
  if (!afterHash) {
    throw new Error("File missing after edit verification.");
  }
  const applied = afterHash !== beforeHash;

  return {
    applied,
    effectStatus: applied ? "applied" : "no_change",
    path: resolved.relPath,
    beforeHash,
    afterHash,
    checkpointId,
    operationId: snapshot.operationId ?? null,
    replacementsCount: editRes.replacementsCount,
    executedAt: Date.now(),
  };
}

/**
 * Reconciles pending `intent` receipts after a crash between disk write and SQLite ack.
 * Verifies actual disk bytes against `expected_after_hash` / `before_hash` without writing again.
 */
export function reconcilePendingActionReceipts(params: {
  ownerId: string;
  workspaceRoot: string;
  proposalId?: string;
  nowMs?: number;
  baseDataDir?: string;
}): {
  reconciledApplied: ActionReceiptRecord[];
  needsRecovery: ActionReceiptRecord[];
} {
  const db = openWorkforceDb(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const now = params.nowMs ?? Date.now();

  const rows = params.proposalId
    ? db
        .prepare(
          `SELECT * FROM action_receipts
           WHERE owner_id = ? AND workspace_key = ? AND proposal_id = ? AND status = 'intent'`
        )
        .all(params.ownerId.trim(), workspaceKey, params.proposalId)
    : db
        .prepare(
          `SELECT * FROM action_receipts
           WHERE owner_id = ? AND workspace_key = ? AND status = 'intent'`
        )
        .all(params.ownerId.trim(), workspaceKey);

  const reconciledApplied: ActionReceiptRecord[] = [];
  const needsRecovery: ActionReceiptRecord[] = [];

  for (const raw of rows) {
    const receiptId = String(raw.receipt_id ?? "");
    const target = raw.normalized_target ? String(raw.normalized_target) : null;
    const expectedAfterHash = raw.expected_after_hash ? String(raw.expected_after_hash) : null;
    const beforeHash = raw.before_hash ? String(raw.before_hash) : null;
    const absPath = target ? path.resolve(params.workspaceRoot, target) : null;
    const actualHash = absPath ? computeFileByteHash(absPath) : null;

    if (actualHash && expectedAfterHash && actualHash === expectedAfterHash) {
      db.prepare(
        `UPDATE action_receipts
         SET status = 'executed',
             effect_status = 'applied',
             after_hash = ?,
             result_summary = 'Reconciled from verified disk bytes after crash (no second write)',
             completed_at = ?
         WHERE receipt_id = ?`
      ).run(actualHash, now, receiptId);
      const updated = db.prepare("SELECT * FROM action_receipts WHERE receipt_id = ?").get(receiptId)!;
      reconciledApplied.push({
        receiptId: String(updated.receipt_id ?? ""),
        proposalId: String(updated.proposal_id ?? ""),
        grantId: updated.grant_id ? String(updated.grant_id) : null,
        ownerId: String(updated.owner_id ?? ""),
        workspaceKey: String(updated.workspace_key ?? ""),
        workerId: String(updated.worker_id ?? ""),
        tool: String(updated.tool ?? ""),
        normalizedTarget: updated.normalized_target ? String(updated.normalized_target) : null,
        targetSha: String(updated.target_sha ?? ""),
        status: String(updated.status ?? "executed") as ActionReceiptRecord["status"],
        effectStatus: String(updated.effect_status ?? "applied") as ActionEffectStatus,
        beforeHash,
        afterHash: actualHash,
        expectedAfterHash,
        checkpointId: updated.checkpoint_id ? String(updated.checkpoint_id) : null,
        resultSummary: String(updated.result_summary ?? ""),
        createdAt: Number(updated.created_at ?? 0),
        completedAt: Number(updated.completed_at ?? now),
      });
    } else {
      db.prepare(
        `UPDATE action_receipts
         SET status = 'failed_needs_reconciliation',
             effect_status = 'recovery',
             after_hash = ?,
             result_summary = 'Crash before ack; disk hash does not prove expected post-state — manual recovery required',
             completed_at = ?
         WHERE receipt_id = ?`
      ).run(actualHash, now, receiptId);
      const updated = db.prepare("SELECT * FROM action_receipts WHERE receipt_id = ?").get(receiptId)!;
      needsRecovery.push({
        receiptId: String(updated.receipt_id ?? ""),
        proposalId: String(updated.proposal_id ?? ""),
        grantId: updated.grant_id ? String(updated.grant_id) : null,
        ownerId: String(updated.owner_id ?? ""),
        workspaceKey: String(updated.workspace_key ?? ""),
        workerId: String(updated.worker_id ?? ""),
        tool: String(updated.tool ?? ""),
        normalizedTarget: updated.normalized_target ? String(updated.normalized_target) : null,
        targetSha: String(updated.target_sha ?? ""),
        status: "failed_needs_reconciliation",
        effectStatus: "recovery",
        beforeHash,
        afterHash: actualHash,
        expectedAfterHash,
        checkpointId: updated.checkpoint_id ? String(updated.checkpoint_id) : null,
        resultSummary: String(updated.result_summary ?? ""),
        createdAt: Number(updated.created_at ?? 0),
        completedAt: Number(updated.completed_at ?? now),
      });
    }
  }

  return { reconciledApplied, needsRecovery };
}

/**
 * Restores a verified action receipt using Bitter's official checkpoint rollback,
 * preserving Git staging/index and verifying post-undo bytes.
 */
export async function undoActionReceipt(params: {
  receiptId: string;
  ownerId: string;
  workspaceRoot: string;
  baseDataDir?: string;
}): Promise<
  | {
      ok: true;
      receiptId: string;
      checkpointId: string;
      restored: string[];
      afterUndoHash: string | null;
      status: string;
    }
  | { ok: false; status: number; error: string }
> {
  const db = openWorkforceDb(params.baseDataDir);
  const workspaceKey = computeCanonicalWorkspaceKey(params.workspaceRoot);
  const row = db
    .prepare(
      "SELECT * FROM action_receipts WHERE receipt_id = ? AND owner_id = ? AND workspace_key = ?"
    )
    .get(params.receiptId, params.ownerId.trim(), workspaceKey);
  if (!row) {
    return { ok: false, status: 404, error: "Action receipt not found in workspace scope." };
  }
  const checkpointId = row.checkpoint_id ? String(row.checkpoint_id) : "";
  if (!checkpointId) {
    return { ok: false, status: 409, error: "Receipt does not have a recoverable checkpoint." };
  }

  const rollback = await rollbackToCheckpoint({
    cwd: params.workspaceRoot,
    checkpointId,
    baseDataDir: params.baseDataDir,
  });

  if (rollback.status !== "completed" && rollback.status !== "unchanged") {
    return {
      ok: false,
      status: 409,
      error: `Checkpoint rollback reported status "${rollback.status}" (conflicts: ${(rollback.conflictFiles ?? []).join(", ") || "none"}).`,
    };
  }

  const target = row.normalized_target ? String(row.normalized_target) : null;
  const afterUndoHash = target
    ? computeFileByteHash(path.resolve(params.workspaceRoot, target))
    : null;
  const undoneAt = Date.now();
  db.prepare(
    `UPDATE action_receipts
     SET undone_at = ?,
         after_undo_hash = ?,
         result_summary = ?
     WHERE receipt_id = ?`
  ).run(
    undoneAt,
    afterUndoHash,
    `Undone via checkpoint ${checkpointId} (${rollback.status})`,
    params.receiptId
  );

  return {
    ok: true,
    receiptId: params.receiptId,
    checkpointId,
    restored: rollback.restored,
    afterUndoHash,
    status: rollback.status,
  };
}
