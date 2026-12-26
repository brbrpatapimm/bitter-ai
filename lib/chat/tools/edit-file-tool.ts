import { readAliasedValue, sanitizeToolFilePath } from "@/lib/chat/tools/arguments";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { editLocalFileBatch, editLocalFileSurgical } from "@/lib/code-intel";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { getFileDiagnostics, invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { withToolRecovery } from "@/lib/harness-iq";
import { resolveLocalPath } from "@/lib/local-fs";
import type { ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import { completeFileCheckpointSnapshot, markFileCheckpointFailed, recordFileCheckpointSnapshot } from "@/lib/checkpoints";
import { executeFileBatch } from "@/lib/file-batch";
import type { FileBatchOpInput } from "@/lib/file-batch";
import { executeSafeRefactorBatch, type SafeRefactorEdit } from "@/lib/file-batch/safe-refactor";
import type { FileProposal } from "@/lib/types";
import { invalidateTurnVerification, recordToolEditFailure, type ToolExecutionContext, type ToolExecutionResult } from "./context";

export async function handleBatchEditFiles(
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  const {
    args,
    canUseLocalFs,
    isPlanMode,
    chatMessages,
    call,
    send,
    turnCheckpointId,
    checkpointOwner,
    fileReadDedupCache,
    toolsUsed,
    toolTurn,
  } = context;
  toolTurn.hadEditAttempt = true;

  if (!canUseLocalFs || isPlanMode) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        ok: false,
        error: isPlanMode
          ? "batch_edit_files is blocked in Plan Mode."
          : "batch_edit_files requires local desktop workspace mode.",
      }),
    });
    return;
  }

  const rawRefactorEdits = Array.isArray(args.refactor_edits) ? args.refactor_edits : null;
  const isSafeRefactor = Boolean(args.safe_refactor || rawRefactorEdits);

  if (isSafeRefactor) {
    const sourceItems = rawRefactorEdits ?? (Array.isArray(args.operations) ? args.operations : []);
    const edits: SafeRefactorEdit[] = sourceItems
      .map((item) => {
        const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        return {
          file: sanitizeToolFilePath(rec.file ?? rec.path ?? ""),
          expectedBeforeHash: String(rec.expectedBeforeHash ?? rec.expectedBaseHash ?? "").trim(),
          expectedSymbol: String(rec.expectedSymbol ?? rec.symbol ?? "").trim(),
          nextContent: String(rec.nextContent ?? rec.replacement ?? rec.content ?? ""),
        };
      })
      .filter((e) => e.file.length > 0);
    const allowedScopeFiles = Array.isArray(args.allowed_scope)
      ? args.allowed_scope.map(String)
      : edits.map((e) => e.file);
    const groupId =
      typeof args.group_id === "string" && args.group_id.trim()
        ? args.group_id.trim()
        : `rfg_${call.id}`;
    const res = await executeSafeRefactorBatch({
      cwd: toolTurn.currentLocalCwd,
      allowedScopeFiles,
      edits,
      batchId: `batch_${call.id}`,
      checkpointId: turnCheckpointId,
      groupId,
      taskId: typeof args.task_id === "string" && args.task_id.trim() ? args.task_id.trim() : turnCheckpointId,
      ownerId: context.auth?.userId || "local",
      protectingTests: Array.isArray(args.protecting_tests) ? args.protecting_tests.map(String) : undefined,
      owner: checkpointOwner,
      baseDataDir: typeof args.base_data_dir === "string" ? args.base_data_dir : undefined,
    });
    toolsUsed.push("batch_edit_files");
    send("tool_call", {
      name: "batch_edit_files",
      count: edits.length,
      path: edits.map((e) => e.file).slice(0, 3).join(", "),
    });
    if (res.ok && res.appliedFiles.length > 0) {
      toolTurn.hadFileEdits = true;
      invalidateTurnVerification(toolTurn);
      fileReadDedupCache.invalidateAll();
      for (const p of res.appliedFiles) {
        invalidateDiagnosticsCache(toolTurn.currentLocalCwd, p);
        reindexFileInCodeGraph(toolTurn.currentLocalCwd, p);
      }
    } else {
      recordToolEditFailure(toolTurn, res.reason, res.conflictedFiles.length > 0);
    }
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(res),
    });
    return;
  }

  const rawOps = Array.isArray(args.operations) ? args.operations : [];
  const operations: FileBatchOpInput[] = rawOps
    .map((item) => {
      const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const kind = String(rec.kind ?? "edit") as FileBatchOpInput["kind"];
      return {
        kind,
        path: String(rec.path ?? "").trim(),
        ...(typeof rec.toPath === "string" ? { toPath: rec.toPath.trim() } : {}),
        ...(typeof rec.content === "string" ? { content: rec.content } : {}),
        ...(typeof rec.target === "string" ? { target: rec.target } : {}),
        ...(typeof rec.replacement === "string" ? { replacement: rec.replacement } : {}),
        ...(typeof rec.expectedBaseHash === "string"
          ? { expectedBaseHash: rec.expectedBaseHash }
          : {}),
      };
    })
    .filter((o) => o.path.length > 0);

  if (operations.length === 0) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ ok: false, error: "operations array is required." }),
    });
    return;
  }

  const forbiddenTargets = Array.isArray(args.forbidden_targets)
    ? args.forbidden_targets.map(String)
    : undefined;

  const res = await executeFileBatch({
    cwd: toolTurn.currentLocalCwd,
    operations,
    checkpointId: turnCheckpointId,
    owner: checkpointOwner,
    forbiddenTargets,
  });

  toolsUsed.push("batch_edit_files");
  send("tool_call", {
    name: "batch_edit_files",
    count: operations.length,
    path: operations.map((o) => o.path).slice(0, 3).join(", "),
  });

  if (res.ok && res.applied.length > 0) {
    invalidateTurnVerification(toolTurn);
    fileReadDedupCache.invalidateAll();
    for (const p of res.applied) {
      invalidateDiagnosticsCache(toolTurn.currentLocalCwd, p);
    }
  } else {
    recordToolEditFailure(
      toolTurn,
      res.error || "Batch edit failed",
      res.conflicted.length > 0
    );
  }

  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: JSON.stringify(res),
  });
}

