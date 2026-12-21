import "server-only";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  isBinaryBuffer,
  isPathWithinWorkspace,
  isRealPathWithinWorkspace,
  pathKey,
  sha256Hex,
  toRelativePath,
} from "@/lib/checkpoints/types";
import { attemptSurgicalMatchWithPrefixFallback } from "@/lib/code-intel/surgical-edit";
import type {
  FileBatchImpact,
  FileBatchOpInput,
  FileBatchPlan,
  FileBatchPreflightError,
  PreparedBatchOp,
} from "./types";

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });

export function detectUnsupportedTextEncoding(buf: Buffer): { ok: true } | { ok: false; reason: string; detail: string } {
  if (buf.length >= 2) {
    if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
      return {
        ok: false,
        reason: "unsupported_encoding",
        detail: "Refused text edit on UTF-16 encoded file; convert to UTF-8 or edit via binary-aware tool.",
      };
    }
  }
  if (isBinaryBuffer(buf)) {
    return {
      ok: false,
      reason: "binary_file",
      detail: "Refused text edit on binary file (contains NUL bytes).",
    };
  }
  try {
    utf8FatalDecoder.decode(buf);
    return { ok: true };
  } catch {
    return {
      ok: false,
      reason: "unsupported_encoding",
      detail: "Refused text edit on non-UTF-8 file; invalid UTF-8 byte sequence detected.",
    };
  }
}

export function applyTextEditPreservingFormat(
  rawBuf: Buffer,
  edit: { target: string; replacement: string; replaceAll?: boolean }
): { ok: true; proposedBuf: Buffer } | { ok: false; reason: string; detail: string } {
  const enc = detectUnsupportedTextEncoding(rawBuf);
  if (!enc.ok) return enc;

  const hasBom = rawBuf.length >= 3 && rawBuf.subarray(0, 3).equals(UTF8_BOM);
  const bodyBuf = hasBom ? rawBuf.subarray(3) : rawBuf;
  const origText = bodyBuf.toString("utf8");
  const hasCrlf = origText.includes("\r\n");
  const normalizedOrig = origText.replace(/\r\n/g, "\n");
  const normalizedTarget = edit.target.replace(/\r\n/g, "\n");
  const normalizedRepl = edit.replacement.replace(/\r\n/g, "\n");

  const attempt = attemptSurgicalMatchWithPrefixFallback(
    normalizedOrig,
    normalizedTarget,
    normalizedRepl,
    Boolean(edit.replaceAll)
  );
  if (!attempt.ok) {
    const isAmbiguous = /matched \d+ times/i.test(attempt.error ?? "");
    return {
      ok: false,
      reason: isAmbiguous ? "ambiguous_match" : "target_not_found",
      detail: attempt.error ?? "Target text not found in file.",
    };
  }

  const formatted = hasCrlf ? attempt.nextNormalized.replace(/\n/g, "\r\n") : attempt.nextNormalized;
  const bodyOut = Buffer.from(formatted, "utf8");
  const proposedBuf = hasBom ? Buffer.concat([UTF8_BOM, bodyOut]) : bodyOut;
  return { ok: true, proposedBuf };
}

