import { readAliasedValue, sanitizeToolFilePath } from "@/lib/chat/tools/arguments";
import fs from "node:fs";
import path from "node:path";
import { normalizeWorkspacePath, persistWorkspaceFile } from "@/lib/workspace-files";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { getFileDiagnostics, invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { readLocalFile, resolveLocalPath, writeLocalFile } from "@/lib/local-fs";
import type { ExpectedFileBase } from "@/lib/local-fs/atomic-write";
import { validateDestructiveOverwrite, validateFullFileRewriteGuard } from "@/lib/bitter-guards";
import {
  completeFileCheckpointSnapshot,
  markFileCheckpointFailed,
  recordFileCheckpointSnapshot,
} from "@/lib/checkpoints";
import type { FileProposal } from "@/lib/types";

import {
  invalidateTurnVerification,
  recordToolEditFailure,
  type ToolExecutionContext,
  type ToolExecutionResult,
} from "./context";

async function writeLocalCheckedFile(params: {
  finalPath: string;
  proposedContent: string;
  cwd: string;
  checkpointId: string;
  owner: ToolExecutionContext["checkpointOwner"];
}): Promise<{ finalPath: string; error: string | null }> {
  const { finalPath, proposedContent, cwd, checkpointId, owner } = params;
  const op = fs.existsSync(finalPath) ? "edit" : "create";
  const snapshot = await recordFileCheckpointSnapshot({
    checkpointId, owner, cwd, targetPath: finalPath, operation: op,
    expectedAfterContent: proposedContent, label: "Auto snapshot before write_file",
  });
  if (!snapshot.recorded && !(snapshot.reason === "already_snapshotted" && snapshot.backupValid !== false)) {
    return { finalPath, error: `Blocked write because a recoverable checkpoint snapshot could not be recorded (${snapshot.reason ?? "unknown"}).` };
  }
  const actualOp = snapshot.validatedBaseExisted ? "edit" : "create";
  const expectedBase: ExpectedFileBase | undefined =
    typeof snapshot.validatedBaseExisted === "boolean"
      ? { existed: snapshot.validatedBaseExisted, hash: snapshot.validatedBaseHash ?? null }
      : undefined;
  try {
    const writtenPath = writeLocalFile(finalPath, proposedContent, cwd, expectedBase ? { expectedBase } : undefined);
    const completion = await completeFileCheckpointSnapshot({
      checkpointId, owner, cwd, targetPath: writtenPath, operation: actualOp,
      operationId: snapshot.operationId, expectedAfterContent: proposedContent,
    });
    if (!completion.completed) {
      return {
        finalPath: writtenPath,
        error: `File was modified externally after write (${completion.reason ?? "checkpoint_conflict"}); preserved external version as conflict.`,
      };
    }
    return { finalPath: writtenPath, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to write local file";
    await markFileCheckpointFailed({ checkpointId, owner, cwd, targetPath: finalPath, operationId: snapshot.operationId, reason: msg });
    return { finalPath, error: msg };
  }
}

export async function handleWriteFile(context: ToolExecutionContext): Promise<ToolExecutionResult> {
  const {
    args,
    message,
    canUseLocalFs,
    writeFileCountByPath,
    fileTimeTracker,
    turnCheckpointId,
    checkpointOwner,
    fileMap,
    auth,
    activeWorkspaceId,
    call,
    cleanPreviewCounts,
    toolsUsed,
    fileReadDedupCache,
    collectedToolItems,
    send,
    chatMessages,
    toolTurn,
   } = context;
  const rawPath = sanitizeToolFilePath(
    readAliasedValue(args, ["path", "filePath", "file_path", "filepath", "target_file", "targetFile", "filename", "file", "Path"])
  );
  const contentValue = readAliasedValue(args, [
    "content",
    "Content",
    "file_content",
    "fileContent",
    "code",
    "Code",
    "text",
    "Text",
    "body",
    "Body",
  ]);
  const hasExplicitContent = contentValue !== undefined && contentValue !== null;
  const proposedContent = hasExplicitContent ? String(contentValue) : "";
  const isIntentionalEmptyMarker = /^(?:\.gitkeep|\.keep|__init__\.py|\.nomedia)$/i.test(path.basename(rawPath));
  const isEmptyNewFileWrite = hasExplicitContent && proposedContent.length === 0 && !isIntentionalEmptyMarker;
  toolTurn.hadEditAttempt = true;
  if (!rawPath || !hasExplicitContent || isEmptyNewFileWrite) {
    const reason = !rawPath
      ? "Missing required 'path' parameter for write_file. Retry sequentially (max 2-3 files per step) with concrete path and content."
      : isEmptyNewFileWrite
        ? `Empty 'content' parameter for write_file("${rawPath}"). Refused to write a 0-byte file; retry write_file sequentially with full content (or use .gitkeep/__init__.py for intentional marker files).`
        : `Missing required 'content' parameter for write_file("${rawPath}"). Refused to create a 0-byte file; retry write_file sequentially with full content.`;
    recordToolEditFailure(toolTurn, reason, false);
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({
        applied: false,
        invalidArguments: true,
        path: rawPath,
        error: reason,
      }),
    });
    return;
  }
  const writeRequestedFile = async () => {
    let finalPath = rawPath;
    let originalContent = "";
    let writeError: string | null = null;

    const normalizedWriteCheck = rawPath.replace(/\\/g, "/").toLowerCase();
    const isAntigravityBrainArtifact =
      /\/\.gemini\/[^/]+\/brain\//i.test(normalizedWriteCheck) ||
      (/(?:^|\/)(?:implementation_plan|walkthrough)\.md$/i.test(normalizedWriteCheck) &&
        !/\b(implementation_plan|walkthrough)\b/i.test(message));

    if (!rawPath) {
      writeError =
        "Missing file path: pass a concrete filename in 'path' (e.g. 'script.lua'), not an empty string or folder.";
    } else if (isAntigravityBrainArtifact) {
      writeError = `BLOCKED: Do NOT write Antigravity brain artifacts (${rawPath}). Directly create the actual requested project files inside the active workspace (${toolTurn.currentLocalCwd}) NOW.`;
    } else if (canUseLocalFs) {
      const writeLocalWorkspaceFile = async () => {
        finalPath = resolveLocalPath(rawPath, toolTurn.currentLocalCwd);
        let isExistingDir = false;
        try {
          isExistingDir = fs.existsSync(finalPath) && fs.statSync(finalPath).isDirectory();
        } catch {
          isExistingDir = false;
        }
        if (isExistingDir) {
          writeError = `Path '${finalPath}' is a directory, not a file. Specify a concrete filename inside it (e.g. '${path.join(finalPath, "script.lua")}').`;
        } else {
          const existing = readLocalFile(finalPath, toolTurn.currentLocalCwd);
          originalContent = existing.content ?? "";
          const isScaffoldBoilerplate =
            /Get started by editing|nextjs\.org\/docs|create-next-app|Vite \+ React|Edit <code>src\/App/i.test(
              originalContent
            );
          const overwriteCheck = isScaffoldBoilerplate
            ? { allowed: true }
            : validateDestructiveOverwrite({
                targetPath: finalPath,
                existingContent: originalContent,
                proposedContent,
              });
          const normWriteKey = finalPath.toLowerCase();
          const priorWritesToPath = writeFileCountByPath.get(normWriteKey) ?? 0;
          const fullRewriteCheck =
            isScaffoldBoilerplate || !overwriteCheck.allowed
              ? { allowed: true }
              : validateFullFileRewriteGuard({
                  targetPath: finalPath,
                  existingContent: originalContent,
                  proposedContent,
                  priorWritesToPath,
                  wasReadInTurn: fileTimeTracker.hasRead(finalPath),
                });
          if (!overwriteCheck.allowed) {
            writeError =
              overwriteCheck.reason ??
              "Destructive overwrite blocked; use edit_file for existing files.";
          } else if (!fullRewriteCheck.allowed) {
            writeError =
              fullRewriteCheck.reason ??
              "Use edit_file for surgical edits to existing large files.";
          } else {
            const writeRes = await writeLocalCheckedFile({
              finalPath, proposedContent, cwd: toolTurn.currentLocalCwd,
              checkpointId: turnCheckpointId, owner: checkpointOwner,
            });
            finalPath = writeRes.finalPath;
            writeError = writeRes.error;
            if (!writeError) writeFileCountByPath.set(normWriteKey, priorWritesToPath + 1);
          }
        }
      };
      await writeLocalWorkspaceFile();
    } else {
      try {
        finalPath = normalizeWorkspacePath(rawPath);
        originalContent = fileMap.get(finalPath) ?? "";
        const overwriteCheck = validateDestructiveOverwrite({
          targetPath: finalPath,
          existingContent: originalContent,
          proposedContent,
        });
        if (!overwriteCheck.allowed) {
          writeError =
            overwriteCheck.reason ??
            "Destructive overwrite blocked; use edit_file for existing files.";
        } else {
          await persistWorkspaceFile(
            auth.db,
            auth.userId,
            activeWorkspaceId,
            finalPath,
            proposedContent
          );
          fileMap.set(finalPath, proposedContent);
        }
      } catch (err) {
        writeError = err instanceof Error ? err.message : "Failed to save file";
      }
    }
    return { finalPath, originalContent, writeError };
  };
  const { finalPath, originalContent, writeError } = await writeRequestedFile();
  const publishWriteResult = async () => {
    const proposal: FileProposal = {
      id: call.id,
      kind: "write_file",
      path: finalPath,
      originalContent,
      proposedContent,
      status: writeError ? "rejected" : "applied",
    };
    if (!writeError) {
      cleanPreviewCounts.clear();
      toolTurn.hadFileEdits = true;
      invalidateTurnVerification(toolTurn);
      toolsUsed.push("write_file");
      if (canUseLocalFs) {
        fileTimeTracker.recordWrite(finalPath);
        fileReadDedupCache.invalidatePath(finalPath);
      }
    } else {
      recordToolEditFailure(
        toolTurn,
        writeError,
        /conflict|modified externally|checkpoint snapshot could not be recorded/i.test(writeError)
      );
    }
    collectedToolItems.push(proposal);
    send("tool_call", { name: "write_file", path: finalPath });
    send("proposal", proposal);
    const writeQualityWarnings = !writeError
      ? scanProposedCodeQuality(finalPath, proposedContent)
      : [];
    if (!writeError && canUseLocalFs) {
      invalidateDiagnosticsCache(finalPath, toolTurn.currentLocalCwd);
      reindexFileInCodeGraph(toolTurn.currentLocalCwd, finalPath);
    }
    const writeDiagnostics =
      !writeError && canUseLocalFs
        ? await getFileDiagnostics(finalPath, toolTurn.currentLocalCwd)
        : null;
    const isReadBeforeOverwrite =
      Boolean(writeError) && /READ BEFORE OVERWRITE/i.test(writeError ?? "");
    const requiresEditPivot =
      Boolean(writeError) &&
      !isReadBeforeOverwrite &&
      /SURGICAL EDIT REQUIRED|DESTRUCTIVE OVERWRITE BLOCKED/i.test(writeError ?? "");
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(
        writeError
          ? {
              applied: false,
              path: finalPath,
              error: writeError,
              ...(isReadBeforeOverwrite
                ? {
                    requiredNextTool: "read_file",
                    pivotDirective: `Do NOT retry write_file on "${finalPath}" before reading it. Call read_file(path="${finalPath}") first, then update it with edit_file.`,
                  }
                : requiresEditPivot
                  ? {
                      requiredNextTool: "edit_file",
                      pivotDirective: `Do NOT retry write_file on "${finalPath}". Call edit_file(path="${finalPath}", edits=[{target, replacement}]) immediately.`,
                    }
                  : {}),
            }
          : {
              applied: true,
              path: finalPath,
              ...(writeQualityWarnings.length > 0
                ? { qualityWarnings: writeQualityWarnings }
                : {}),
              ...(writeDiagnostics && writeDiagnostics.diagnostics.length > 0
                ? {
                    diagnostics: writeDiagnostics.diagnostics,
                    diagnosticsSummary: writeDiagnostics.summary,
                  }
                : {}),
            }
      ),
    });
  };
  await publishWriteResult();
}