function buildEditToolPayload(params: {
  effectiveOk: boolean;
  resolvedPath: string;
  replacementsCount: number;
  matchStrategy?: string;
  editPreview?: string;
  mismatchContext?: string;
  qualityWarnings: unknown[];
  diagnostics: { diagnostics: unknown[]; summary: string } | null;
  completionConflict: string | null;
  effectiveError?: string;
}) {
  if (!params.effectiveOk) {
    return {
      applied: false,
      path: params.resolvedPath,
      ...(params.completionConflict ? { conflict: true } : {}),
      ...(params.mismatchContext ? { mismatchContext: params.mismatchContext } : {}),
      error: params.effectiveError,
    };
  }
  return {
    applied: true,
    path: params.resolvedPath,
    replacementsCount: params.replacementsCount,
    ...(params.matchStrategy ? { matchStrategy: params.matchStrategy } : {}),
    ...(params.editPreview ? { editPreview: params.editPreview } : {}),
    ...(params.qualityWarnings.length > 0 ? { qualityWarnings: params.qualityWarnings } : {}),
    ...(params.diagnostics && params.diagnostics.diagnostics.length > 0
      ? { diagnostics: params.diagnostics.diagnostics, diagnosticsSummary: params.diagnostics.summary }
      : {}),
  };
}

function runLocalEditOperation(params: {
  rawPath: string;
  rawEdits: unknown[] | null;
  target: string;
  replacement: string;
  replaceAll: boolean;
  startAnchor: string;
  endAnchor: string;
  insertAfter: string;
  cwd: string;
  expectedBase?: ExpectedFileBase;
}) {
  const { rawPath, rawEdits, target, replacement, replaceAll, startAnchor, endAnchor, insertAfter, cwd, expectedBase } = params;
  const editOpts = expectedBase ? { expectedBase } : undefined;
  if (rawEdits && rawEdits.length > 0) {
    return editLocalFileBatch(
      rawPath,
      rawEdits.map((item: unknown) => {
        const rec = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        const sAnc = String(rec.start_anchor ?? rec.startAnchor ?? "").trim();
        const eAnc = String(rec.end_anchor ?? rec.endAnchor ?? "").trim();
        const insAnc = String(rec.insert_after ?? rec.insertAfter ?? "").trim();
        return {
          ...(sAnc ? { start_anchor: sAnc } : {}),
          ...(eAnc ? { end_anchor: eAnc } : {}),
          ...(insAnc ? { insert_after: insAnc } : {}),
          target: String(readAliasedValue(rec, ["target", "Target", "old_string", "oldString", "old_text", "oldText", "old_str", "oldStr", "find", "search"]) ?? ""),
          replacement: String(readAliasedValue(rec, ["replacement", "Replacement", "new_string", "newString", "new_text", "newText", "new_str", "newStr", "replace"]) ?? ""),
          replaceAll: Boolean(rec.replace_all ?? rec.replaceAll),
        };
      }),
      cwd,
      editOpts
    );
  }
  if (startAnchor || insertAfter) {
    return editLocalFileBatch(
      rawPath,
      [{
        ...(startAnchor ? { start_anchor: startAnchor } : {}),
        ...(endAnchor ? { end_anchor: endAnchor } : {}),
        ...(insertAfter ? { insert_after: insertAfter } : {}),
        replacement,
      }],
      cwd,
      editOpts
    );
  }
  return editLocalFileSurgical(rawPath, target, replacement, cwd, { replaceAll, expectedBase });
}

