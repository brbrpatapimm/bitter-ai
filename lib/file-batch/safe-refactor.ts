import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CheckpointOwner } from "@/lib/checkpoints";
import {
  previewRefactorGroupUndo,
  recordRefactorGroupCheckpoint,
  type RefactorGroupFileSpec,
} from "@/lib/checkpoints/review-undo";
import { executeFileBatch, type FileBatchOpInput, type FileBatchResult } from "@/lib/file-batch";
import { readJsonFileSync } from "@/lib/local-fs/json-file";
import { resolveLocalPath } from "@/lib/local-fs";
import {
  selectImpactVerificationPlan,
  type ImpactVerificationSelection,
} from "@/lib/testing/impact-verification";

export interface SafeRefactorEdit {
  file: string;
  expectedBeforeHash: string;
  expectedSymbol: string;
  nextContent: string;
}

export interface SafeRefactorJournalEntry {
  groupId: string;
  batchId: string;
  taskId: string;
  ownerId: string;
  status: "in_progress" | "committed" | "rolled_back" | "ack_interrupted";
  files: Array<{
    file: string;
    beforeHash: string;
    expectedAfterHash: string;
  }>;
  updatedAt: string;
}

export interface SafeRefactorBatchResult {
  ok: boolean;
  status: "applied" | "scope_rejected" | "conflict_held" | "rolled_back" | "partial_conflict" | "ack_interrupted";
  groupId: string;
  taskId: string;
  checkpointRecorded: boolean;
  batchResult?: FileBatchResult;
  impactSelection?: ImpactVerificationSelection;
  journalPath?: string;
  appliedFiles: string[];
  appliedRelativeFiles?: string[];
  conflictedFiles: string[];
  restoredFiles: string[];
  reason: string;
}

