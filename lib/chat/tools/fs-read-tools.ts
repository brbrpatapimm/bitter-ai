import { readAliasedValue } from "@/lib/chat/tools/arguments";
import { readOptionalString } from "@/lib/chat/tools/arguments";
import { normalizeWorkspacePath } from "@/lib/workspace-files";
import { searchCodeInWorkspace } from "@/lib/code-intel";
import { formatFileWithHashAnchors, listLocalEntries, readLocalFile } from "@/lib/local-fs";
import { collectUncompactedToolCallIds } from "@/lib/efficiency-engine";

import type { ToolExecutionContext, ToolExecutionResult } from "./context";

export function handleListFiles(
  context: Pick<
    ToolExecutionContext,
    | "args" | "call" | "canUseLocalFs" | "chatMessages" | "fileMap" | "preExecutedListFiles"
    | "send" | "toolTurn"
  >,
): ToolExecutionResult {
  const {
    canUseLocalFs,
    args,
    preExecutedListFiles,
    call,
    send,
    chatMessages,
    fileMap,
    toolTurn,
   } = context;
  if (canUseLocalFs) {
    const rawDir = readOptionalString(args.path);
    const listed =
      preExecutedListFiles.get(call.id) ??
      listLocalEntries(rawDir, toolTurn.currentLocalCwd);
    send("tool_call", {
      name: "list_files",
      path: listed.resolvedDir,
      count: listed.entries.length,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: listed.error
        ? `Error: ${listed.error}`
        : JSON.stringify({
            directory: listed.resolvedDir,
            entries: listed.entries,
          }),
    });
  } else {
    const list = Array.from(fileMap.keys());
    send("tool_call", { name: "list_files", count: list.length });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ files: list }),
    });
  }
}

export function handleReadFile(
  context: Pick<
    ToolExecutionContext,
    | "args" | "call" | "canUseLocalFs" | "chatMessages" | "fileMap" | "fileReadDedupCache"
    | "fileTimeTracker" | "preExecutedReadFile" | "send" | "step" | "toolTurn"
  >,
): ToolExecutionResult {
  const {
    args,
    chatMessages,
    canUseLocalFs,
    preExecutedReadFile,
    call,
    fileTimeTracker,
    fileReadDedupCache,
    step,
    fileMap,
    send,
    toolTurn,
   } = context;
  const rawPath = String(
    readAliasedValue(args, ["path", "filePath", "file_path", "filename", "Path"]) ?? ""
  ).trim();
  const parseLineArg = (v: unknown): number | undefined => {
    if (typeof v === "number" && Number.isFinite(v) && v >= 1) return Math.floor(v);
    if (typeof v === "string" && /^\s*\d+\s*$/.test(v)) {
      const n = Number(v.trim());
      if (Number.isFinite(n) && n >= 1) return Math.floor(n);
    }
    return undefined;
  };
  const startLine = parseLineArg(
    readAliasedValue(args, ["start_line", "startLine", "StartLine"])
  );
  const endLine = parseLineArg(
    readAliasedValue(args, ["end_line", "endLine", "EndLine"])
  );
  let resultText = "";
  const activeFullToolCallIds = collectUncompactedToolCallIds(
    chatMessages as unknown as Array<{ role?: string; tool_call_id?: string; content?: unknown }>
  );
  if (canUseLocalFs) {
    const readRes =
      preExecutedReadFile.get(call.id) ??
      readLocalFile(rawPath, toolTurn.currentLocalCwd);
    if (!readRes.error) {
      fileTimeTracker.recordRead(readRes.resolvedPath);
      const dedup = fileReadDedupCache.checkAndRecord({
        workspace: toolTurn.currentLocalCwd,
        filePath: readRes.resolvedPath,
        startLine,
        endLine,
        format: "hash-anchored",
        content: readRes.content ?? "",
        step,
        toolCallId: call.id,
        activeFullToolCallIds,
      });
      resultText = dedup.hit && dedup.stub
        ? dedup.stub
        : formatFileWithHashAnchors(readRes.content ?? "", startLine, endLine, {
            maxUnslicedLines: 450,
            maxSliceLines: 600,
            includeHeader: true,
          });
    } else {
      resultText = JSON.stringify({
        ok: false,
        path: readRes.resolvedPath,
        error: readRes.error || "Failed to read file",
      });
    }
  } else {
    try {
      const norm = normalizeWorkspacePath(rawPath);
      const content = fileMap.get(norm);
      if (content !== undefined) {
        const dedup = fileReadDedupCache.checkAndRecord({
          workspace: "virtual",
          filePath: norm,
          startLine,
          endLine,
          format: "hash-anchored",
          content,
          step,
          toolCallId: call.id,
          activeFullToolCallIds,
        });
        resultText = dedup.hit && dedup.stub
          ? dedup.stub
          : formatFileWithHashAnchors(content, startLine, endLine, {
              maxUnslicedLines: 450,
              maxSliceLines: 600,
              includeHeader: true,
            });
      } else {
        resultText = JSON.stringify({
          ok: false,
          path: norm,
          error: `File not found: ${norm}`,
        });
      }
    } catch {
      resultText = JSON.stringify({
        ok: false,
        path: rawPath,
        error: "Invalid file path",
      });
    }
  }
  send("tool_call", { name: "read_file", path: rawPath });
  chatMessages.push({
    role: "tool",
    tool_call_id: call.id,
    content: resultText,
  });
}

export function handleSearchCode(
  context: Pick<
    ToolExecutionContext,
    | "args" | "call" | "canUseLocalFs" | "chatMessages" | "fileMap" | "preExecutedSearchCode"
    | "send" | "toolTurn"
  >,
): ToolExecutionResult {
  const {
    args,
    canUseLocalFs,
    fileMap,
    send,
    chatMessages,
    call,
    preExecutedSearchCode,
    toolTurn,
   } = context;
  const q = String(args.query ?? "").trim();
  if (!canUseLocalFs) {
    const hits = Array.from(fileMap.entries())
      .filter(([, content]) => content.toLowerCase().includes(q.toLowerCase()))
      .map(([p]) => p);
    send("tool_call", { name: "search_code", path: q, count: hits.length });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify({ query: q, matchingFiles: hits }),
    });
  } else {
    const res =
      preExecutedSearchCode.get(call.id) ??
      searchCodeInWorkspace(toolTurn.currentLocalCwd, q, {
        subpath: readOptionalString(args.path),
        extension: readOptionalString(args.extension),
        regex: Boolean(args.regex),
      });
    send("tool_call", {
      name: "search_code",
      path: q,
      count: res.matches.length,
    });
    chatMessages.push({
      role: "tool",
      tool_call_id: call.id,
      content: JSON.stringify(res),
    });
  }
}
