import { readAliasedValue } from "@/lib/chat/tools/arguments";
import fs from "node:fs";
import path from "node:path";
import { normalizeWorkspacePath, persistWorkspaceFile } from "@/lib/workspace-files";
import { scanProposedCodeQuality } from "@/lib/code-quality";
import { reindexFileInCodeGraph } from "@/lib/code-graph";
import { getFileDiagnostics, invalidateDiagnosticsCache } from "@/lib/lsp-diagnostics";
import { readLocalFile, resolveLocalPath, writeLocalFile } from "@/lib/local-fs";
import { validateDestructiveOverwrite, validateFullFileRewriteGuard } from "@/lib/bitter-guards";
import {
  completeFileCheckpointSnapshot,
  markFileCheckpointFailed,
  recordFileCheckpointSnapshot,
} from "@/lib/checkpoints";
import type { FileProposal } from "@/lib/types";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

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
  const rawPath = String(
    readAliasedValue(args, ["path", "filePath", "file_path", "filename", "Path"]) ?? ""
  ).trim();
  const proposedContent = String(args.content ?? args.Content ?? "");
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
            const op = fs.existsSync(finalPath) ? "edit" : "create";
            const snapshot = await recordFileCheckpointSnapshot({
              checkpointId: turnCheckpointId,
              owner: checkpointOwner,
              cwd: toolTurn.currentLocalCwd,
              targetPath: finalPath,
              operation: op,
              label: "Auto snapshot before write_file",
            });
            if (!snapshot.recorded && !(snapshot.reason === "already_snapshotted" && snapshot.backupValid !== false)) {
              writeError = `Blocked write because a recoverable checkpoint snapshot could not be recorded (${snapshot.reason ?? "unknown"}).`;
            } else {
              try {
                finalPath = writeLocalFile(finalPath, proposedContent, toolTurn.currentLocalCwd);
                await completeFileCheckpointSnapshot({
                  checkpointId: turnCheckpointId,
                  owner: checkpointOwner,
                  cwd: toolTurn.currentLocalCwd,
                  targetPath: finalPath,
                  operation: op,
                });
                writeFileCountByPath.set(normWriteKey, priorWritesToPath + 1);
              } catch (err) {
                writeError = err instanceof Error ? err.message : "Gagal menulis file lokal";
                await markFileCheckpointFailed({
                  checkpointId: turnCheckpointId,
                  owner: checkpointOwner,
                  cwd: toolTurn.currentLocalCwd,
                  targetPath: finalPath,
                  reason: writeError,
                });
              }
            }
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
        writeError = err instanceof Error ? err.message : "Gagal menyimpan file";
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
      toolTurn.verification = { status: "pending" };
      toolsUsed.push("write_file");
      if (canUseLocalFs) {
        fileTimeTracker.recordWrite(finalPath);
        fileReadDedupCache.invalidatePath(finalPath);
      }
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
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(
        writeError
          ? { applied: false, path: finalPath, error: writeError }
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