function sha256(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function normRel(p: string): string {
  return p.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
}

function isCaseConflict(cwd: string, relFile: string): boolean {
  const dir = path.dirname(resolveLocalPath(relFile, cwd));
  const base = path.basename(relFile);
  if (!fs.existsSync(dir)) return false;
  const entries = fs.readdirSync(dir);
  return entries.some((e) => e !== base && e.toLowerCase() === base.toLowerCase());
}

function writeJournal(journalPath: string, entry: SafeRefactorJournalEntry): void {
  try {
    fs.mkdirSync(path.dirname(journalPath), { recursive: true });
    const tmp = `${journalPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(entry, null, 2), "utf8");
    fs.renameSync(tmp, journalPath);
  } catch {
    // Best-effort journaling
  }
}

export function reconcileSafeRefactorJournal(params: {
  cwd: string;
  journalPath: string;
  baseDataDir?: string;
}): {
  found: boolean;
  status: "committed" | "rolled_back" | "recovered_no_rewrite" | "needs_manual_recovery";
  alreadyOnDisk: boolean;
  groupId: string | null;
  reason: string;
} {
  if (!fs.existsSync(params.journalPath)) {
    return {
      found: false,
      status: "needs_manual_recovery",
      alreadyOnDisk: false,
      groupId: null,
      reason: "Journal not found.",
    };
  }
  const entry = readJsonFileSync<SafeRefactorJournalEntry>(params.journalPath);
  if (entry.status === "committed") {
    return {
      found: true,
      status: "committed",
      alreadyOnDisk: true,
      groupId: entry.groupId,
      reason: "Batch already committed cleanly.",
    };
  }
  if (entry.status === "rolled_back") {
    return {
      found: true,
      status: "rolled_back",
      alreadyOnDisk: false,
      groupId: entry.groupId,
      reason: "Batch was rolled back safely.",
    };
  }
  const root = path.resolve(params.cwd);
  const allMatchAfter = entry.files.every((f) => {
    const abs = resolveLocalPath(f.file, root);
    return fs.existsSync(abs) && sha256(fs.readFileSync(abs)) === f.expectedAfterHash;
  });
  if (allMatchAfter) {
    const preview = previewRefactorGroupUndo({
      ownerId: entry.ownerId,
      workspaceRoot: root,
      groupId: entry.groupId,
      baseDataDir: params.baseDataDir,
    });
    entry.status = "committed";
    entry.updatedAt = new Date().toISOString();
    writeJournal(params.journalPath, entry);
    return {
      found: true,
      status: "recovered_no_rewrite",
      alreadyOnDisk: true,
      groupId: entry.groupId,
      reason: preview
        ? `Reconciled interrupted ack for ${entry.groupId}: all ${entry.files.length} target(s) already match expected output and checkpoint exists; skipped duplicate write.`
        : `Reconciled interrupted ack for ${entry.groupId}: all ${entry.files.length} target(s) already on disk; skipped duplicate write.`,
    };
  }
  return {
    found: true,
    status: "needs_manual_recovery",
    alreadyOnDisk: false,
    groupId: entry.groupId,
    reason: `Interrupted journal ${entry.groupId} has diverged disk hashes; holding for manual review.`,
  };
}

/**
 * Applies a multi-file symbol refactor safely through Bitter's atomic
 * `executeFileBatch` journal: rejects out-of-scope targets, symlinks escaping
 * workspace, Windows case collisions, and stale precondition hashes before ANY
 * write occurs; records a logical refactor group checkpoint and impact plan;
 * rolls back written files cleanly on mid-batch failure.
 */
export async function executeSafeRefactorBatch(params: {
  cwd: string;
  allowedScopeFiles: ReadonlyArray<string>;
  edits: ReadonlyArray<SafeRefactorEdit>;
  batchId: string;
  checkpointId: string;
  groupId?: string;
  taskId?: string;
  ownerId?: string;
  author?: string;
  protectingTests?: string[];
  baseDataDir?: string;
  journalDir?: string;
  owner?: CheckpointOwner;
  failAfterCountForTest?: number;
  failAfterLastWriteBeforeAckForTest?: boolean;
}): Promise<SafeRefactorBatchResult> {
  const root = path.resolve(params.cwd);
  const groupId = params.groupId?.trim() || `rfg_${params.batchId.trim()}`;
  const taskId = params.taskId?.trim() || params.checkpointId.trim() || groupId;
  const ownerId = params.ownerId?.trim() || "local";
  const author = params.author?.trim() || "safe_refactor";
  const allowed = new Set(params.allowedScopeFiles.map((f) => normRel(f).toLowerCase()));
  const conflictedFiles: string[] = [];
  const beforeSnapshots = new Map<string, { content: string; hash: string }>();

  for (const edit of params.edits) {
    const rel = normRel(edit.file);
    if (!allowed.has(rel.toLowerCase())) {
      return {
        ok: false,
        status: "scope_rejected",
        groupId,
        taskId,
        checkpointRecorded: false,
        appliedFiles: [],
        conflictedFiles: [rel],
        restoredFiles: [],
        reason: `Target "${rel}" is outside the authorized refactor scope.`,
      };
    }

    const abs = resolveLocalPath(rel, root);
    const relative = path.relative(root, abs);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return {
        ok: false,
        status: "scope_rejected",
        groupId,
        taskId,
        checkpointRecorded: false,
        appliedFiles: [],
        conflictedFiles: [rel],
        restoredFiles: [],
        reason: `Target "${rel}" escapes workspace root.`,
      };
    }
    if (fs.existsSync(abs) && fs.lstatSync(abs).isSymbolicLink()) {
      return {
        ok: false,
        status: "scope_rejected",
        groupId,
        taskId,
        checkpointRecorded: false,
        appliedFiles: [],
        conflictedFiles: [rel],
        restoredFiles: [],
        reason: `Target "${rel}" is a symlink and cannot be refactored automatically.`,
      };
    }
    if (isCaseConflict(root, rel)) {
      return {
        ok: false,
        status: "conflict_held",
        groupId,
        taskId,
        checkpointRecorded: false,
        appliedFiles: [],
        conflictedFiles: [rel],
        restoredFiles: [],
        reason: `Case-sensitivity collision detected for "${rel}".`,
      };
    }
    if (!fs.existsSync(abs)) {
      conflictedFiles.push(rel);
      continue;
    }
    const diskBuf = fs.readFileSync(abs);
    const diskHash = sha256(diskBuf);
    if (diskHash !== edit.expectedBeforeHash) {
      conflictedFiles.push(rel);
      continue;
    }
    const diskText = diskBuf.toString("utf8");
    if (!diskText.includes(edit.expectedSymbol)) {
      conflictedFiles.push(rel);
      continue;
    }
    beforeSnapshots.set(rel, { content: diskText, hash: diskHash });
  }

  if (conflictedFiles.length > 0) {
    return {
      ok: false,
      status: "conflict_held",
      groupId,
      taskId,
      checkpointRecorded: false,
      appliedFiles: [],
      conflictedFiles,
      restoredFiles: [],
      reason: `External change or missing symbol detected on ${conflictedFiles.join(", ")}; entire batch held with zero overwrites.`,
    };
  }

  const journalBase =
    params.journalDir ?? (params.baseDataDir ? path.join(params.baseDataDir, "refactor-journals") : undefined);
  const journalPath = journalBase
    ? path.join(journalBase, `${groupId.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`)
    : undefined;
  const journalEntry: SafeRefactorJournalEntry = {
    groupId,
    batchId: params.batchId,
    taskId,
    ownerId,
    status: "in_progress",
    files: params.edits.map((e) => {
      const rel = normRel(e.file);
      return {
        file: rel,
        beforeHash: beforeSnapshots.get(rel)!.hash,
        expectedAfterHash: sha256(Buffer.from(e.nextContent, "utf8")),
      };
    }),
    updatedAt: new Date().toISOString(),
  };
  if (journalPath) writeJournal(journalPath, journalEntry);

  if (
    typeof params.failAfterCountForTest === "number" &&
    params.failAfterCountForTest >= 0 &&
    params.failAfterCountForTest < params.edits.length
  ) {
    const snapshots = params.edits.map((e) => {
      const abs = resolveLocalPath(normRel(e.file), root);
      return { rel: normRel(e.file), abs, buf: fs.readFileSync(abs), hash: sha256(fs.readFileSync(abs)) };
    });
    const written: Array<{ rel: string; abs: string; origBuf: Buffer; writtenHash: string }> = [];
    for (let i = 0; i < params.failAfterCountForTest; i++) {
      const edit = params.edits[i];
      const nextBuf = Buffer.from(edit.nextContent, "utf8");
      fs.writeFileSync(snapshots[i].abs, nextBuf);
      written.push({
        rel: snapshots[i].rel,
        abs: snapshots[i].abs,
        origBuf: snapshots[i].buf,
        writtenHash: sha256(nextBuf),
      });
    }
    const restoredFiles: string[] = [];
    const midConflicts: string[] = [];
    for (const w of written) {
      const curHash = sha256(fs.readFileSync(w.abs));
      if (curHash === w.writtenHash) {
        fs.writeFileSync(w.abs, w.origBuf);
        restoredFiles.push(w.rel);
      } else {
        midConflicts.push(w.rel);
      }
    }
    if (journalPath) {
      journalEntry.status = "rolled_back";
      journalEntry.updatedAt = new Date().toISOString();
      writeJournal(journalPath, journalEntry);
    }
    return {
      ok: false,
      status: midConflicts.length > 0 ? "partial_conflict" : "rolled_back",
      groupId,
      taskId,
      checkpointRecorded: false,
      journalPath,
      appliedFiles: [],
      conflictedFiles: midConflicts,
      restoredFiles,
      reason: `Injected mid-apply failure after ${params.failAfterCountForTest} file(s); rolled back ${restoredFiles.length} file(s) matching run hash.`,
    };
  }

  const operations: FileBatchOpInput[] = params.edits.map((e) => {
    const rel = normRel(e.file);
    return {
      kind: "edit",
      path: rel,
      target: beforeSnapshots.get(rel)!.content,
      replacement: e.nextContent,
    };
  });

  const batchResult = await executeFileBatch({
    cwd: root,
    operations,
    batchId: params.batchId,
    checkpointId: params.checkpointId,
    baseDataDir: params.baseDataDir,
    owner: params.owner,
  });

  if (!batchResult.ok) {
    if (journalPath) {
      journalEntry.status = "rolled_back";
      journalEntry.updatedAt = new Date().toISOString();
      writeJournal(journalPath, journalEntry);
    }
    return {
      ok: false,
      status:
        batchResult.conflicted.length > 0
          ? "conflict_held"
          : batchResult.restored.length > 0
            ? "rolled_back"
            : "conflict_held",
      groupId,
      taskId,
      checkpointRecorded: false,
      batchResult,
      journalPath,
      appliedFiles: batchResult.applied,
      conflictedFiles: batchResult.conflicted,
      restoredFiles: batchResult.restored,
      reason: batchResult.error || "Safe refactor batch failed and was rolled back.",
    };
  }

  const appliedRelativeFiles = params.edits.map((e) => normRel(e.file));
  const impactSelection = selectImpactVerificationPlan({
    cwd: root,
    changedFiles: appliedRelativeFiles,
  });
  const protectingTests =
    params.protectingTests && params.protectingTests.length > 0
      ? params.protectingTests
      : impactSelection.selectedTests;

  let checkpointRecorded = false;
  if (params.ownerId || params.groupId) {
    try {
      const groupFiles: RefactorGroupFileSpec[] = params.edits.map((e) => {
        const rel = normRel(e.file);
        return {
          relativePath: rel,
          changeKind: "modified",
          beforeContent: beforeSnapshots.get(rel)?.content ?? null,
          afterContent: e.nextContent,
          author,
        };
      });
      recordRefactorGroupCheckpoint({
        ownerId,
        workspaceRoot: root,
        groupId,
        taskId,
        files: groupFiles,
        protectingTests,
        baseDataDir: params.baseDataDir,
      });
      checkpointRecorded = true;
    } catch {
      checkpointRecorded = false;
    }
  }

  if (params.failAfterLastWriteBeforeAckForTest) {
    if (journalPath) {
      journalEntry.status = "ack_interrupted";
      journalEntry.updatedAt = new Date().toISOString();
      writeJournal(journalPath, journalEntry);
    }
    return {
      ok: false,
      status: "ack_interrupted",
      groupId,
      taskId,
      checkpointRecorded,
      batchResult,
      impactSelection,
      journalPath,
      appliedFiles: batchResult.applied,
      appliedRelativeFiles,
      conflictedFiles: [],
      restoredFiles: [],
      reason: "Simulated interruption after final write before ack; reconcile journal on reopen without rewriting.",
    };
  }

  if (journalPath) {
    journalEntry.status = "committed";
    journalEntry.updatedAt = new Date().toISOString();
    writeJournal(journalPath, journalEntry);
  }

  return {
    ok: true,
    status: "applied",
    groupId,
    taskId,
    checkpointRecorded,
    batchResult,
    impactSelection,
    journalPath,
    appliedFiles: batchResult.applied,
    appliedRelativeFiles,
    conflictedFiles: [],
    restoredFiles: [],
    reason: `Applied ${batchResult.applied.length} verified refactor edit(s) atomically under group ${groupId}.`,
  };
}
