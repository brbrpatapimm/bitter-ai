import { readAliasedValue } from "@/lib/chat/tools/arguments";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { editLocalFileBatch, editLocalFileSurgical } from "@/lib/code-intel";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { getFileDiagnostics, invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { withToolRecovery } from "@/lib/harness-iq";
import { resolveLocalPath } from "@/lib/local-fs";
import type { ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import { completeFileCheckpointSnapshot, markFileCheckpointFailed, recordFileCheckpointSnapshot } from "@/lib/checkpoints";
import type { FileProposal } from "@/lib/types";
import { invalidateTurnVerification, recordToolEditFailure, type ToolExecutionContext, type ToolExecutionResult } from "./context";

function buildEditToolPayload(params: {
  effectiveOk: boolean;
  resolvedPath: string;
  replacementsCount: number;
  matchStrategy?: string;
  editPreview?: string;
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
          target: String(readAliasedValue(rec, ["target", "Target", "old_string", "oldString", "find"]) ?? ""),
          replacement: String(readAliasedValue(rec, ["replacement", "Replacement", "new_string", "newString", "replace"]) ?? ""),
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
    const rawPath = String(
      readAliasedValue(args, ["path", "filePath", "file_path", "filepath", "target_file", "targetFile", "filename", "file", "Path"]) ?? ""
    ).trim();
    let rawEdits: unknown[] | null = Array.isArray(args.edits) ? args.edits : null;
    if (!rawEdits && typeof args.edits === "string") {
      try {
        const parsedEditsStr = JSON.parse(args.edits);
        if (Array.isArray(parsedEditsStr)) rawEdits = parsedEditsStr;
      } catch {
        // Ignore malformed JSON string
      }
    }
    const target = String(readAliasedValue(args, ["target", "old_string", "oldString"]) ?? "");
    const replacement = String(readAliasedValue(args, ["replacement", "new_string", "newString"]) ?? "");
    const replaceAll = Boolean(args.replace_all ?? args.replaceAll);
    const startAnchor = String(args.start_anchor ?? args.startAnchor ?? "").trim();
    const endAnchor = String(args.end_anchor ?? args.endAnchor ?? "").trim();
    const insertAfter = String(args.insert_after ?? args.insertAfter ?? "").trim();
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
          error: `Blocked edit because a recoverable checkpoint snapshot could not be recorded (${snapshot.reason ?? "unknown"}).`,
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