function normalizeRelForConstraint(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function matchesForbiddenTarget(
  absPath: string,
  relPath: string,
  forbiddenTargets: readonly string[]
): string | null {
  if (forbiddenTargets.length === 0) return null;
  const normRel = normalizeRelForConstraint(relPath);
  const normAbs = normalizeRelForConstraint(absPath);
  const baseName = path.posix.basename(normRel);
  for (const rawRule of forbiddenTargets) {
    const rule = normalizeRelForConstraint(rawRule.trim());
    if (!rule) continue;
    const isDirRule = rule.endsWith("/");
    const cleanRule = isDirRule ? rule.slice(0, -1) : rule;
    if (!cleanRule) continue;
    if (isDirRule) {
      if (normRel === cleanRule || normRel.startsWith(`${cleanRule}/`)) return rawRule;
    } else if (normRel === cleanRule || normAbs === cleanRule || baseName === cleanRule) {
      return rawRule;
    }
  }
  return null;
}

async function checkSafeWorkspacePath(
  absPath: string,
  cwd: string
): Promise<{ ok: true } | { ok: false; reason: string; detail: string }> {
  if (!isPathWithinWorkspace(absPath, cwd)) {
    return {
      ok: false,
      reason: "outside_workspace",
      detail: `Path escapes workspace root: ${absPath}`,
    };
  }
  const realOk = await isRealPathWithinWorkspace(absPath, cwd);
  if (!realOk) {
    return {
      ok: false,
      reason: "symlink_escape",
      detail: `Path traverses symlink outside workspace root: ${absPath}`,
    };
  }
  try {
    const lst = fs.lstatSync(absPath);
    if (lst.isSymbolicLink()) {
      return {
        ok: false,
        reason: "symlink_target",
        detail: `Refused operation on symbolic link: ${absPath}`,
      };
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      return {
        ok: false,
        reason: "stat_error",
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { ok: true };
}

export async function planFileBatch(options: {
  cwd: string;
  operations: FileBatchOpInput[];
  batchId?: string;
  checkpointId?: string;
  forbiddenTargets?: readonly string[];
}): Promise<FileBatchPlan> {
  const cwd = path.resolve(options.cwd);
  const batchId = options.batchId ?? `batch_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const checkpointId = options.checkpointId ?? `cp_${batchId}`;
  const forbidden = options.forbiddenTargets ?? [];
  const impact: FileBatchImpact = {
    creates: [],
    edits: [],
    renames: [],
    deletes: [],
    importUpdates: [],
    excluded: [],
  };
  const preflightErrors: FileBatchPreflightError[] = [];
  const prepared: PreparedBatchOp[] = [];
  const claimedKeys = new Map<string, { rawPath: string; opId: string }>();

  const claimKey = (absPath: string, opId: string): boolean => {
    const key = pathKey(absPath);
    const prev = claimedKeys.get(key);
    if (prev) {
      const sameExact = prev.rawPath === absPath;
      preflightErrors.push({
        opId,
        path: absPath,
        reason: sameExact ? "duplicate_target" : "case_insensitive_collision",
        detail: sameExact
          ? `Duplicate target path in batch: ${absPath}`
          : `Case-insensitive collision between "${prev.rawPath}" and "${absPath}".`,
      });
      return false;
    }
    claimedKeys.set(key, { rawPath: absPath, opId });
    return true;
  };

  if (!Array.isArray(options.operations) || options.operations.length === 0) {
    preflightErrors.push({ path: cwd, reason: "empty_batch", detail: "Batch operations list cannot be empty." });
    return { ok: false, batchId, checkpointId, cwd, operations: [], impact, preflightErrors };
  }

  for (let i = 0; i < options.operations.length; i++) {
    const op = options.operations[i];
    const opId = op.id?.trim() || `op_${i + 1}`;
    const rawPath = (op.path ?? "").trim();
    if (!rawPath) {
      preflightErrors.push({ opId, path: "", reason: "missing_path", detail: "Operation path is required." });
      continue;
    }
    const absPath = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(cwd, rawPath);
    const relPath = toRelativePath(absPath, cwd);

    const pathSafety = await checkSafeWorkspacePath(absPath, cwd);
    if (!pathSafety.ok) {
      impact.excluded.push({ path: relPath, reason: pathSafety.reason });
      preflightErrors.push({ opId, path: absPath, reason: pathSafety.reason, detail: pathSafety.detail });
      continue;
    }

    const forbiddenHit = matchesForbiddenTarget(absPath, relPath, forbidden);
    if (forbiddenHit) {
      impact.excluded.push({ path: relPath, reason: `forbidden_target:${forbiddenHit}` });
      preflightErrors.push({
        opId,
        path: absPath,
        reason: "forbidden_target",
        detail: `Target "${relPath}" is protected by active constraint "${forbiddenHit}".`,
      });
      continue;
    }

    if (!claimKey(absPath, opId)) continue;

    const exists = fs.existsSync(absPath);
    if (exists && fs.statSync(absPath).isDirectory()) {
      preflightErrors.push({ opId, path: absPath, reason: "is_directory", detail: `Path is a directory: ${relPath}` });
      continue;
    }

    if (op.kind === "create") {
      if (exists) {
        preflightErrors.push({ opId, path: absPath, reason: "already_exists", detail: `Create target already exists: ${relPath}` });
        continue;
      }
      const buf = Buffer.isBuffer(op.content) ? op.content : Buffer.from(String(op.content ?? ""), "utf8");
      impact.creates.push(relPath);
      if (op.isImportUpdate) impact.importUpdates.push(relPath);
      prepared.push({
        id: opId,
        index: i,
        kind: "create",
        path: absPath,
        relativePath: relPath,
        caseOnlyRename: false,
        isImportUpdate: Boolean(op.isImportUpdate),
        baseExisted: false,
        baseHash: null,
        baseBuf: null,
        expectedAfterExisted: true,
        expectedAfterHash: sha256Hex(buf),
        proposedBuf: buf,
      });
      continue;
    }

    if (!exists) {
      preflightErrors.push({ opId, path: absPath, reason: "not_found", detail: `Target file does not exist: ${relPath}` });
      continue;
    }
    const baseBuf = fs.readFileSync(absPath);
    const baseHash = sha256Hex(baseBuf);

    if (op.kind === "delete") {
      impact.deletes.push(relPath);
      prepared.push({
        id: opId,
        index: i,
        kind: "delete",
        path: absPath,
        relativePath: relPath,
        caseOnlyRename: false,
        isImportUpdate: Boolean(op.isImportUpdate),
        baseExisted: true,
        baseHash,
        baseBuf,
        expectedAfterExisted: false,
        expectedAfterHash: null,
        proposedBuf: null,
      });
      continue;
    }

    if (op.kind === "edit") {
      if (typeof op.target !== "string" || op.target.length === 0) {
        preflightErrors.push({ opId, path: absPath, reason: "empty_target", detail: `Edit target text cannot be empty for ${relPath}.` });
        continue;
      }
      const edited = applyTextEditPreservingFormat(baseBuf, {
        target: op.target,
        replacement: String(op.replacement ?? ""),
        replaceAll: op.replaceAll,
      });
      if (!edited.ok) {
        preflightErrors.push({ opId, path: absPath, reason: edited.reason, detail: `${relPath}: ${edited.detail}` });
        continue;
      }
      impact.edits.push(relPath);
      if (op.isImportUpdate) impact.importUpdates.push(relPath);
      prepared.push({
        id: opId,
        index: i,
        kind: "edit",
        path: absPath,
        relativePath: relPath,
        caseOnlyRename: false,
        isImportUpdate: Boolean(op.isImportUpdate),
        baseExisted: true,
        baseHash,
        baseBuf,
        expectedAfterExisted: true,
        expectedAfterHash: sha256Hex(edited.proposedBuf),
        proposedBuf: edited.proposedBuf,
      });
      continue;
    }

    if (op.kind === "rename") {
      const rawTo = (op.toPath ?? "").trim();
      if (!rawTo) {
        preflightErrors.push({ opId, path: absPath, reason: "missing_to_path", detail: `Rename requires toPath for ${relPath}.` });
        continue;
      }
      const absTo = path.isAbsolute(rawTo) ? path.resolve(rawTo) : path.resolve(cwd, rawTo);
      const relTo = toRelativePath(absTo, cwd);
      const toSafety = await checkSafeWorkspacePath(absTo, cwd);
      if (!toSafety.ok) {
        impact.excluded.push({ path: relTo, reason: toSafety.reason });
        preflightErrors.push({ opId, path: absTo, reason: toSafety.reason, detail: toSafety.detail });
        continue;
      }
      const toForbidden = matchesForbiddenTarget(absTo, relTo, forbidden);
      if (toForbidden) {
        impact.excluded.push({ path: relTo, reason: `forbidden_target:${toForbidden}` });
        preflightErrors.push({
          opId,
          path: absTo,
          reason: "forbidden_target",
          detail: `Rename destination "${relTo}" is protected by active constraint "${toForbidden}".`,
        });
        continue;
      }

      const caseOnlyRename = pathKey(absPath) === pathKey(absTo) && absPath !== absTo;
      if (absPath === absTo) {
        preflightErrors.push({ opId, path: absTo, reason: "same_rename_path", detail: `Rename source and destination are identical: ${relPath}` });
        continue;
      }
      if (!caseOnlyRename) {
        if (!claimKey(absTo, opId)) continue;
        if (fs.existsSync(absTo)) {
          preflightErrors.push({ opId, path: absTo, reason: "destination_exists", detail: `Rename destination already exists: ${relTo}` });
          continue;
        }
      }

      let proposedBuf: Buffer = baseBuf;
      if (typeof op.target === "string" && op.target.length > 0) {
        const edited = applyTextEditPreservingFormat(baseBuf, {
          target: op.target,
          replacement: String(op.replacement ?? ""),
          replaceAll: op.replaceAll,
        });
        if (!edited.ok) {
          preflightErrors.push({ opId, path: absPath, reason: edited.reason, detail: `${relPath}: ${edited.detail}` });
          continue;
        }
        proposedBuf = edited.proposedBuf;
      }

      impact.renames.push({ from: relPath, to: relTo, caseOnly: caseOnlyRename });
      if (op.isImportUpdate) impact.importUpdates.push(relTo);
      prepared.push({
        id: opId,
        index: i,
        kind: "rename",
        path: absPath,
        relativePath: relPath,
        toPath: absTo,
        toRelativePath: relTo,
        caseOnlyRename,
        isImportUpdate: Boolean(op.isImportUpdate),
        baseExisted: true,
        baseHash,
        baseBuf,
        expectedAfterExisted: true,
        expectedAfterHash: sha256Hex(proposedBuf),
        proposedBuf,
        destBaseExisted: false,
        destBaseHash: null,
      });
    }
  }

  return {
    ok: preflightErrors.length === 0 && prepared.length === options.operations.length,
    batchId,
    checkpointId,
    cwd,
    operations: prepared,
    impact,
    preflightErrors,
  };
}