export async function handleEditFile(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args, canUseLocalFs, chatMessages, call, send, fileTimeTracker, turnCheckpointId,
    checkpointOwner, cleanPreviewCounts, fileReadDedupCache, collectedToolItems,
    toolsUsed, strategyTracker, pendingSystemNudges, toolTurn,
  } = context;
  const parseEditInputs = () => {
    const rawPath = sanitizeToolFilePath(
      readAliasedValue(args, ["path", "filePath", "file_path", "filepath", "target_file", "targetFile", "filename", "file", "Path"])
    );
    const rawEditsCandidate = args.edits ?? args.Edits;
    let rawEdits: unknown[] | null = Array.isArray(rawEditsCandidate) ? rawEditsCandidate : null;
    if (!rawEdits && typeof rawEditsCandidate === "string") {
      try {
        const parsedEditsStr = JSON.parse(rawEditsCandidate);
        if (Array.isArray(parsedEditsStr)) rawEdits = parsedEditsStr;
      } catch {
        // Ignore malformed JSON string
      }
    }
    const target = String(
      readAliasedValue(args, ["target", "Target", "old_string", "oldString", "old_text", "oldText", "old_str", "oldStr", "find", "search"]) ?? ""
    );
    const replacement = String(
      readAliasedValue(args, ["replacement", "Replacement", "new_string", "newString", "new_text", "newText", "new_str", "newStr", "replace"]) ?? ""
    );
    const replaceAll = Boolean(args.replace_all ?? args.replaceAll ?? args.ReplaceAll);
    const startAnchor = String(args.start_anchor ?? args.startAnchor ?? args.StartAnchor ?? "").trim();
    const endAnchor = String(args.end_anchor ?? args.endAnchor ?? args.EndAnchor ?? "").trim();
    const insertAfter = String(args.insert_after ?? args.insertAfter ?? args.InsertAfter ?? "").trim();
    return { rawPath, rawEdits, target, replacement, replaceAll, startAnchor, endAnchor, insertAfter };
  };
  const { rawPath, rawEdits, target, replacement, replaceAll, startAnchor, endAnchor, insertAfter } = parseEditInputs();
  toolTurn.hadEditAttempt = true;
  if (!canUseLocalFs) {
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ applied: false, error: "Use write_file in cloud workspace mode." }),
    });
  } else if (!rawPath) {
    send("tool_call", { name: "edit_file", path: "(missing path)" });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        applied: false,
        error: "Missing required 'path' parameter. Provide the exact file path to edit.",
      }),
    });
  } else {
    const resolvedEditPath = resolveLocalPath(rawPath, toolTurn.currentLocalCwd);
    const freshness = fileTimeTracker.checkFreshness(resolvedEditPath);
    if (!freshness.fresh) {
      send("tool_call", { name: "edit_file", path: resolvedEditPath });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(
          withToolRecovery("edit_file", args, {
            applied: false,
            stale: true,
            path: resolvedEditPath,
            error: freshness.reason,
          })
        ),
      });
      return "continue";
    }
    const snapshot = await recordFileCheckpointSnapshot({
      checkpointId: turnCheckpointId,
      owner: checkpointOwner,
      cwd: toolTurn.currentLocalCwd,
      targetPath: resolvedEditPath,
      operation: "edit",
      label: "Auto snapshot before edit_file",
    });
    if (!snapshot.recorded && !(snapshot.reason === "already_snapshotted" && snapshot.backupValid !== false)) {
      const isConflictReason =
        snapshot.reason === "external_conflict" ||
        snapshot.reason === "file_too_large" ||
        snapshot.reason === "outside_workspace";
      recordToolEditFailure(toolTurn, `Blocked edit on ${resolvedEditPath} (${snapshot.reason}).`, isConflictReason);
      send("tool_call", { name: "edit_file", path: resolvedEditPath });
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({
          applied: false,
          path: resolvedEditPath,
          checkpointBlocked: true,
          checkpointReason: snapshot.reason ?? "snapshot_unavailable",
          error:
            snapshot.reason === "outside_workspace"
              ? `Blocked edit because "${resolvedEditPath}" is outside the active workspace root (checkpoints require workspace scope). Add or switch the workspace folder to edit it safely with undo support.`
              : `Blocked edit because a recoverable checkpoint snapshot could not be recorded (${snapshot.reason ?? "unknown"}).`,
        }),
      });
      return "continue";
    }
    const expectedBase: ExpectedFileBase | undefined =
      typeof snapshot.validatedBaseExisted === "boolean"
        ? { existed: snapshot.validatedBaseExisted, hash: snapshot.validatedBaseHash ?? null }
        : undefined;
    const editRes = runLocalEditOperation({
      rawPath, rawEdits, target, replacement, replaceAll, startAnchor, endAnchor, insertAfter,
      cwd: toolTurn.currentLocalCwd,
      expectedBase,
    });
    let completionConflict: string | null = null;
    if (editRes.ok) {
      const completion = await completeFileCheckpointSnapshot({
        checkpointId: turnCheckpointId,
        owner: checkpointOwner,
        cwd: toolTurn.currentLocalCwd,
        targetPath: editRes.resolvedPath,
        operation: "edit",
        operationId: snapshot.operationId,
        expectedAfterContent: editRes.proposedContent,
      });
      if (!completion.completed) {
        completionConflict = `File was modified externally after write (${completion.reason ?? "checkpoint_conflict"}); preserved external version as conflict.`;
        recordToolEditFailure(toolTurn, completionConflict, true);
        send("tool_call", { name: "edit_file", path: editRes.resolvedPath });
      } else {
        cleanPreviewCounts.clear();
        fileTimeTracker.recordWrite(editRes.resolvedPath);
        fileReadDedupCache.invalidatePath(editRes.resolvedPath);
        const proposal: FileProposal = {
          id: call.id,
          kind: "write_file",
          path: editRes.resolvedPath,
          originalContent: editRes.originalContent,
          proposedContent: editRes.proposedContent,
          status: "applied",
        };
        collectedToolItems.push(proposal);
        toolTurn.hadFileEdits = true;
        invalidateTurnVerification(toolTurn);
        toolsUsed.push("edit_file");
        send("tool_call", { name: "edit_file", path: editRes.resolvedPath });
        send("proposal", proposal);
      }
    } else {
      recordToolEditFailure(
        toolTurn,
        editRes.error ?? `Conflict detected editing ${resolvedEditPath}.`,
        Boolean(editRes.conflict)
      );
      await markFileCheckpointFailed({
        checkpointId: turnCheckpointId,
        owner: checkpointOwner,
        cwd: toolTurn.currentLocalCwd,
        targetPath: resolvedEditPath,
        operationId: snapshot.operationId,
        reason: editRes.error ?? "edit_failed",
      });
      send("tool_call", { name: "edit_file", path: editRes.resolvedPath });
    }
    const effectiveOk = editRes.ok && !completionConflict;
    const effectiveError = completionConflict ?? editRes.error;
    const publishEditResult = async () => {
      const editQualityWarnings = effectiveOk
        ? scanProposedCodeQuality(editRes.resolvedPath, editRes.proposedContent)
        : [];
      if (effectiveOk) {
        invalidateDiagnosticsCache(editRes.resolvedPath, toolTurn.currentLocalCwd);
        reindexFileInCodeGraph(toolTurn.currentLocalCwd, editRes.resolvedPath);
      }
      const editDiagnostics = effectiveOk
        ? await getFileDiagnostics(editRes.resolvedPath, toolTurn.currentLocalCwd)
        : null;
      const editReflection = strategyTracker.record(
        "edit_file",
        editRes.resolvedPath,
        effectiveOk,
        effectiveError
      );
      chatMessages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(buildEditToolPayload({
          effectiveOk,
          resolvedPath: editRes.resolvedPath,
          replacementsCount: editRes.replacementsCount,
          matchStrategy: editRes.matchStrategy,
          editPreview: editRes.editPreview,
          mismatchContext: "mismatchContext" in editRes ? editRes.mismatchContext : undefined,
          qualityWarnings: editQualityWarnings,
          diagnostics: editDiagnostics,
          completionConflict: completionConflict ?? (editRes.conflict ? (editRes.error ?? "conflict") : null),
          effectiveError,
        })),
      });
      if (editReflection) {
        pendingSystemNudges.push(editReflection);
      }
    };
    await publishEditResult();
  }
}
