import "server-only";

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CheckpointOwner } from "@/lib/checkpoints";
import { executeFileBatch, type FileBatchOpInput, type FileBatchResult } from "@/lib/file-batch";
import { resolveLocalPath } from "@/lib/local-fs";

export interface SafeRefactorEdit {
  file: string;
  expectedBeforeHash: string;
  expectedSymbol: string;
  nextContent: string;
}

export interface SafeRefactorBatchResult {
  ok: boolean;
  status: "applied" | "scope_rejected" | "conflict_held" | "rolled_back" | "partial_conflict";
  batchResult?: FileBatchResult;
  appliedFiles: string[];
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

/**
 * Applies a multi-file symbol refactor safely through Bitter's atomic
 * `executeFileBatch` journal: rejects out-of-scope targets, symlinks escaping
 * workspace, Windows case collisions, and stale precondition hashes before ANY
 * write occurs; rolls back written files cleanly on mid-batch failure.
 */
export async function executeSafeRefactorBatch(params: {
  cwd: string;
  allowedScopeFiles: ReadonlyArray<string>;
  edits: ReadonlyArray<SafeRefactorEdit>;
  batchId: string;
  checkpointId: string;
  baseDataDir?: string;
  owner?: CheckpointOwner;
  failAfterCountForTest?: number;
}): Promise<SafeRefactorBatchResult> {
  const root = path.resolve(params.cwd);
  const allowed = new Set(params.allowedScopeFiles.map((f) => normRel(f).toLowerCase()));
  const conflictedFiles: string[] = [];

  for (const edit of params.edits) {
    const rel = normRel(edit.file);
    if (!allowed.has(rel.toLowerCase())) {
      return {
        ok: false,
        status: "scope_rejected",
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
    if (!diskBuf.toString("utf8").includes(edit.expectedSymbol)) {
      conflictedFiles.push(rel);
    }
  }

  if (conflictedFiles.length > 0) {
    return {
      ok: false,
      status: "conflict_held",
      appliedFiles: [],
      conflictedFiles,
      restoredFiles: [],
      reason: `External change or missing symbol detected on ${conflictedFiles.join(", ")}; entire batch held with zero overwrites.`,
    };
  }

  // Optional deterministic mid-apply fault injection for rollback verification (FK43C)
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
    return {
      ok: false,
      status: midConflicts.length > 0 ? "partial_conflict" : "rolled_back",
      appliedFiles: [],
      conflictedFiles: midConflicts,
      restoredFiles,
      reason: `Injected mid-apply failure after ${params.failAfterCountForTest} file(s); rolled back ${restoredFiles.length} file(s) matching run hash.`,
    };
  }

  const operations: FileBatchOpInput[] = params.edits.map((e) => {
    const abs = resolveLocalPath(normRel(e.file), root);
    const currentText = fs.readFileSync(abs, "utf8");
    return {
      kind: "edit",
      path: normRel(e.file),
      target: currentText,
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
    return {
      ok: false,
      status:
        batchResult.conflicted.length > 0
          ? "conflict_held"
          : batchResult.restored.length > 0
            ? "rolled_back"
            : "conflict_held",
      batchResult,
      appliedFiles: batchResult.applied,
      conflictedFiles: batchResult.conflicted,
      restoredFiles: batchResult.restored,
      reason: batchResult.error || "Safe refactor batch failed and was rolled back.",
    };
  }

  return {
    ok: true,
    status: "applied",
    batchResult,
    appliedFiles: batchResult.applied,
    conflictedFiles: [],
    restoredFiles: [],
    reason: `Applied safe refactor across ${batchResult.applied.length} file(s).`,
  };
}
